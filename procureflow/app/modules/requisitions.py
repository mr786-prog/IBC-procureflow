import uuid
from datetime import datetime, timezone
from typing import Optional, List, Literal
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field
from ..core.db import get_connection
from ..core.security import get_current_user
from ..core.permissions import require_manager, check_pr_approval_segregation
from ..core.numbering import generate_document_number
from ..core.audit import log_audit

router = APIRouter(prefix="/api/v1/requisitions", tags=["requisitions"])

class RequisitionLineItem(BaseModel):
    item_id: Optional[str] = None
    item_name: str
    part_number: Optional[str] = None
    description: Optional[str] = None
    quantity: float = Field(gt=0)
    unit: str
    notes: Optional[str] = None

class RequisitionCreate(BaseModel):
    department_id: str
    required_by: str
    vendor_id: Optional[str] = None
    purpose: str = ""
    priority: Literal["low", "normal", "high", "urgent"] = "normal"
    approval_required: bool = True
    lines: List[RequisitionLineItem]

class RequisitionAction(BaseModel):
    note: Optional[str] = None

def _status_filter_clause(column: str, status_filter: Optional[str], params: list):
    """Append a status filter (single value or comma-separated list) to params."""
    if not status_filter:
        return ""
    statuses = [s.strip() for s in status_filter.split(",") if s.strip()]
    if not statuses:
        return ""
    if len(statuses) == 1:
        params.append(statuses[0])
        return f" AND {column} = ?"
    params.extend(statuses)
    return f" AND {column} IN ({','.join('?' for _ in statuses)})"


def release_stale_requisition_lines(cursor) -> None:
    """Release requisition lines whose covering documents were deleted.

    Lines stuck at 'enquired' with no live enquiry, or 'ordered' with no
    live PO, are moved back to 'open' (or 'enquired' when a live enquiry
    still covers them). Repairs data left behind by deletes that happened
    before status reversion existed.
    """
    cursor.execute("""
        UPDATE requisition_lines SET procure_status = 'open'
        WHERE procure_status = 'enquired' AND NOT EXISTS (
            SELECT 1 FROM enquiry_lines el
            JOIN enquiries e ON e.id = el.enquiry_id
            WHERE el.requisition_line_id = requisition_lines.id AND e.deleted_at IS NULL
        )
    """)
    cursor.execute("""
        UPDATE requisition_lines SET procure_status = CASE WHEN EXISTS (
            SELECT 1 FROM enquiry_lines el
            JOIN enquiries e ON e.id = el.enquiry_id
            WHERE el.requisition_line_id = requisition_lines.id AND e.deleted_at IS NULL
        ) THEN 'enquired' ELSE 'open' END
        WHERE procure_status = 'ordered' AND NOT EXISTS (
            SELECT 1 FROM po_lines pl
            JOIN purchase_orders po ON po.id = pl.purchase_order_id
            WHERE pl.requisition_line_id = requisition_lines.id AND po.deleted_at IS NULL
        )
    """)


def refresh_requisition_status(cursor, requisition_id: str, now: str) -> None:
    """Recompute a requisition's status from its lines' procure_status.

    Called after enquiry/PO documents are deleted so the PR can be
    re-enquired or re-ordered. Only downgrades 'in_progress'/'converted'
    states; draft/submitted/rejected/cancelled are left untouched.
    """
    rows = cursor.execute(
        "SELECT procure_status, COUNT(*) AS c FROM requisition_lines WHERE requisition_id = ? GROUP BY procure_status",
        (requisition_id,),
    ).fetchall()
    counts = {r["procure_status"]: r["c"] for r in rows}
    total = sum(counts.values())
    if not total:
        return
    current = cursor.execute("SELECT status FROM requisitions WHERE id = ?", (requisition_id,)).fetchone()
    if not current or current["status"] not in {"approved", "in_progress", "converted"}:
        return
    ordered = counts.get("ordered", 0)
    enquired = counts.get("enquired", 0)
    if ordered == total:
        new_status = "converted"
    elif ordered + enquired > 0:
        new_status = "in_progress"
    else:
        new_status = "approved"
    if new_status != current["status"]:
        cursor.execute("UPDATE requisitions SET status = ?, updated_at = ? WHERE id = ?", (new_status, now, requisition_id))


