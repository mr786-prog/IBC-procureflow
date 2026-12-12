import uuid
from datetime import datetime, timezone
from typing import Optional, List
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from ..core.db import get_connection
from ..core.security import get_current_user
from ..core.permissions import require_receive_access, require_manager
from ..core.numbering import generate_document_number
from ..core.audit import log_audit

router = APIRouter(prefix="/api/v1/grns", tags=["grns"])

class GRNLineItem(BaseModel):
    po_line_id: str
    received_qty: float = Field(ge=0)
    accepted_qty: float = Field(ge=0)
    rejected_qty: float = Field(ge=0, default=0.0)
    rejection_reason: Optional[str] = None

class GRNCreate(BaseModel):
    purchase_order_id: str
    received_date: str
    lr_number: Optional[str] = None
    transporter: Optional[str] = None
    vehicle_no: Optional[str] = None
    supplier_invoice_no: Optional[str] = None
    supplier_invoice_date: Optional[str] = None
    remarks: Optional[str] = None
    lines: List[GRNLineItem]

class GRNVoidAction(BaseModel):
    reason: str


def _sync_po_receipt_state(cursor, po_id: str, now: str) -> None:
    """Rebuild po_lines.received_qty and PO status from live GRNs.

    Counts only GRNs that are neither deleted nor voided, so quantities
    posted by removed receipts stop counting. Also repairs state left
    behind by GRNs deleted before reversion existed.
    """
    cursor.execute("""
        UPDATE po_lines SET received_qty = COALESCE((
            SELECT SUM(gl.accepted_qty) FROM grn_lines gl
            JOIN grns g ON g.id = gl.grn_id
            WHERE gl.po_line_id = po_lines.id AND g.deleted_at IS NULL AND g.status != 'voided'
        ), 0)
        WHERE purchase_order_id = ?
    """, (po_id,))
    totals = cursor.execute("""
        SELECT SUM(quantity) AS total_ordered, SUM(received_qty) AS total_received
        FROM po_lines WHERE purchase_order_id = ?
    """, (po_id,)).fetchone()
    tot_ordered, tot_rec = totals["total_ordered"] or 0.0, totals["total_received"] or 0.0
    po = cursor.execute("SELECT status FROM purchase_orders WHERE id = ?", (po_id,)).fetchone()
    if not po or po["status"] not in {"approved", "sent", "part_received", "received"}:
        return
    if tot_ordered > 0 and tot_rec >= tot_ordered:
        new_status = "received"
    elif tot_rec > 0:
        new_status = "part_received"
    else:
        new_status = po["status"] if po["status"] == "approved" else "sent"
    if new_status != po["status"]:
        cursor.execute("UPDATE purchase_orders SET status = ?, updated_at = ? WHERE id = ?", (new_status, now, po_id))


@router.get("")
def list_grns(
    po_id: Optional[str] = None,
    page: Optional[int] = Query(None, ge=1),
    page_size: int = Query(50, ge=1, le=500),
    user: dict = Depends(get_current_user)
):
    require_receive_access(user)
    conn = get_connection()
    cursor = conn.cursor()

    where = "g.deleted_at IS NULL"
    params = []
    if po_id:
        where += " AND g.purchase_order_id = ?"
        params.append(po_id)

    select_sql = f"""
    SELECT g.*, po.number as po_number, v.name as vendor_name,
           p.full_name as receiver_name
    FROM grns g
    JOIN purchase_orders po ON g.purchase_order_id = po.id
    JOIN vendors v ON po.vendor_id = v.id
    JOIN profiles p ON g.received_by = p.id
    WHERE {where}
    ORDER BY g.created_at DESC
    """

    if page is not None:
        total = cursor.execute(
            f"SELECT COUNT(*) FROM grns g WHERE {where}", params
        ).fetchone()[0]
        cursor.execute(select_sql + " LIMIT ? OFFSET ?", params + [page_size, (page - 1) * page_size])
        rows = [dict(r) for r in cursor.fetchall()]
        return {
            "items": rows,
            "total": total,
            "page": page,
            "page_size": page_size,
            "has_more": page * page_size < total,
        }

    cursor.execute(select_sql, params)
    return [dict(r) for r in cursor.fetchall()]

