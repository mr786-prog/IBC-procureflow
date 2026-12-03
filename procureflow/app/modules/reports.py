import csv
import io
import zipfile
from html import escape
from fastapi import APIRouter, Depends, Query, Response
from ..core.db import get_connection
from ..core.security import get_current_user
from ..core.permissions import require_manager

router = APIRouter(prefix="/api/v1/reports", tags=["reports"])


def _safe_spreadsheet_value(value):
    if isinstance(value, str) and value.lstrip(" \t\r\n")[:1] in {"=", "+", "-", "@"}:
        return "'" + value
    return value


def _excel_col_name(idx: int) -> str:
    name = ""
    while idx > 0:
        idx, rem = divmod(idx - 1, 26)
        name = chr(65 + rem) + name
    return name


def _fallback_xlsx_bytes(rows, headers, fields) -> bytes:
    """Minimal pure-Python OOXML .xlsx generator used only if openpyxl is missing."""
    all_rows = [headers] + [
        [_safe_spreadsheet_value(row.get(field)) for field in fields]
        for row in rows
    ]
    sheet_rows_xml = []
    for r_idx, row_vals in enumerate(all_rows, start=1):
        cells_xml = []
        for c_idx, val in enumerate(row_vals, start=1):
            ref = f"{_excel_col_name(c_idx)}{r_idx}"
            if val is None or val == "":
                continue
            if isinstance(val, (int, float)) and not isinstance(val, bool):
                cells_xml.append(f'<c r="{ref}" t="n"><v>{val}</v></c>')
            else:
                text = escape(str(val))
                cells_xml.append(f'<c r="{ref}" t="inlineStr"><is><t>{text}</t></is></c>')
        sheet_rows_xml.append(f'<row r="{r_idx}">{"".join(cells_xml)}</row>')

    sheet_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        f'<sheetData>{"".join(sheet_rows_xml)}</sheetData>'
        '</worksheet>'
    )
    content_types = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        '</Types>'
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
        '</Relationships>'
    )
    wb_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
        '</Relationships>'
    )
    workbook = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        '<sheets><sheet name="Report" sheetId="1" r:id="rId1"/></sheets>'
        '</workbook>'
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("_rels/.rels", rels)
        zf.writestr("xl/_rels/workbook.xml.rels", wb_rels)
        zf.writestr("xl/workbook.xml", workbook)
        zf.writestr("xl/worksheets/sheet1.xml", sheet_xml)
    return buf.getvalue()