@router.get("")
def list_requisitions(
    status_filter: Optional[str] = Query(None, alias="status"),
    page: Optional[int] = Query(None, ge=1),
    page_size: int = Query(50, ge=1, le=500),
    user: dict = Depends(get_current_user)
):
    conn = get_connection()
    cursor = conn.cursor()

    select_sql = """
    SELECT r.*, d.name as department_name, p.full_name as requester_name,
           dec.full_name as decided_by_name, v.name as vendor_name,
           COALESCE(lc.line_count, 0) as line_count
    FROM requisitions r
    JOIN departments d ON r.department_id = d.id
    JOIN profiles p ON r.requested_by = p.id
    LEFT JOIN profiles dec ON r.decided_by = dec.id
    LEFT JOIN vendors v ON r.vendor_id = v.id
    LEFT JOIN (
        SELECT requisition_id, COUNT(*) AS line_count
        FROM requisition_lines
        GROUP BY requisition_id
    ) lc ON lc.requisition_id = r.id
    """

    # Employee can only view their own PRs unless they have procurement capability
    where = "r.deleted_at IS NULL"
    params = []
    if user["role"] == "employee" and not user.get("can_procure"):
        where += " AND r.requested_by = ?"
        params.append(user["id"])
    where += _status_filter_clause("r.status", status_filter, params)

    if page is not None:
        total = cursor.execute(
            f"SELECT COUNT(*) FROM requisitions r WHERE {where}", params
        ).fetchone()[0]
        cursor.execute(
            select_sql + f" WHERE {where} ORDER BY r.created_at DESC LIMIT ? OFFSET ?",
            params + [page_size, (page - 1) * page_size],
        )
        rows = [dict(row) for row in cursor.fetchall()]
        return {
            "items": rows,
            "total": total,
            "page": page,
            "page_size": page_size,
            "has_more": page * page_size < total,
        }

    cursor.execute(select_sql + f" WHERE {where} ORDER BY r.created_at DESC", params)
    return [dict(row) for row in cursor.fetchall()]

@router.get("/{req_id}")
def get_requisition(req_id: str, user: dict = Depends(get_current_user)):
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute("""
    SELECT r.*, d.name as department_name, p.full_name as requester_name,
           dec.full_name as decided_by_name, v.name as vendor_name
    FROM requisitions r
    JOIN departments d ON r.department_id = d.id
    JOIN profiles p ON r.requested_by = p.id
    LEFT JOIN profiles dec ON r.decided_by = dec.id
    LEFT JOIN vendors v ON r.vendor_id = v.id
    WHERE r.id = ? AND r.deleted_at IS NULL
    """, (req_id,))
    row = cursor.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Requisition not found")
        
    req = dict(row)
    if user["role"] == "employee" and not user.get("can_procure") and req["requested_by"] != user["id"]:
        raise HTTPException(status_code=403, detail="Forbidden: You can only view your own requisitions.")
        
    cursor.execute("SELECT * FROM requisition_lines WHERE requisition_id = ?", (req_id,))
    req["lines"] = [dict(lr) for lr in cursor.fetchall()]
    return req

