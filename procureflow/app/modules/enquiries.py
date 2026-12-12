import csv
import io
import uuid
from datetime import datetime, timezone
from typing import Optional, List
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field
from ..core.db import get_connection
from ..core.security import get_current_user
from ..core.permissions import require_procure_access, require_manager
from ..core.numbering import generate_document_number
from ..core.audit import log_audit
from .requisitions import refresh_requisition_status, release_stale_requisition_lines
from .reports import export_rows, csv_safe

router = APIRouter(prefix="/api/v1/enquiries", tags=["enquiries"])

class EnquiryCreate(BaseModel):
    subject: str = ""
    requisition_id: Optional[str] = None
    terms: Optional[str] = "Standard warranty, payment 30 days after GRN, delivery door delivered."
    line_ids: Optional[List[str]] = []
    lines: Optional[List[dict]] = []
    vendor_ids: List[str]

class QuoteLineInput(BaseModel):
    enquiry_line_id: str
    quoted_rate: float = Field(ge=0, le=1_000_000_000)
    tax_percent: float = Field(ge=0, le=100, default=18.0)
    lead_time_days: Optional[int] = Field(default=7, ge=0, le=3_650)
    notes: Optional[str] = None

class VendorQuotesSubmit(BaseModel):
    vendor_id: str
    quote_reference: Optional[str] = None
    payment_terms: Optional[str] = None
    quotes: List[QuoteLineInput]

class AwardVendorRequest(BaseModel):
    vendor_id: str

class ConvertEnquiryRequest(BaseModel):
    approval_required: bool = True
    delivery_date: Optional[str] = None

@router.get("")
def list_enquiries(
    page: Optional[int] = Query(None, ge=1),
    page_size: int = Query(50, ge=1, le=500),
    user: dict = Depends(get_current_user)
):
    require_procure_access(user)
    conn = get_connection()
    cursor = conn.cursor()

    select_sql = """
    SELECT e.*, v.name as awarded_vendor_name, p.full_name as creator_name,
           COALESCE(vc.vendor_count, 0) as vendor_count
    FROM enquiries e
    LEFT JOIN vendors v ON e.awarded_vendor_id = v.id
    JOIN profiles p ON e.created_by = p.id
    LEFT JOIN (
        SELECT enquiry_id, COUNT(*) AS vendor_count
        FROM enquiry_vendors
        GROUP BY enquiry_id
    ) vc ON vc.enquiry_id = e.id
    """

    if page is not None:
        total = cursor.execute(
            "SELECT COUNT(*) FROM enquiries e WHERE e.deleted_at IS NULL"
        ).fetchone()[0]
        cursor.execute(
            select_sql + " WHERE e.deleted_at IS NULL ORDER BY e.created_at DESC LIMIT ? OFFSET ?",
            [page_size, (page - 1) * page_size],
        )
        rows = [dict(r) for r in cursor.fetchall()]
        return {
            "items": rows,
            "total": total,
            "page": page,
            "page_size": page_size,
            "has_more": page * page_size < total,
        }

    cursor.execute(select_sql + " WHERE e.deleted_at IS NULL ORDER BY e.created_at DESC")
    return [dict(r) for r in cursor.fetchall()]

@router.get("/{enq_id}")
def get_enquiry(enq_id: str, user: dict = Depends(get_current_user)):
    require_procure_access(user)
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute("""
    SELECT e.*, v.name as awarded_vendor_name, p.full_name as creator_name
    FROM enquiries e
    LEFT JOIN vendors v ON e.awarded_vendor_id = v.id
    JOIN profiles p ON e.created_by = p.id
    WHERE e.id = ? AND e.deleted_at IS NULL
    """, (enq_id,))
    row = cursor.fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Enquiry not found")
        
    enq = dict(row)
    
    # Lines
    cursor.execute("SELECT * FROM enquiry_lines WHERE enquiry_id = ?", (enq_id,))
    enq["lines"] = [dict(lr) for lr in cursor.fetchall()]
    
    # Invited vendors with their quote lines
    cursor.execute("""
    SELECT ev.*, v.name as vendor_name, v.email as vendor_email, v.phone as vendor_phone
    FROM enquiry_vendors ev
    JOIN vendors v ON ev.vendor_id = v.id
    WHERE ev.enquiry_id = ?
    """, (enq_id,))
    vendors = [dict(vr) for vr in cursor.fetchall()]
    
    cursor.execute("""
    SELECT ql.*
    FROM quote_lines ql
    JOIN enquiry_vendors ev ON ql.enquiry_vendor_id = ev.id
    WHERE ev.enquiry_id = ?
    """, (enq_id,))
    quotes_by_ev: dict[str, list[dict]] = {}
    for qr in cursor.fetchall():
        qd = dict(qr)
        if user["role"] != "manager":
            qd["quoted_rate"] = None
            qd["tax_percent"] = None
        quotes_by_ev.setdefault(qd["enquiry_vendor_id"], []).append(qd)

    for v in vendors:
        v["quotes"] = quotes_by_ev.get(v["id"], [])
        
    enq["vendors"] = vendors
    return enq