def _fallback_pdf_bytes(rows, headers, fields, title: str) -> bytes:
    """Minimal pure-Python PDF 1.4 generator used only if reportlab is missing."""
    def pdf_esc(s: str) -> str:
        return s.encode("latin-1", "replace").decode("latin-1").replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")

    lines_out = [title.upper().replace("_", " "), " | ".join(str(h) for h in headers), "-" * 110]
    if not rows:
        lines_out.append("No records found.")
    for row in rows:
        vals = [str(row.get(f) if row.get(f) is not None else "")[:28].replace("\n", " ") for f in fields]
        lines_out.append(" | ".join(vals))

    per_page = 42
    pages_lines = [lines_out[i:i + per_page] for i in range(0, len(lines_out), per_page)] or [["No records found."]]

    objects: list[bytes] = []
    # 1: Catalog, 2: Pages, 3: Font
    objects.append(b"1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n")
    page_obj_nums = []
    next_id = 4
    page_entries = []
    for plines in pages_lines:
        content_id = next_id
        page_id = next_id + 1
        next_id += 2
        stream_cmds = ["BT", "/F1 8 Tf", "28 565 Td", "12 TL"]
        for idx, line in enumerate(plines):
            if idx == 0:
                stream_cmds.append(f"({pdf_esc(line[:135])}) Tj")
            else:
                stream_cmds.append(f"T* ({pdf_esc(line[:135])}) Tj")
        stream_cmds.append("ET")
        stream_bytes = "\n".join(stream_cmds).encode("latin-1", "replace")
        content_obj = (
            f"{content_id} 0 obj << /Length {len(stream_bytes)} >> stream\n".encode("ascii")
            + stream_bytes
            + b"\nendstream endobj\n"
        )
        page_obj = (
            f"{page_id} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] "
            f"/Resources << /Font << /F1 3 0 R >> >> /Contents {content_id} 0 R >> endobj\n"
        ).encode("ascii")
        page_obj_nums.append(page_id)
        page_entries.append((content_obj, page_obj))

    kids = " ".join(f"{pid} 0 R" for pid in page_obj_nums)
    objects.append(f"2 0 obj << /Type /Pages /Kids [{kids}] /Count {len(page_obj_nums)} >> endobj\n".encode("ascii"))
    objects.append(b"3 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Courier >> endobj\n")
    for c_obj, p_obj in page_entries:
        objects.append(c_obj)
        objects.append(p_obj)

    out = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for obj in objects:
        offsets.append(len(out))
        out.extend(obj)
    xref_pos = len(out)
    out.extend(f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode("ascii"))
    for off in offsets[1:]:
        out.extend(f"{off:010d} 00000 n \n".encode("ascii"))
    out.extend(f"trailer << /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("ascii"))
    return bytes(out)


def export_rows(rows, headers, fields, fmt, filename):
    if fmt == "xlsx":
        try:
            from openpyxl import Workbook
            output = io.BytesIO()
            book = Workbook()
            sheet = book.active
            sheet.title = "Report"
            sheet.append(headers)
            for row in rows:
                sheet.append([_safe_spreadsheet_value(row.get(field)) for field in fields])
            sheet.freeze_panes = "A2"
            sheet.auto_filter.ref = sheet.dimensions
            for column in sheet.columns:
                letter = column[0].column_letter
                sheet.column_dimensions[letter].width = min(32, max(12, max(len(str(cell.value or "")) for cell in column) + 2))
            book.save(output)
            xlsx_bytes = output.getvalue()
        except ImportError:
            xlsx_bytes = _fallback_xlsx_bytes(rows, headers, fields)
        return Response(
            content=xlsx_bytes,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f'attachment; filename="{filename}.xlsx"', "X-Content-Type-Options": "nosniff"},
        )
    if fmt == "pdf":
        try:
            from reportlab.lib import colors
            from reportlab.lib.pagesizes import landscape, A4
            from reportlab.lib.styles import ParagraphStyle
            from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

            output = io.BytesIO()
            doc = SimpleDocTemplate(
                output,
                pagesize=landscape(A4),
                leftMargin=20,
                rightMargin=20,
                topMargin=20,
                bottomMargin=20,
            )
            title_style = ParagraphStyle("ExpTitle", fontName="Helvetica-Bold", fontSize=11, leading=14, textColor=colors.HexColor("#0f172a"))
            hdr_style = ParagraphStyle("ExpHdr", fontName="Helvetica-Bold", fontSize=7.5, leading=9.5, textColor=colors.white)
            cell_style = ParagraphStyle("ExpCell", fontName="Helvetica", fontSize=7, leading=9, textColor=colors.HexColor("#1e293b"))

            data = [[Paragraph(escape(str(h)), hdr_style) for h in headers]]
            if rows:
                for row in rows:
                    row_cells = []
                    for field in fields:
                        val = row.get(field)
                        txt = "" if val is None else str(val)
                        if len(txt) > 500:
                            txt = txt[:497] + "..."
                        row_cells.append(Paragraph(escape(txt).replace("\n", "<br/>"), cell_style))
                    data.append(row_cells)
            else:
                data.append([Paragraph("No records found." if idx == 0 else "", cell_style) for idx in range(len(headers))])

            num_cols = max(1, len(headers))
            avail_width = landscape(A4)[0] - 40
            # Weight column widths based on header + sample content lengths so wide tables fit cleanly.
            weights = []
            for idx, (hdr, fld) in enumerate(zip(headers, fields)):
                sample_max = max([len(str(hdr))] + [min(45, len(str(r.get(fld) or ""))) for r in rows[:25]])
                weights.append(max(8, sample_max))
            total_w = sum(weights) or num_cols
            col_widths = [max(36, avail_width * (w / total_w)) for w in weights]
            scale = avail_width / sum(col_widths)
            col_widths = [w * scale for w in col_widths]

            table = Table(data, colWidths=col_widths, repeatRows=1)
            table.setStyle(TableStyle([
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1e3a5f")),
                ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                ("GRID", (0, 0), (-1, -1), 0.35, colors.HexColor("#cbd5e1")),
                ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f1f5f9")]),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                ("LEFTPADDING", (0, 0), (-1, -1), 4),
                ("RIGHTPADDING", (0, 0), (-1, -1), 4),
            ]))
            doc.build([
                Paragraph(escape(f"IBC ProcureFlow — {filename.replace('_', ' ').title()}"), title_style),
                Spacer(1, 8),
                table,
            ])
            pdf_bytes = output.getvalue()
        except ImportError:
            pdf_bytes = _fallback_pdf_bytes(rows, headers, fields, filename)
        return Response(
            content=pdf_bytes,
            media_type="application/pdf",
            headers={"Content-Disposition": f'attachment; filename="{filename}.pdf"', "X-Content-Type-Options": "nosniff"},
        )
    return None

def csv_safe(value):
    if isinstance(value, str) and value.lstrip(" \t\r\n")[:1] in {"=", "+", "-", "@"}:
        return "'" + value
    return value