@router.delete("/{req_id}/lines/{line_id}")
def delete_requisition_line(req_id: str, line_id: str, request: Request, user: dict = Depends(get_current_user)):
    conn = get_connection()
    cursor = conn.cursor()
    req_row = cursor.execute("SELECT * FROM requisitions WHERE id = ? AND deleted_at IS NULL", (req_id,)).fetchone()
    if not req_row:
        raise HTTPException(status_code=404, detail="Requisition not found")
    req = dict(req_row)
    if req["requested_by"] != user["id"] and user["role"] != "manager":
        raise HTTPException(status_code=403, detail="You can only edit your own requisition.")
    if req["status"] not in {"draft", "rejected"}:
        raise HTTPException(status_code=400, detail="Line items can only be removed from draft or rejected requisitions.")
    line = cursor.execute("SELECT * FROM requisition_lines WHERE id = ? AND requisition_id = ?", (line_id, req_id)).fetchone()
    if not line:
        raise HTTPException(status_code=404, detail="Requisition line not found")
    line_count = cursor.execute("SELECT COUNT(*) FROM requisition_lines WHERE requisition_id = ?", (req_id,)).fetchone()[0]
    if line_count <= 1:
        raise HTTPException(status_code=400, detail="A requisition must keep at least one line item.")

    with conn:
        conn.execute("DELETE FROM requisition_lines WHERE id = ?", (line_id,))
        log_audit(
            action="requisition_line.delete",
            entity_type="requisition",
            entity_id=req_id,
            actor_id=user["id"],
            actor_email=user["email"],
            before_data=dict(line),
            after_data={"deleted_line_id": line_id},
            ip=request.client.host if request.client else None,
            conn=conn,
            commit=False,
        )
    return {"status": "success", "message": "Line item deleted"}

@router.delete("/{req_id}")
def delete_requisition(req_id: str, request: Request, user: dict = Depends(get_current_user)):
    conn = get_connection()
    cursor = conn.cursor()
    req_row = cursor.execute("SELECT * FROM requisitions WHERE id = ? AND deleted_at IS NULL", (req_id,)).fetchone()
    if not req_row:
        raise HTTPException(status_code=404, detail="Requisition not found")
    req = dict(req_row)
    if req["requested_by"] != user["id"] and user["role"] != "manager":
        raise HTTPException(status_code=403, detail="You can only delete your own requisition.")
    now = datetime.now(timezone.utc).isoformat()
    with conn:
        conn.execute("UPDATE requisitions SET deleted_at = ?, updated_at = ? WHERE id = ?", (now, now, req_id))
        log_audit(
            action="requisition.delete",
            entity_type="requisition",
            entity_id=req_id,
            actor_id=user["id"],
            actor_email=user["email"],
            before_data=req,
            after_data={"deleted_at": now},
            ip=request.client.host if request.client else None,
            conn=conn,
            commit=False,
        )
    return {"status": "success", "message": "Requisition deleted"}

@router.post("")
def create_requisition(payload: RequisitionCreate, request: Request, user: dict = Depends(get_current_user)):
    if user["role"] not in ("employee", "manager"):
        raise HTTPException(status_code=403, detail="Forbidden.")
    if user["role"] != "manager" and payload.department_id != user.get("department_id"):
        raise HTTPException(status_code=403, detail="You can only raise requisitions for your assigned department.")
    if not payload.lines:
        raise HTTPException(status_code=422, detail="At least one line item is required.")
        
    conn = get_connection()
    dept = conn.execute("SELECT id FROM departments WHERE id = ? AND active = 1", (payload.department_id,)).fetchone()
    if not dept:
        raise HTTPException(status_code=422, detail="Selected department is invalid or inactive.")
    if payload.vendor_id:
        vendor = conn.execute("SELECT id FROM vendors WHERE id = ? AND active = 1", (payload.vendor_id,)).fetchone()
        if not vendor:
            raise HTTPException(status_code=422, detail="Selected vendor is invalid or inactive.")
    req_id = f"pr-{uuid.uuid4().hex[:8]}"
    number = generate_document_number("PR", conn)
    now = datetime.now(timezone.utc).isoformat()
    approval_required = payload.approval_required if user["role"] != "manager" else False
    
    with conn:
        conn.execute("""
        INSERT INTO requisitions (
            id, number, department_id, requested_by, required_by,
            vendor_id, purpose, priority, approval_required, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)
        """, (
            req_id, number, payload.department_id, user["id"], payload.required_by,
            payload.vendor_id, payload.purpose, payload.priority, int(approval_required), now, now
        ))
        
        conn.executemany("""
        INSERT INTO requisition_lines (
            id, requisition_id, item_id, item_name_snapshot, part_number,
            description, quantity, unit, notes, procure_status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open')
        """, [
            (
                f"prl-{uuid.uuid4().hex[:8]}", req_id, item.item_id, item.item_name,
                item.part_number, item.description, item.quantity, item.unit, item.notes
            )
            for item in payload.lines
        ])
        log_audit(
            action="requisition.create",
            entity_type="requisition",
            entity_id=req_id,
            actor_id=user["id"],
            actor_email=user["email"],
            after_data={"number": number, "lines_count": len(payload.lines)},
            ip=request.client.host if request.client else None,
            conn=conn,
            commit=False,
        )
    
    return {"status": "success", "id": req_id, "number": number}