@router.delete("/{enq_id}/lines/{line_id}")
def delete_enquiry_line(enq_id: str, line_id: str, request: Request, user: dict = Depends(get_current_user)):
    require_procure_access(user)
    conn = get_connection()
    cursor = conn.cursor()
    enq = cursor.execute("SELECT * FROM enquiries WHERE id = ?", (enq_id,)).fetchone()
    if not enq:
        raise HTTPException(status_code=404, detail="Enquiry not found")
    enq = dict(enq)
    if enq.get("created_by") != user["id"] and user["role"] != "manager":
        raise HTTPException(status_code=403, detail="You can only edit your own enquiry.")
    if enq["status"] not in {"draft", "sent"}:
        raise HTTPException(status_code=400, detail="Enquiry lines can only be removed before quotes are recorded.")
    line = cursor.execute("SELECT * FROM enquiry_lines WHERE id = ? AND enquiry_id = ?", (line_id, enq_id)).fetchone()
    if not line:
        raise HTTPException(status_code=404, detail="Enquiry line not found")
    line = dict(line)
    quoted = cursor.execute("""
    SELECT COUNT(*) FROM quote_lines ql
    JOIN enquiry_vendors ev ON ql.enquiry_vendor_id = ev.id
    WHERE ev.enquiry_id = ? AND ql.enquiry_line_id = ?
    """, (enq_id, line_id)).fetchone()[0]
    if quoted:
        raise HTTPException(status_code=400, detail="This line already has vendor quotes and cannot be deleted.")
    line_count = cursor.execute("SELECT COUNT(*) FROM enquiry_lines WHERE enquiry_id = ?", (enq_id,)).fetchone()[0]
    if line_count <= 1:
        raise HTTPException(status_code=400, detail="An enquiry must keep at least one line item.")

    now = datetime.now(timezone.utc).isoformat()
    with conn:
        conn.execute("DELETE FROM enquiry_lines WHERE id = ?", (line_id,))
        if line.get("requisition_line_id"):
            other_enquiries = cursor.execute(
                "SELECT COUNT(*) FROM enquiry_lines WHERE requisition_line_id = ? AND id != ?",
                (line["requisition_line_id"], line_id),
            ).fetchone()[0]
            if other_enquiries == 0:
                conn.execute("UPDATE requisition_lines SET procure_status = 'open' WHERE id = ?", (line["requisition_line_id"],))
        conn.execute("UPDATE enquiries SET updated_at = ? WHERE id = ?", (now, enq_id))
        log_audit(
            action="enquiry_line.delete",
            entity_type="enquiry",
            entity_id=enq_id,
            actor_id=user["id"],
            actor_email=user["email"],
            before_data=line,
            after_data={"deleted_line_id": line_id},
            ip=request.client.host if request.client else None,
            conn=conn,
            commit=False,
        )
    return {"status": "success", "message": "Line item deleted"}