@router.get("/{grn_id}")
def get_grn(grn_id: str, user: dict = Depends(get_current_user)):
    require_receive_access(user)
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute("""
    SELECT g.*, po.number as po_number, v.name as vendor_name,
           p.full_name as receiver_name
    FROM grns g
    JOIN purchase_orders po ON g.purchase_order_id = po.id
    JOIN vendors v ON po.vendor_id = v.id
    JOIN profiles p ON g.received_by = p.id
    WHERE g.id = ? AND g.deleted_at IS NULL
    """, (grn_id,))
    row = cursor.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="GRN not found")
        
    grn = dict(row)
    cursor.execute("""
    SELECT gl.*, pl.item_name_snapshot, pl.part_number, pl.unit, pl.quantity as ordered_qty
    FROM grn_lines gl
    JOIN po_lines pl ON gl.po_line_id = pl.id
    WHERE gl.grn_id = ?
    """, (grn_id,))
    grn["lines"] = [dict(lr) for lr in cursor.fetchall()]
    return grn

@router.post("")
def post_grn(payload: GRNCreate, request: Request, user: dict = Depends(get_current_user)):
    require_receive_access(user)
    if not payload.lines:
        raise HTTPException(status_code=422, detail="At least one receipt line is required.")
        
    conn = get_connection()
    cursor = conn.cursor()

    # Sync receipt quantities/status from live GRNs first so POs whose
    # receipts were deleted (or voided) become receivable again.
    _sync_po_receipt_state(cursor, payload.purchase_order_id, datetime.now(timezone.utc).isoformat())

    # Verify PO status
    cursor.execute("SELECT status, number FROM purchase_orders WHERE id = ?", (payload.purchase_order_id,))
    po_row = cursor.fetchone()
    if not po_row:
        raise HTTPException(status_code=404, detail="Purchase order not found")
        
    po_status, po_number = po_row["status"], po_row["number"]
    if po_status not in ("approved", "sent", "part_received"):
        raise HTTPException(status_code=400, detail=f"Cannot post GRN against PO with status '{po_status}'.")
        
    # Get GRN tolerance setting
    cursor.execute("SELECT value FROM app_settings WHERE key = 'grn_tolerance_percent'")
    tol_row = cursor.fetchone()
    tolerance_pct = float(tol_row[0]) if tol_row else 0.0
    po_lines = {
        row["id"]: row
        for row in cursor.execute(
            "SELECT id, quantity, received_qty FROM po_lines WHERE purchase_order_id = ?",
            (payload.purchase_order_id,),
        ).fetchall()
    }

    grn_line_params = []
    accepted_by_line = {}
    for line in payload.lines:
        # Rule: accepted + rejected = received
        if round(line.accepted_qty + line.rejected_qty, 3) != round(line.received_qty, 3):
            raise HTTPException(
                status_code=422,
                detail=f"Line validation error: Accepted ({line.accepted_qty}) + Rejected ({line.rejected_qty}) must equal Received ({line.received_qty})."
            )
        pol_row = po_lines.get(line.po_line_id)
        if not pol_row:
            raise HTTPException(status_code=422, detail="Each receipt line must belong to the selected purchase order.")
        accepted_by_line[line.po_line_id] = accepted_by_line.get(line.po_line_id, 0.0) + line.accepted_qty
        grn_line_params.append((
            f"grnl-{uuid.uuid4().hex[:8]}", line.po_line_id, line.received_qty,
            line.accepted_qty, line.rejected_qty, line.rejection_reason
        ))

    for po_line_id, accepted_qty in accepted_by_line.items():
        pol_row = po_lines[po_line_id]
        max_allowed = pol_row["quantity"] * (1.0 + (tolerance_pct / 100.0))
        if pol_row["received_qty"] + accepted_qty > max_allowed:
            raise HTTPException(
                status_code=400,
                detail=f"Over-receipt rejected: Cumulative accepted quantity exceeds allowed order maximum ({max_allowed})."
            )
    
    grn_id = f"grn-{uuid.uuid4().hex[:8]}"
    number = generate_document_number("GRN", conn)
    now = datetime.now(timezone.utc).isoformat()
    
    with conn:
        conn.execute("""
        INSERT INTO grns (
            id, number, purchase_order_id, received_date, received_by,
            lr_number, transporter, vehicle_no, supplier_invoice_no, supplier_invoice_date,
            remarks, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'posted', ?)
        """, (
            grn_id, number, payload.purchase_order_id, payload.received_date, user["id"],
            payload.lr_number, payload.transporter, payload.vehicle_no,
            payload.supplier_invoice_no, payload.supplier_invoice_date,
            payload.remarks, now
        ))
        conn.executemany("""
        INSERT INTO grn_lines (
            id, grn_id, po_line_id, received_qty, accepted_qty, rejected_qty, rejection_reason
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        """, [(params[0], grn_id, *params[1:]) for params in grn_line_params])
        conn.executemany(
            "UPDATE po_lines SET received_qty = received_qty + ? WHERE id = ?",
            [(qty, po_line_id) for po_line_id, qty in accepted_by_line.items()],
        )
        
        # Re-evaluate PO status
        totals = cursor.execute("""
        SELECT SUM(quantity) AS total_ordered, SUM(received_qty) AS total_received
        FROM po_lines WHERE purchase_order_id = ?
        """, (payload.purchase_order_id,)).fetchone()
        tot_ordered, tot_rec = totals["total_ordered"] or 0.0, totals["total_received"] or 0.0
        new_po_status = "received" if tot_rec >= tot_ordered else "part_received"
        conn.execute("UPDATE purchase_orders SET status = ?, updated_at = ? WHERE id = ?", (new_po_status, now, payload.purchase_order_id))
        log_audit(
            action="grn.post",
            entity_type="grn",
            entity_id=grn_id,
            actor_id=user["id"],
            actor_email=user["email"],
            after_data={"number": number, "po_number": po_number, "new_po_status": new_po_status},
            ip=request.client.host if request.client else None,
            conn=conn,
            commit=False,
        )

    return {"status": "success", "id": grn_id, "number": number, "po_status": new_po_status}

