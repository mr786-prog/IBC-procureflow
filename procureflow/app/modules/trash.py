"""Recycle-bin endpoints for soft-deleted procurement documents."""

from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request

from ..core.audit import log_audit
from ..core.db import get_connection
from ..core.permissions import require_manager
from ..core.security import get_current_user

router = APIRouter(prefix="/api/v1/trash", tags=["trash"])

RETENTION_DAYS = 15

_DOC_TYPES = {
    "requisition": ("requisitions", "requested_by"),
    "enquiry": ("enquiries", "created_by"),
    "purchase_order": ("purchase_orders", "created_by"),
    "grn": ("grns", "received_by"),
    "lr": ("lrs", "created_by"),
}


def _cutoff_iso() -> str:
    return (datetime.now(timezone.utc) - timedelta(days=RETENTION_DAYS)).isoformat()


def purge_deleted_documents() -> dict:
    """Permanently remove documents that have been in the trash past the retention window."""
    conn = get_connection()
    cursor = conn.cursor()
    cutoff = _cutoff_iso()
    counts = {"purchase_orders": 0, "grns": 0, "lrs": 0, "requisitions": 0, "enquiries": 0}

    # Purchase orders first so their lines/GRNs/LRs are removed before requisitions/enquiries.
    expired_pos = [row[0] for row in cursor.execute(
        "SELECT id FROM purchase_orders WHERE deleted_at IS NOT NULL AND deleted_at < ?",
        (cutoff,),
    ).fetchall()]
    for po_id in expired_pos:
        with conn:
            conn.execute("DELETE FROM grn_lines WHERE grn_id IN (SELECT id FROM grns WHERE purchase_order_id = ?)", (po_id,))
            conn.execute("DELETE FROM grns WHERE purchase_order_id = ?", (po_id,))
            conn.execute("DELETE FROM lrs WHERE purchase_order_id = ?", (po_id,))
            conn.execute("DELETE FROM purchase_orders WHERE id = ?", (po_id,))
            counts["purchase_orders"] += 1

    expired_grns = cursor.execute(
        "SELECT id, purchase_order_id FROM grns WHERE deleted_at IS NOT NULL AND deleted_at < ?",
        (cutoff,),
    ).fetchall()
    for grn_id, po_id in expired_grns:
        with conn:
            reversals = cursor.execute(
                "SELECT po_line_id, accepted_qty FROM grn_lines WHERE grn_id = ?", (grn_id,)
            ).fetchall()
            conn.executemany(
                "UPDATE po_lines SET received_qty = MAX(0, received_qty - ?) WHERE id = ?",
                [(row["accepted_qty"], row["po_line_id"]) for row in reversals],
            )
            totals = cursor.execute("""
            SELECT SUM(quantity) AS total_ordered, SUM(received_qty) AS total_received
            FROM po_lines WHERE purchase_order_id = ?
            """, (po_id,)).fetchone()
            tot_ordered, tot_rec = totals["total_ordered"] or 0.0, totals["total_received"] or 0.0
            po_status = "sent" if tot_rec == 0 else ("received" if tot_rec >= tot_ordered else "part_received")
            conn.execute("UPDATE purchase_orders SET status = ?, updated_at = ? WHERE id = ?",
                         (po_status, datetime.now(timezone.utc).isoformat(), po_id))
            conn.execute("DELETE FROM grn_lines WHERE grn_id = ?", (grn_id,))
            conn.execute("DELETE FROM grns WHERE id = ?", (grn_id,))
            counts["grns"] += 1

    expired_lrs = [row[0] for row in cursor.execute(
        "SELECT id FROM lrs WHERE deleted_at IS NOT NULL AND deleted_at < ?",
        (cutoff,),
    ).fetchall()]
    for lr_id in expired_lrs:
        with conn:
            conn.execute("DELETE FROM lrs WHERE id = ?", (lr_id,))
            counts["lrs"] += 1

    expired_prs = [row[0] for row in cursor.execute(
        "SELECT id FROM requisitions WHERE deleted_at IS NOT NULL AND deleted_at < ?",
        (cutoff,),
    ).fetchall()]
    for req_id in expired_prs:
        with conn:
            conn.execute("UPDATE enquiries SET requisition_id = NULL WHERE requisition_id = ?", (req_id,))
            conn.execute("UPDATE purchase_orders SET source_requisition_id = NULL WHERE source_requisition_id = ?", (req_id,))
            conn.execute("""
            UPDATE po_lines SET requisition_line_id = NULL
            WHERE requisition_line_id IN (SELECT id FROM requisition_lines WHERE requisition_id = ?)
            """, (req_id,))
            conn.execute("""
            UPDATE enquiry_lines SET requisition_line_id = NULL
            WHERE requisition_line_id IN (SELECT id FROM requisition_lines WHERE requisition_id = ?)
            """, (req_id,))
            conn.execute("DELETE FROM requisitions WHERE id = ?", (req_id,))
            counts["requisitions"] += 1

    expired_enquiries = [row[0] for row in cursor.execute(
        "SELECT id FROM enquiries WHERE deleted_at IS NOT NULL AND deleted_at < ?",
        (cutoff,),
    ).fetchall()]
    for enq_id in expired_enquiries:
        req_line_ids = [row[0] for row in cursor.execute(
            "SELECT requisition_line_id FROM enquiry_lines WHERE enquiry_id = ? AND requisition_line_id IS NOT NULL",
            (enq_id,),
        ).fetchall()]
        with conn:
            conn.execute("UPDATE purchase_orders SET source_enquiry_id = NULL WHERE source_enquiry_id = ?", (enq_id,))
            conn.execute("DELETE FROM enquiries WHERE id = ?", (enq_id,))
            for req_line_id in req_line_ids:
                still_used = cursor.execute(
                    "SELECT COUNT(*) FROM enquiry_lines WHERE requisition_line_id = ?",
                    (req_line_id,),
                ).fetchone()[0]
                if still_used == 0:
                    conn.execute("UPDATE requisition_lines SET procure_status = 'open' WHERE id = ?", (req_line_id,))
            counts["enquiries"] += 1

    return counts