@router.delete("/{enq_id}")
def delete_enquiry(enq_id: str, request: Request, user: dict = Depends(get_current_user)):
    require_procure_access(user)
    conn = get_connection()
    cursor = conn.cursor()
    enq = cursor.execute("SELECT * FROM enquiries WHERE id = ?", (enq_id,)).fetchone()
    if not enq:
        raise HTTPException(status_code=404, detail="Enquiry not found")
    enq = dict(enq)
    if enq.get("created_by") != user["id"] and user["role"] != "manager":
        raise HTTPException(status_code=403, detail="You can only delete your own enquiry.")
    now = datetime.now(timezone.utc).isoformat()
    with conn:
        conn.execute("UPDATE enquiries SET deleted_at = ?, updated_at = ? WHERE id = ?", (now, now, enq_id))
        # Release requisition lines so the PR can be re-enquired.
        # A line stays 'enquired' only while another live enquiry covers it.
        req_line_ids = [
            r["requisition_line_id"] for r in cursor.execute(
                "SELECT requisition_line_id FROM enquiry_lines WHERE enquiry_id = ? AND requisition_line_id IS NOT NULL",
                (enq_id,),
            ).fetchall()
        ]
        affected_req_ids = set()
        for req_line_id in req_line_ids:
            still_used = cursor.execute("""
                SELECT COUNT(*) FROM enquiry_lines el
                JOIN enquiries e2 ON e2.id = el.enquiry_id
                WHERE el.requisition_line_id = ? AND e2.deleted_at IS NULL
            """, (req_line_id,)).fetchone()[0]
            if still_used == 0:
                cursor.execute("UPDATE requisition_lines SET procure_status = 'open' WHERE id = ?", (req_line_id,))
            req_line = cursor.execute("SELECT requisition_id FROM requisition_lines WHERE id = ?", (req_line_id,)).fetchone()
            if req_line:
                affected_req_ids.add(req_line["requisition_id"])
        for req_id in affected_req_ids:
            refresh_requisition_status(cursor, req_id, now)
        log_audit(
            action="enquiry.delete",
            entity_type="enquiry",
            entity_id=enq_id,
            actor_id=user["id"],
            actor_email=user["email"],
            before_data=enq,
            after_data={"deleted_at": now},
            ip=request.client.host if request.client else None,
            conn=conn,
            commit=False,
        )
    return {"status": "success", "message": "Enquiry moved to trash"}