@router.post("/{req_id}/submit")
def submit_requisition(req_id: str, request: Request, user: dict = Depends(get_current_user)):
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM requisitions WHERE id = ? AND deleted_at IS NULL", (req_id,))
    row = cursor.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Requisition not found")
    req = dict(row)
    
    if req["requested_by"] != user["id"] and user["role"] != "manager":
        raise HTTPException(status_code=403, detail="Only requester can submit this requisition.")
        
    if req["status"] not in ("draft", "rejected"):
        raise HTTPException(status_code=400, detail=f"Cannot submit requisition in '{req['status']}' state.")
        
    now = datetime.now(timezone.utc).isoformat()
    new_status = "submitted" if req.get("approval_required", 1) else "approved"
    with conn:
        conn.execute("""
        UPDATE requisitions SET status = ?, submitted_at = ?, updated_at = ?,
            decided_by = NULL, decided_at = NULL, decision_note = NULL
        WHERE id = ?
        """, (new_status, now, now, req_id))
        
        # Notify managers only when the requester selected approval.
        if req.get("approval_required", 1):
            managers = cursor.execute(
                "SELECT id FROM profiles WHERE role = 'manager' AND status = 'active'"
            ).fetchall()
            conn.executemany("""
            INSERT INTO notifications (id, user_id, type, title, body, entity_type, entity_id, created_at)
            VALUES (?, ?, 'pr_submitted', 'New PR Submitted', ?, 'requisition', ?, ?)
            """, [
                (f"notif-{uuid.uuid4().hex[:8]}", mgr[0], f"PR {req['number']} submitted for approval.", req_id, now)
                for mgr in managers
            ])
        log_audit(
            action="requisition.submit",
            entity_type="requisition",
            entity_id=req_id,
            actor_id=user["id"],
            actor_email=user["email"],
            after_data={"status": new_status},
            ip=request.client.host if request.client else None,
            conn=conn,
            commit=False,
        )
    message = "Requisition submitted for approval" if req.get("approval_required", 1) else "Requisition submitted and approved without manager approval"
    return {"status": "success", "message": message}

@router.post("/{req_id}/approve")
def approve_requisition(req_id: str, payload: RequisitionAction, request: Request, user: dict = Depends(get_current_user)):
    require_manager(user)
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM requisitions WHERE id = ? AND deleted_at IS NULL", (req_id,))
    row = cursor.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Requisition not found")
    req = dict(row)
    
    # Check segregation of duties
    check_pr_approval_segregation(user, req)
    
    if req["status"] != "submitted":
        raise HTTPException(status_code=400, detail="Only submitted requisitions can be approved.")
        
    now = datetime.now(timezone.utc).isoformat()
    with conn:
        conn.execute("""
        UPDATE requisitions SET
            status = 'approved', decided_by = ?, decided_at = ?, decision_note = ?, updated_at = ?
        WHERE id = ?
        """, (user["id"], now, payload.note, now, req_id))
        
        # Notify requester
        conn.execute("""
        INSERT INTO notifications (id, user_id, type, title, body, entity_type, entity_id, created_at)
        VALUES (?, ?, 'pr_approved', 'Requisition Approved', ?, 'requisition', ?, ?)
        """, (f"notif-{uuid.uuid4().hex[:8]}", req["requested_by"], f"Your PR {req['number']} was approved by {user['full_name']}.", req_id, now))
        log_audit(
            action="requisition.approve",
            entity_type="requisition",
            entity_id=req_id,
            actor_id=user["id"],
            actor_email=user["email"],
            before_data={"status": req["status"]},
            after_data={"status": "approved", "decided_by": user["id"], "note": payload.note},
            ip=request.client.host if request.client else None,
            conn=conn,
            commit=False,
        )
    return {"status": "success", "message": "Requisition approved"}