@router.get("/summary")
def get_dashboard_summary(user: dict = Depends(get_current_user)):
    require_manager(user)
    conn = get_connection()
    try:
        cursor = conn.cursor()
        cursor.execute("""
        SELECT
            (SELECT COUNT(*) FROM requisitions WHERE status = 'submitted' AND deleted_at IS NULL) AS prs_to_approve,
            (SELECT COUNT(*) FROM purchase_orders WHERE status = 'pending_approval' AND deleted_at IS NULL) AS pos_to_approve,
            (SELECT COUNT(*) FROM purchase_orders WHERE status IN ('approved', 'sent', 'part_received') AND deleted_at IS NULL) AS open_pos,
            (SELECT COALESCE(SUM(grand_total), 0.0) FROM purchase_orders WHERE status IN ('approved', 'sent', 'part_received', 'received') AND deleted_at IS NULL) AS total_spend
        """)
        metrics = cursor.fetchone()
        prs_to_approve, pos_to_approve, open_pos, total_spend = metrics[0], metrics[1], metrics[2], metrics[3]

        cursor.execute("""
        SELECT occurred_at, actor_email, action, entity_type, entity_id
        FROM audit_log ORDER BY id DESC LIMIT 8
        """)
        recent_activity = [dict(r) for r in cursor.fetchall()]

        return {
            "prs_to_approve": prs_to_approve,
            "pos_to_approve": pos_to_approve,
            "open_pos": open_pos,
            "total_spend": total_spend,
            "recent_activity": recent_activity
        }
    finally:
        conn.close()

@router.get("/item-price-history")
def item_price_history(item_id: str = Query(...), format: str = "json", user: dict = Depends(get_current_user)):
    require_manager(user)
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute("""
    SELECT po.number as po_number, po.order_date, v.name as vendor_name,
           pl.item_name_snapshot, pl.rate, pl.quantity, pl.unit, pl.line_total
    FROM po_lines pl
    JOIN purchase_orders po ON pl.purchase_order_id = po.id
    JOIN vendors v ON po.vendor_id = v.id
    WHERE pl.item_id = ? AND po.status NOT IN ('draft', 'cancelled')
    ORDER BY po.order_date DESC
    """, (item_id,))
    rows = [dict(r) for r in cursor.fetchall()]
    
    if format == "csv":
        output = io.StringIO()
        writer = csv.writer(output)
        writer.writerow(["PO Number", "Date", "Vendor", "Item", "Rate", "Quantity", "Unit", "Total"])
        for r in rows:
            writer.writerow([csv_safe(r["po_number"]), csv_safe(r["order_date"]), csv_safe(r["vendor_name"]), csv_safe(r["item_name_snapshot"]), r["rate"], r["quantity"], csv_safe(r["unit"]), r["line_total"]])
        return Response(content="\ufeff" + output.getvalue(), media_type="text/csv; charset=utf-8", headers={"Content-Disposition": "attachment; filename=item_price_history.csv", "X-Content-Type-Options": "nosniff"})
        
    return rows

@router.get("/pending-deliveries")
def pending_deliveries(format: str = "json", user: dict = Depends(get_current_user)):
    require_manager(user)
    conn = get_connection()
    cursor = conn.cursor()
    cursor.execute("""
    SELECT po.number as po_number, po.order_date, po.delivery_date, v.name as vendor_name,
           pl.item_name_snapshot, pl.quantity as ordered_qty, pl.received_qty,
           (pl.quantity - pl.received_qty) as pending_qty, pl.unit
    FROM po_lines pl
    JOIN purchase_orders po ON pl.purchase_order_id = po.id
    JOIN vendors v ON po.vendor_id = v.id
    WHERE po.status IN ('approved', 'sent', 'part_received')
      AND (pl.quantity - pl.received_qty) > 0
    ORDER BY po.delivery_date ASC
    """)
    rows = [dict(r) for r in cursor.fetchall()]

    headers = ["PO Number", "Order Date", "Delivery Date", "Vendor", "Item", "Ordered Qty", "Received Qty", "Pending Qty", "Unit"]
    fields = ["po_number", "order_date", "delivery_date", "vendor_name", "item_name_snapshot", "ordered_qty", "received_qty", "pending_qty", "unit"]
    exported = export_rows(rows, headers, fields, format, "pending_deliveries")
    if exported:
        return exported
    
    if format == "csv":
        output = io.StringIO()
        writer = csv.writer(output)
        writer.writerow(["PO Number", "Order Date", "Delivery Date", "Vendor", "Item", "Ordered Qty", "Received Qty", "Pending Qty", "Unit"])
        for r in rows:
            writer.writerow([csv_safe(r["po_number"]), csv_safe(r["order_date"]), csv_safe(r["delivery_date"]), csv_safe(r["vendor_name"]), csv_safe(r["item_name_snapshot"]), r["ordered_qty"], r["received_qty"], r["pending_qty"], csv_safe(r["unit"])])
        return Response(content="\ufeff" + output.getvalue(), media_type="text/csv; charset=utf-8", headers={"Content-Disposition": "attachment; filename=pending_deliveries.csv", "X-Content-Type-Options": "nosniff"})
        
    return rows