@router.post("")
def create_enquiry(payload: EnquiryCreate, request: Request, user: dict = Depends(get_current_user)):
    require_procure_access(user)
    if not payload.vendor_ids:
        raise HTTPException(status_code=422, detail="Select at least one vendor to invite.")
    vendor_ids = list(dict.fromkeys(payload.vendor_ids))
        
    conn = get_connection()
    vendor_placeholders = ",".join("?" for _ in vendor_ids)
    valid_vendors = conn.execute(
        f"SELECT id FROM vendors WHERE active = 1 AND id IN ({vendor_placeholders})",
        vendor_ids,
    ).fetchall()
    if len(valid_vendors) != len(vendor_ids):
        raise HTTPException(status_code=422, detail="One or more selected vendors are invalid or inactive.")

    enq_id = f"enq-{uuid.uuid4().hex[:8]}"
    number = generate_document_number("ENQ", conn)
    now = datetime.now(timezone.utc).isoformat()
    enquiry_line_params = []
    ordered_req_line_ids = []
    
    with conn:
        cursor = conn.cursor()
        release_stale_requisition_lines(cursor)
        if payload.requisition_id:
            refresh_requisition_status(cursor, payload.requisition_id, now)
            cursor.execute("SELECT status FROM requisitions WHERE id = ? AND deleted_at IS NULL", (payload.requisition_id,))
            source_req = cursor.fetchone()
            if not source_req or source_req["status"] not in {"approved", "in_progress"}:
                raise HTTPException(status_code=400, detail="Enquiries can only use approved, open requisitions.")
            cursor.execute("SELECT COUNT(*) FROM requisition_lines WHERE requisition_id = ? AND procure_status = 'open'",
                           (payload.requisition_id,))
            if cursor.fetchone()[0] == 0:
                raise HTTPException(status_code=400, detail="This requisition has no open lines to add to an enquiry.")
        conn.execute("""
        INSERT INTO enquiries (
            id, number, requisition_id, status, subject, terms, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, 'sent', ?, ?, ?, ?, ?)
        """, (enq_id, number, payload.requisition_id, payload.subject, payload.terms, user["id"], now, now))
        
        # Populate lines from a requisition, explicit requisition line IDs, or manual lines.
        if payload.requisition_id:
            cursor = conn.cursor()
            if payload.line_ids:
                line_placeholders = ",".join("?" for _ in payload.line_ids)
                cursor.execute(f"""
                SELECT id, item_id, item_name_snapshot, quantity, unit
                FROM requisition_lines
                WHERE requisition_id = ? AND procure_status = 'open' AND id IN ({line_placeholders})
                """, (payload.requisition_id, *payload.line_ids))
            else:
                cursor.execute("""
                SELECT id, item_id, item_name_snapshot, quantity, unit
                FROM requisition_lines
                WHERE requisition_id = ? AND procure_status = 'open'
                """, (payload.requisition_id,))
            for pr_line in cursor.fetchall():
                enquiry_line_params.append((
                    f"enl-{uuid.uuid4().hex[:8]}", enq_id, pr_line["id"], pr_line["item_id"],
                    pr_line["item_name_snapshot"], pr_line["quantity"], pr_line["unit"]
                ))
                ordered_req_line_ids.append(pr_line["id"])
            if not enquiry_line_params:
                raise HTTPException(status_code=400, detail="None of the selected requisition lines are available.")
            conn.executemany("""
            INSERT INTO enquiry_lines (id, enquiry_id, requisition_line_id, item_id, item_name_snapshot, quantity, unit)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """, enquiry_line_params)
            conn.executemany(
                "UPDATE requisition_lines SET procure_status = 'enquired' WHERE id = ?",
                [(line_id,) for line_id in ordered_req_line_ids],
            )
            conn.execute("UPDATE requisitions SET status = 'in_progress', updated_at = ? WHERE id = ?", (now, payload.requisition_id))
        elif payload.lines:
            for line in payload.lines:
                if not line.get("item_name") or not line.get("quantity") or not line.get("unit"):
                    raise HTTPException(status_code=422, detail="Each enquiry line needs an item name, quantity, and unit.")
                enquiry_line_params.append((
                    f"enl-{uuid.uuid4().hex[:8]}", enq_id, line.get("item_id"),
                    line["item_name"], line["quantity"], line["unit"]
                ))
            conn.executemany("""
            INSERT INTO enquiry_lines (id, enquiry_id, item_id, item_name_snapshot, quantity, unit)
            VALUES (?, ?, ?, ?, ?, ?)
            """, enquiry_line_params)
        
        if not enquiry_line_params:
            raise HTTPException(status_code=422, detail="An enquiry requires at least one line item.")
        
        # Invite vendors
        conn.executemany("""
        INSERT INTO enquiry_vendors (id, enquiry_id, vendor_id, sent_at)
        VALUES (?, ?, ?, ?)
        """, [
            (f"ev-{uuid.uuid4().hex[:8]}", enq_id, v_id, now)
            for v_id in vendor_ids
        ])
        log_audit(
            action="enquiry.create",
            entity_type="enquiry",
            entity_id=enq_id,
            actor_id=user["id"],
            actor_email=user["email"],
            after_data={"number": number, "vendors_invited": len(vendor_ids)},
            ip=request.client.host if request.client else None,
            conn=conn,
            commit=False,
        )
    
    return {"status": "success", "id": enq_id, "number": number}

