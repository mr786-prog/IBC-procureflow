from datetime import datetime, timezone
from typing import Any
from .db import get_connection

def get_financial_year(dt: datetime = None) -> str:
    """Financial year runs from 1 April to 31 March. Format: 2026-27"""
    if dt is None:
        dt = datetime.now(timezone.utc)
    year = dt.year
    if dt.month >= 4:
        return f"{year}-{str(year + 1)[-2:]}"
    else:
        return f"{year - 1}-{str(year)[-2:]}"

def generate_document_number(doc_type: str, conn: Any = None) -> str:
    """
    Format examples:
    - PR:  IBC/PR/2026-27/00001
    - ENQ: IBC/ENQ/2026-27/00001
    - PO:  IBC/PO/2026-27/00001
    - GRN: IBC/GRN/2026-27/00001

    When a connection is supplied, the sequence increment joins the caller's
    transaction and is committed by the caller. A connection created here is
    committed and closed before returning.
    """
    fy_label = get_financial_year()
    close_conn = False
    if conn is None:
        conn = get_connection()
        close_conn = True

    try:
        cursor = conn.cursor()
        cursor.execute("""
        INSERT INTO document_sequences (doc_type, fy_label, last_number)
        VALUES (?, ?, 1)
        ON CONFLICT(doc_type, fy_label) DO UPDATE SET
            last_number = document_sequences.last_number + 1
        RETURNING document_sequences.last_number;
        """, (doc_type.upper(), fy_label))
        
        row = cursor.fetchone()
        next_val = row[0] if row else 1
        if close_conn:
            conn.commit()
        
        return f"IBC/{doc_type.upper()}/{fy_label}/{next_val:05d}"
    finally:
        if close_conn:
            conn.close()