@router.get("")
def list_trash(user: dict = Depends(get_current_user)):
    purge_deleted_documents()
    conn = get_connection()
    cursor = conn.cursor()
    is_manager = user["role"] == "manager"

    def owner_clause(column: str):
        return "" if is_manager else f" AND {column} = ?"

    pr_params = [] if is_manager else [user["id"]]
    enq_params = [] if is_manager else [user["id"]]
    po_params = [] if is_manager else [user["id"]]
    grn_params = [] if is_manager else [user["id"]]
    lr_params = [] if is_manager else [user["id"]]

    requisitions = [dict(r) for r in cursor.execute(f"""
    SELECT id, number, status, purpose, deleted_at, created_at, requested_by
    FROM requisitions WHERE deleted_at IS NOT NULL{owner_clause("requested_by")}
    ORDER BY deleted_at DESC LIMIT 500
    """, pr_params).fetchall()]

    enquiries = [dict(r) for r in cursor.execute(f"""
    SELECT id, number, status, subject, deleted_at, created_at, created_by
    FROM enquiries WHERE deleted_at IS NOT NULL{owner_clause("created_by")}
    ORDER BY deleted_at DESC LIMIT 500
    """, enq_params).fetchall()]

    purchase_orders = [dict(r) for r in cursor.execute(f"""
    SELECT id, number, status, order_date, deleted_at, created_at, created_by
    FROM purchase_orders WHERE deleted_at IS NOT NULL{owner_clause("created_by")}
    ORDER BY deleted_at DESC LIMIT 500
    """, po_params).fetchall()]

    grns = [dict(r) for r in cursor.execute(f"""
    SELECT id, number, status, received_date, deleted_at, created_at, received_by
    FROM grns WHERE deleted_at IS NOT NULL{owner_clause("received_by")}
    ORDER BY deleted_at DESC LIMIT 500
    """, grn_params).fetchall()]

    lrs = [dict(r) for r in cursor.execute(f"""
    SELECT id, number, lr_date, payment_status, deleted_at, created_at, created_by, purchase_order_id
    FROM lrs WHERE deleted_at IS NOT NULL{owner_clause("created_by")}
    ORDER BY deleted_at DESC LIMIT 500
    """, lr_params).fetchall()]

    return {
        "retention_days": RETENTION_DAYS,
        "requisitions": requisitions,
        "enquiries": enquiries,
        "purchase_orders": purchase_orders,
        "grns": grns,
        "lrs": lrs,
    }


@router.post("/purge")
def purge_trash(user: dict = Depends(get_current_user)):
    require_manager(user)
    return {"status": "success", "purged": purge_deleted_documents()}


@router.post("/{doc_type}/{doc_id}/restore")
def restore_document(doc_type: str, doc_id: str, request: Request, user: dict = Depends(get_current_user)):
    if doc_type not in _DOC_TYPES:
        raise HTTPException(status_code=404, detail="Unknown document type")
    table, owner_column = _DOC_TYPES[doc_type]
    conn = get_connection()
    cursor = conn.cursor()
    row = cursor.execute(f"SELECT * FROM {table} WHERE id = ? AND deleted_at IS NOT NULL", (doc_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Deleted document not found")
    row = dict(row)
    if user["role"] != "manager" and row.get(owner_column) != user["id"]:
        raise HTTPException(status_code=403, detail="You can only restore your own documents.")

    now = datetime.now(timezone.utc).isoformat()
    updated_at_sql = "" if table == "grns" else ", updated_at = ?"
    params = (doc_id,) if table == "grns" else (now, doc_id)
    with conn:
        conn.execute(f"UPDATE {table} SET deleted_at = NULL{updated_at_sql} WHERE id = ?", params)
        log_audit(
            action=f"{doc_type}.restore",
            entity_type=doc_type,
            entity_id=doc_id,
            actor_id=user["id"],
            actor_email=user["email"],
            before_data={"deleted_at": row.get("deleted_at")},
            after_data={"deleted_at": None},
            ip=request.client.host if request.client else None,
            conn=conn,
            commit=False,
        )
    return {"status": "success", "message": "Document restored"}