@router.put("/{enq_id}/quotes")
def record_quotes(enq_id: str, payload: VendorQuotesSubmit, request: Request, user: dict = Depends(get_current_user)):
    require_procure_access(user)
    if not payload.quotes:
        raise HTTPException(status_code=422, detail="Submit at least one quoted line.")
    conn = get_connection()
    cursor = conn.cursor()
    enquiry = cursor.execute("SELECT status, awarded_vendor_id FROM enquiries WHERE id = ?", (enq_id,)).fetchone()
    if not enquiry:
        raise HTTPException(status_code=404, detail="Enquiry not found")
    if enquiry["status"] not in {"draft", "sent", "quoted", "awarded"}:
        raise HTTPException(status_code=400, detail=f"Quotes cannot be changed after an enquiry is {enquiry['status']}.")
    if enquiry["status"] == "awarded" and payload.vendor_id != enquiry["awarded_vendor_id"]:
        raise HTTPException(status_code=400, detail="Only the awarded vendor's quote can be completed before conversion.")
    ev_row = cursor.execute("SELECT id FROM enquiry_vendors WHERE enquiry_id = ? AND vendor_id = ?", (enq_id, payload.vendor_id)).fetchone()
    if not ev_row:
        raise HTTPException(status_code=404, detail="Vendor is not invited to this enquiry.")
    ev_id = ev_row["id"]

    valid_line_ids = {row[0] for row in cursor.execute("SELECT id FROM enquiry_lines WHERE enquiry_id = ?", (enq_id,)).fetchall()}
    seen_line_ids = set()
    for quote in payload.quotes:
        if quote.enquiry_line_id not in valid_line_ids:
            raise HTTPException(status_code=422, detail="Quote line must belong to this enquiry.")
        if quote.enquiry_line_id in seen_line_ids:
            raise HTTPException(status_code=422, detail="Each enquiry line can only be quoted once per vendor.")
        seen_line_ids.add(quote.enquiry_line_id)
        
    now = datetime.now(timezone.utc).isoformat()
    with conn:
        conn.execute("""
        UPDATE enquiry_vendors SET
            quote_received_at = ?, quote_reference = ?, payment_terms = ?
        WHERE id = ?
        """, (now, payload.quote_reference, payload.payment_terms, ev_id))
        conn.execute("DELETE FROM quote_lines WHERE enquiry_vendor_id = ?", (ev_id,))
        conn.executemany("""
        INSERT INTO quote_lines (id, enquiry_vendor_id, enquiry_line_id, quoted_rate, tax_percent, lead_time_days, notes)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        """, [
            (f"ql-{uuid.uuid4().hex[:8]}", ev_id, q.enquiry_line_id, q.quoted_rate,
             q.tax_percent, q.lead_time_days, q.notes)
            for q in payload.quotes
        ])
        if enquiry["status"] == "awarded":
            conn.execute("UPDATE enquiries SET updated_at = ? WHERE id = ?", (now, enq_id))
        else:
            conn.execute("UPDATE enquiries SET status = 'quoted', updated_at = ? WHERE id = ?", (now, enq_id))
        log_audit(
            action="enquiry.record_quotes",
            entity_type="enquiry",
            entity_id=enq_id,
            actor_id=user["id"],
            actor_email=user["email"],
            after_data={"vendor_id": payload.vendor_id, "quoted_lines": len(payload.quotes)},
            ip=request.client.host if request.client else None,
            conn=conn,
            commit=False,
        )
    return {"status": "success", "message": "Quotes recorded successfully"}

@router.post("/{enq_id}/award")
def award_enquiry_vendor(enq_id: str, payload: AwardVendorRequest, request: Request, user: dict = Depends(get_current_user)):
    require_manager(user)
    conn = get_connection()
    cursor = conn.cursor()
    enquiry = cursor.execute("SELECT status FROM enquiries WHERE id = ?", (enq_id,)).fetchone()
    if not enquiry:
        raise HTTPException(status_code=404, detail="Enquiry not found")
    if enquiry["status"] != "quoted":
        raise HTTPException(status_code=400, detail="Record vendor quotes before awarding an enquiry.")
    invited = cursor.execute(
        "SELECT 1 FROM enquiry_vendors WHERE enquiry_id = ? AND vendor_id = ?",
        (enq_id, payload.vendor_id),
    ).fetchone()
    if not invited:
        raise HTTPException(status_code=422, detail="Only a vendor invited to this enquiry can be awarded.")
    quoted_lines = cursor.execute("""
        SELECT COUNT(DISTINCT q.enquiry_line_id)
        FROM quote_lines q
        JOIN enquiry_vendors ev ON ev.id = q.enquiry_vendor_id
        JOIN enquiry_lines el ON el.id = q.enquiry_line_id AND el.enquiry_id = ev.enquiry_id
        WHERE ev.enquiry_id = ? AND ev.vendor_id = ?
    """, (enq_id, payload.vendor_id)).fetchone()[0]
    total_lines = cursor.execute("SELECT COUNT(*) FROM enquiry_lines WHERE enquiry_id = ?", (enq_id,)).fetchone()[0]
    if quoted_lines != total_lines:
        raise HTTPException(status_code=422, detail="The awarded vendor must quote every enquiry line.")
    
    now = datetime.now(timezone.utc).isoformat()
    with conn:
        conn.execute("""
        UPDATE enquiries SET
            awarded_vendor_id = ?, status = 'awarded', updated_at = ?
        WHERE id = ?
        """, (payload.vendor_id, now, enq_id))
        log_audit(
            action="enquiry.award",
            entity_type="enquiry",
            entity_id=enq_id,
            actor_id=user["id"],
            actor_email=user["email"],
            after_data={"awarded_vendor_id": payload.vendor_id},
            ip=request.client.host if request.client else None,
            conn=conn,
            commit=False,
        )
    return {"status": "success", "message": "Enquiry awarded to vendor"}