@router.post("/{grn_id}/void")
def void_grn(grn_id: str, payload: GRNVoidAction, request: Request, user: dict = Depends(get_current_user)):
    require_manager(user)
    if not payload.reason or not payload.reason.strip():
        raise HTTPException(status_code=422, detail="Mandatory reason required to void GRN.")
        
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT status, purchase_order_id FROM grns WHERE id = ?", (grn_id,))
    row = cursor.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="GRN not found")
        
    grn_status, po_id = row[0], row[1]
    if grn_status == "voided":
        raise HTTPException(status_code=400, detail="GRN is already voided.")
        
    reason = payload.reason.strip()
    now = datetime.now(timezone.utc).isoformat()
    with conn:
        # Revert accepted quantities from po_lines
        reversals = cursor.execute("SELECT po_line_id, accepted_qty FROM grn_lines WHERE grn_id = ?", (grn_id,)).fetchall()
        conn.executemany(
            "UPDATE po_lines SET received_qty = MAX(0, received_qty - ?) WHERE id = ?",
            [(row["accepted_qty"], row["po_line_id"]) for row in reversals],
        )
        conn.execute("""
        UPDATE grns SET status = 'voided', void_reason = ?, voided_by = ? WHERE id = ?
        """, (reason, user["id"], grn_id))
        
        # Recompute PO status
        totals = cursor.execute("""
        SELECT SUM(quantity) AS total_ordered, SUM(received_qty) AS total_received
        FROM po_lines WHERE purchase_order_id = ?
        """, (po_id,)).fetchone()
        tot_ordered, tot_rec = totals["total_ordered"] or 0.0, totals["total_received"] or 0.0
        po_status = "sent" if tot_rec == 0 else ("received" if tot_rec >= tot_ordered else "part_received")
        conn.execute("UPDATE purchase_orders SET status = ?, updated_at = ? WHERE id = ?", (po_status, now, po_id))
        log_audit(
            action="grn.void",
            entity_type="grn",
            entity_id=grn_id,
            actor_id=user["id"],
            actor_email=user["email"],
            before_data={"status": grn_status},
            after_data={"status": "voided", "void_reason": reason, "po_status": po_status},
            ip=request.client.host if request.client else None,
            conn=conn,
            commit=False,
        )
    return {"status": "success", "message": "GRN voided and PO quantities reversed"}

@router.delete("/{grn_id}")
def delete_grn(grn_id: str, request: Request, user: dict = Depends(get_current_user)):
    require_receive_access(user)
    conn = get_connection()
    cursor = conn.cursor()
    grn = cursor.execute("SELECT * FROM grns WHERE id = ? AND deleted_at IS NULL", (grn_id,)).fetchone()
    if not grn:
        raise HTTPException(status_code=404, detail="GRN not found")
    grn = dict(grn)
    if grn.get("received_by") != user["id"] and user["role"] != "manager":
        raise HTTPException(status_code=403, detail="You can only delete your own goods receipt.")
    now = datetime.now(timezone.utc).isoformat()
    with conn:
        conn.execute("UPDATE grns SET deleted_at = ? WHERE id = ?", (now, grn_id))
        # Reverse the receipt's effect so the PO can receive again.
        _sync_po_receipt_state(cursor, grn["purchase_order_id"], now)
        log_audit(
            action="grn.delete",
            entity_type="grn",
            entity_id=grn_id,
            actor_id=user["id"],
            actor_email=user["email"],
            before_data=grn,
            after_data={"deleted_at": now},
            ip=request.client.host if request.client else None,
            conn=conn,
            commit=False,
        )
    return {"status": "success", "message": "GRN moved to trash"}