@router.post("/{req_id}/reject")
def reject_requisition(req_id: str, payload: RequisitionAction, request: Request, user: dict = Depends(get_current_user)):
    require_manager(user)
    note = (payload.note or "").strip()
    if not note:
        raise HTTPException(status_code=422, detail="Mandatory note is required when rejecting a requisition.")
        
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM requisitions WHERE id = ? AND deleted_at IS NULL", (req_id,))
    row = cursor.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Requisition not found")
    req = dict(row)
    check_pr_approval_segregation(user, req)
    if req["status"] != "submitted":
        raise HTTPException(status_code=400, detail="Only submitted requisitions can be rejected.")
    
    now = datetime.now(timezone.utc).isoformat()
    with conn:
        conn.execute("""
        UPDATE requisitions SET
            status = 'rejected', decided_by = ?, decided_at = ?, decision_note = ?, updated_at = ?
        WHERE id = ?
        """, (user["id"], now, note, now, req_id))
        
        conn.execute("""
        INSERT INTO notifications (id, user_id, type, title, body, entity_type, entity_id, created_at)
        VALUES (?, ?, 'pr_rejected', 'Requisition Rejected', ?, 'requisition', ?, ?)
        """, (f"notif-{uuid.uuid4().hex[:8]}", req["requested_by"], f"PR {req['number']} was rejected: {note}", req_id, now))
        log_audit(
            action="requisition.reject",
            entity_type="requisition",
            entity_id=req_id,
            actor_id=user["id"],
            actor_email=user["email"],
            before_data={"status": req["status"]},
            after_data={"status": "rejected", "decided_by": user["id"], "note": note},
            ip=request.client.host if request.client else None,
            conn=conn,
            commit=False,
        )
    return {"status": "success", "message": "Requisition rejected"}

@router.post("/{req_id}/cancel")
def cancel_requisition(req_id: str, payload: RequisitionAction, request: Request, user: dict = Depends(get_current_user)):
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM requisitions WHERE id = ? AND deleted_at IS NULL", (req_id,))
    row = cursor.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Requisition not found")
    req = dict(row)
    
    is_owner = req["requested_by"] == user["id"]
    is_manager = user["role"] == "manager"
    if not (is_owner or is_manager):
        raise HTTPException(status_code=403, detail="Forbidden")
    
    allowed = {"draft", "submitted"} if is_owner and not is_manager else {"draft", "submitted", "rejected"}
    if req["status"] not in allowed:
        raise HTTPException(status_code=400, detail=f"Cannot cancel requisition in '{req['status']}' state.")
    
    note = (payload.note or "").strip() or None
    if is_manager and not is_owner and not note:
        raise HTTPException(status_code=422, detail="A cancellation reason is required.")
        
    now = datetime.now(timezone.utc).isoformat()
    with conn:
        conn.execute("UPDATE requisitions SET status = 'cancelled', decision_note = ?, updated_at = ? WHERE id = ?",
                     (note, now, req_id))
        if is_manager and not is_owner:
            conn.execute("""
            INSERT INTO notifications (id, user_id, type, title, body, entity_type, entity_id, created_at)
            VALUES (?, ?, 'pr_cancelled', 'Requisition Cancelled', ?, 'requisition', ?, ?)
            """, (f"notif-{uuid.uuid4().hex[:8]}", req["requested_by"], f"PR {req['number']} was cancelled by {user['full_name']}.", req_id, now))
        log_audit(
            action="requisition.cancel",
            entity_type="requisition",
            entity_id=req_id,
            actor_id=user["id"],
            actor_email=user["email"],
            before_data={"status": req["status"]},
            after_data={"status": "cancelled", "note": note},
            ip=request.client.host if request.client else None,
            conn=conn,
            commit=False,
        )
    return {"status": "success", "message": "Requisition cancelled"}