@router.post("/{enq_id}/convert-to-po")
def convert_enquiry_to_po(enq_id: str, payload: ConvertEnquiryRequest, request: Request,
                          user: dict = Depends(get_current_user)):
    require_procure_access(user)
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM enquiries WHERE id = ?", (enq_id,))
    enquiry_row = cursor.fetchone()
    if not enquiry_row:
        raise HTTPException(status_code=404, detail="Enquiry not found")
    enquiry = dict(enquiry_row)
    if enquiry["status"] != "awarded" or not enquiry["awarded_vendor_id"]:
        raise HTTPException(status_code=400, detail="Award the enquiry to a vendor before converting it to a PO.")
    cursor.execute("""SELECT el.*, q.quoted_rate, q.tax_percent FROM enquiry_lines el
        JOIN enquiry_vendors ev ON ev.enquiry_id = el.enquiry_id AND ev.vendor_id = ?
        JOIN quote_lines q ON q.enquiry_vendor_id = ev.id AND q.enquiry_line_id = el.id
        WHERE el.enquiry_id = ? ORDER BY el.id""", (enquiry["awarded_vendor_id"], enq_id))
    lines = cursor.fetchall()
    total_lines = cursor.execute("SELECT COUNT(*) FROM enquiry_lines WHERE enquiry_id = ?", (enq_id,)).fetchone()[0]
    if not lines or len(lines) != total_lines:
        raise HTTPException(status_code=400, detail="The awarded vendor must quote every enquiry line before conversion.")
    po_id = f"po-{uuid.uuid4().hex[:8]}"
    number = generate_document_number("PO", conn)
    now = datetime.now(timezone.utc).isoformat()
    order_date = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    subtotal = tax_total = 0.0
    po_line_params = []
    ordered_req_line_ids = set()
    for line in lines:
        sub = round(line["quantity"] * line["quoted_rate"], 2)
        tax = round(sub * line["tax_percent"] / 100, 2)
        subtotal += sub
        tax_total += tax
        po_line_params.append((
            f"pol-{uuid.uuid4().hex[:8]}", po_id, line["requisition_line_id"], line["item_id"],
            line["item_name_snapshot"], line["quantity"], line["unit"], line["quoted_rate"],
            line["tax_percent"], sub, tax, round(sub + tax, 2)
        ))
        if line["requisition_line_id"]:
            ordered_req_line_ids.add(line["requisition_line_id"])
    approval_required = payload.approval_required if user["role"] != "manager" else False
    with conn:
        conn.execute("""INSERT INTO purchase_orders
            (id, number, revision, vendor_id, source_type, source_enquiry_id, status,
             approval_required, order_date, delivery_date, payment_terms, delivery_terms, ship_to, bill_to,
             subtotal, tax_total, grand_total, created_by, created_at, updated_at)
            VALUES (?, ?, 1, ?, 'enquiry', ?, 'draft', ?, ?, ?, '30 Days Net',
             'Door Delivery to IBC Plant', 'Works: Plot 18, Industrial Estate, Phase 1, Mumbai - 400086',
             'Industrial Bolt Centre, Accounts Dept, Mumbai - 400086', 0, 0, 0, ?, ?, ?)""",
            (po_id, number, enquiry["awarded_vendor_id"], enq_id, int(approval_required),
             order_date, payload.delivery_date, user["id"], now, now))
        conn.executemany("""INSERT INTO po_lines
            (id, purchase_order_id, requisition_line_id, item_id, item_name_snapshot, quantity,
             unit, rate, tax_percent, line_subtotal, tax_amount, line_total, received_qty)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)""", po_line_params)
        if ordered_req_line_ids:
            conn.executemany(
                "UPDATE requisition_lines SET procure_status = 'ordered' WHERE id = ?",
                [(line_id,) for line_id in ordered_req_line_ids],
            )
        conn.execute("UPDATE purchase_orders SET subtotal = ?, tax_total = ?, grand_total = ? WHERE id = ?",
                     (subtotal, tax_total, round(subtotal + tax_total, 2), po_id))
        conn.execute("UPDATE enquiries SET status = 'converted', updated_at = ? WHERE id = ?", (now, enq_id))
        if enquiry["requisition_id"]:
            cursor.execute("SELECT COUNT(*) FROM requisition_lines WHERE requisition_id = ? AND procure_status != 'ordered'",
                           (enquiry["requisition_id"],))
            if cursor.fetchone()[0] == 0:
                conn.execute("UPDATE requisitions SET status = 'converted', updated_at = ? WHERE id = ?",
                             (now, enquiry["requisition_id"]))
        log_audit(action="enquiry.convert_to_po", entity_type="purchase_order", entity_id=po_id,
                  actor_id=user["id"], actor_email=user["email"],
                  after_data={"number": number, "source_enquiry_id": enq_id},
                  ip=request.client.host if request.client else None, conn=conn, commit=False)
    return {"status": "success", "id": po_id, "number": number}


@router.get("/{enq_id}/export")
def export_enquiry(
    enq_id: str,
    format: str = Query("pdf", pattern="^(xlsx|pdf|csv)$"),
    vendor_id: Optional[str] = Query(None),
    user: dict = Depends(get_current_user),
):
    """Download a single enquiry as a vendor-facing RFQ document (PDF/Excel/CSV)."""
    require_procure_access(user)
    conn = get_connection()
    cursor = conn.cursor()
    row = cursor.execute("""
        SELECT e.*, p.full_name as creator_name
        FROM enquiries e JOIN profiles p ON e.created_by = p.id
        WHERE e.id = ? AND e.deleted_at IS NULL
    """, (enq_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Enquiry not found")
    enq = dict(row)

    vendor_name = None
    if vendor_id:
        vrow = cursor.execute("""
            SELECT v.name FROM enquiry_vendors ev JOIN vendors v ON v.id = ev.vendor_id
            WHERE ev.enquiry_id = ? AND ev.vendor_id = ?
        """, (enq_id, vendor_id)).fetchone()
        if vrow:
            vendor_name = vrow["name"]
    if not vendor_name and enq.get("awarded_vendor_id"):
        vrow = cursor.execute("SELECT name FROM vendors WHERE id = ?", (enq["awarded_vendor_id"],)).fetchone()
        vendor_name = vrow["name"] if vrow else None
    if not vendor_name:
        vrow = cursor.execute("""
            SELECT v.name FROM enquiry_vendors ev JOIN vendors v ON v.id = ev.vendor_id
            WHERE ev.enquiry_id = ? ORDER BY ev.sent_at LIMIT 1
        """, (enq_id,)).fetchone()
        vendor_name = vrow["name"] if vrow else "Vendor"

    cursor.execute("SELECT * FROM enquiry_lines WHERE enquiry_id = ? ORDER BY id", (enq_id,))
    lines = [dict(l) for l in cursor.fetchall()]
    if not lines:
        raise HTTPException(status_code=400, detail="Enquiry has no line items to export.")

    safe_number = "".join(c if c.isalnum() or c in "-_" else "_" for c in enq["number"])
    filename = f"RFQ_{safe_number}"
    issue_date = (enq.get("created_at") or "")[:10]

    # ── CSV: metadata block + lines table ──
    if format == "csv":
        output = io.StringIO()
        writer = csv.writer(output)
        writer.writerow(["REQUEST FOR QUOTATION"])
        writer.writerow(["Enquiry Number", csv_safe(enq["number"])])
        writer.writerow(["Date", issue_date])
        writer.writerow(["To (Vendor)", csv_safe(vendor_name)])
        writer.writerow(["Subject", csv_safe(enq.get("subject") or "")])
        writer.writerow(["Terms", csv_safe(enq.get("terms") or "")])
        writer.writerow([])
        writer.writerow(["Item", "Quantity", "Unit"])
        for i, line in enumerate(lines, start=1):
            writer.writerow([i, csv_safe(line["item_name_snapshot"]), line["quantity"], csv_safe(line["unit"])])
        return Response(
            content="\ufeff" + output.getvalue(),
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="{filename}.csv"', "X-Content-Type-Options": "nosniff"},
        )

    # ── Flat-table fallback (used when Excel/PDF libs are unavailable) ──
    flat_rows = [
        {"item": f"{i}. {line['item_name_snapshot']}", "qty": line["quantity"], "unit": line["unit"]}
        for i, line in enumerate(lines, start=1)
    ]
    flat_headers = ["Item", "Qty", "Unit"]
    flat_fields = ["item", "qty", "unit"]

    if format == "xlsx":
        try:
            from openpyxl import Workbook
            output = io.BytesIO()
            book = Workbook()
            sheet = book.active
            sheet.title = "RFQ"
            sheet.append(["REQUEST FOR QUOTATION"])
            sheet.append(["Enquiry Number", enq["number"]])
            sheet.append(["Date", issue_date])
            sheet.append(["To (Vendor)", vendor_name])
            sheet.append(["Subject", enq.get("subject") or ""])
            sheet.append(["Terms", enq.get("terms") or ""])
            sheet.append([])
            sheet.append(flat_headers)
            for row in flat_rows:
                sheet.append([row["item"], row["qty"], row["unit"]])
            for column in sheet.columns:
                letter = column[0].column_letter
                sheet.column_dimensions[letter].width = min(40, max(12, max(len(str(c.value or "")) for c in column) + 2))
            book.save(output)
            return Response(
                content=output.getvalue(),
                media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                headers={"Content-Disposition": f'attachment; filename="{filename}.xlsx"', "X-Content-Type-Options": "nosniff"},
            )
        except ImportError:
            return export_rows(flat_rows, flat_headers, flat_fields, "xlsx", filename)

    # format == "pdf"
    try:
        from reportlab.lib import colors
        from reportlab.lib.pagesizes import A4
        from reportlab.lib.styles import ParagraphStyle
        from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
        from html import escape as html_escape

        output = io.BytesIO()
        doc = SimpleDocTemplate(output, pagesize=A4, leftMargin=40, rightMargin=40, topMargin=40, bottomMargin=40)
        title_style = ParagraphStyle("RfqTitle", fontName="Helvetica-Bold", fontSize=16, leading=20, textColor=colors.HexColor("#0f172a"))
        meta_style = ParagraphStyle("RfqMeta", fontName="Helvetica", fontSize=10, leading=14, textColor=colors.HexColor("#334155"))
        label_style = ParagraphStyle("RfqLabel", fontName="Helvetica-Bold", fontSize=10, leading=14, textColor=colors.HexColor("#0f172a"))
        hdr_style = ParagraphStyle("RfqHdr", fontName="Helvetica-Bold", fontSize=9, leading=11, textColor=colors.white)
        cell_style = ParagraphStyle("RfqCell", fontName="Helvetica", fontSize=9, leading=11, textColor=colors.HexColor("#1e293b"))

        story = [
            Paragraph("REQUEST FOR QUOTATION", title_style),
            Spacer(1, 10),
            Paragraph(f"<b>Enquiry Number:</b> {html_escape(enq['number'])}", meta_style),
            Paragraph(f"<b>Date:</b> {html_escape(issue_date)}", meta_style),
            Paragraph(f"<b>To (Vendor):</b> {html_escape(vendor_name)}", meta_style),
            Paragraph(f"<b>Subject:</b> {html_escape(enq.get('subject') or '-')}", meta_style),
            Paragraph(f"<b>Terms:</b> {html_escape(enq.get('terms') or '-')}", meta_style),
            Spacer(1, 14),
        ]
        table_data = [[Paragraph("#", hdr_style), Paragraph("Item", hdr_style), Paragraph("Qty", hdr_style), Paragraph("Unit", hdr_style)]]
        for i, line in enumerate(lines, start=1):
            table_data.append([
                Paragraph(str(i), cell_style),
                Paragraph(html_escape(line["item_name_snapshot"]), cell_style),
                Paragraph(str(line["quantity"]), cell_style),
                Paragraph(html_escape(line["unit"] or ""), cell_style),
            ])
        table = Table(table_data, colWidths=[30, 330, 60, 90], repeatRows=1)
        table.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1e3a5f")),
            ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
            ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#cbd5e1")),
            ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f1f5f9")]),
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("TOPPADDING", (0, 0), (-1, -1), 5),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ("LEFTPADDING", (0, 0), (-1, -1), 6),
            ("RIGHTPADDING", (0, 0), (-1, -1), 6),
        ]))
        story.append(table)
        doc.build(story)
        return Response(
            content=output.getvalue(),
            media_type="application/pdf",
            headers={"Content-Disposition": f'attachment; filename="{filename}.pdf"', "X-Content-Type-Options": "nosniff"},
        )
    except ImportError:
        return export_rows(flat_rows, flat_headers, flat_fields, "pdf", filename)
