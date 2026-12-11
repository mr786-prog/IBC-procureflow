"""Zoho Books item synchronisation."""

import logging
import threading
import time
from datetime import datetime, timezone, timedelta
from typing import Any, Callable, Optional
import uuid

import requests
from fastapi import HTTPException

from ..config import settings
from .db import get_connection

_ZOHO_SYNC_LOCK = threading.Lock()
_ZOHO_SYNC_RUNNING = False
_ZOHO_LAST_CHECK_AT = 0.0
_ZOHO_JOB_STATUS_LOCK = threading.Lock()
_ZOHO_JOB_STATUS: dict[str, Any] = {"state": "idle"}
_ZOHO_VENDOR_JOB_LOCK = threading.Lock()
_ZOHO_VENDOR_JOB_STATUS: dict[str, Any] = {"state": "idle"}
_logger = logging.getLogger(__name__)


def _setting(conn, key: str) -> str:
    row = conn.execute("SELECT value FROM app_settings WHERE key = ?", (key,)).fetchone()
    return row[0] if row else ""


def _save_setting(conn, key: str, value: str) -> None:
    conn.execute(
        "INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (key, value),
    )


def _access_token(conn) -> str:
    access_token = _setting(conn, "zoho_access_token")
    if access_token:
        return access_token
    refresh_token = _setting(conn, "zoho_refresh_token")
    if not refresh_token:
        raise HTTPException(status_code=409, detail="Connect Zoho before importing items.")
    response = requests.post(
        "https://accounts.zoho.in/oauth/v2/token",
        data={"refresh_token": refresh_token, "client_id": settings.ZOHO_CLIENT_ID,
              "client_secret": settings.ZOHO_CLIENT_SECRET, "grant_type": "refresh_token"},
        timeout=15,
    )
    try:
        token_data = response.json()
    except ValueError:
        token_data = {}
    if not response.ok or not token_data.get("access_token"):
        reason = token_data.get("error") or f"HTTP {response.status_code}"
        raise HTTPException(status_code=502, detail=f"Zoho token refresh failed ({reason}). Reconnect Zoho.")
    access_token = token_data["access_token"]
    _save_setting(conn, "zoho_access_token", access_token)
    conn.commit()
    return access_token


def _zoho_item(item: dict[str, Any], now: str) -> tuple:
    zoho_id = str(item.get("item_id") or "").strip()
    if not zoho_id:
        raise ValueError("Zoho returned an item without item_id")
    sku = str(item.get("sku") or f"zoho-{zoho_id}").strip()
    try:
        rate = float(item.get("rate") or 0)
    except (TypeError, ValueError):
        rate = 0.0
    try:
        tax = float(item.get("tax_percentage") or 0)
    except (TypeError, ValueError):
        tax = 0.0
    return (
        f"item-zoho-{zoho_id}", zoho_id, sku, str(item.get("name") or zoho_id).strip(),
        item.get("description") or item.get("purchase_description"), item.get("part_number"),
        item.get("hsn_or_sac"), item.get("unit") or "pcs", rate, tax, "INR",
        1 if str(item.get("status", "active")).lower() == "active" else 0,
        "zoho_books", "{}", now, now,
    )


def _upsert_zoho_items_batch(conn, rows: list[tuple]) -> tuple[int, int]:
    """Batch-upsert one page of Zoho items; return (created, updated)."""
    if not rows:
        return 0, 0
    existing_zoho_ids = {
        r[0] for r in conn.execute("SELECT zoho_item_id FROM items WHERE zoho_item_id IS NOT NULL").fetchall()
    }
    sku_owners = {
        r[0]: r[1] for r in conn.execute("SELECT sku, zoho_item_id FROM items").fetchall()
    }
    prepared: list[tuple] = []
    created = 0
    updated = 0
    for row in rows:
        values = list(row)
        zoho_id = values[1]
        sku = values[2]
        owner = sku_owners.get(sku)
        if sku in sku_owners and owner != zoho_id:
            sku = f"zoho-{zoho_id}"
            while sku in sku_owners and sku_owners[sku] != zoho_id:
                sku = f"zoho-{zoho_id}-{len(sku_owners)}"
            values[2] = sku
        sku_owners[sku] = zoho_id
        if zoho_id in existing_zoho_ids:
            updated += 1
        else:
            created += 1
            existing_zoho_ids.add(zoho_id)
        prepared.append(tuple(values))

    conn.executemany(
        """INSERT INTO items (id, zoho_item_id, sku, name, description, part_number, hsn_code,
           unit, default_rate, default_tax_percent, currency, active, source, custom_values,
           created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(zoho_item_id) DO UPDATE SET sku=excluded.sku, name=excluded.name,
           description=excluded.description, part_number=excluded.part_number,
           hsn_code=excluded.hsn_code, unit=excluded.unit, default_rate=excluded.default_rate,
           default_tax_percent=excluded.default_tax_percent, currency=excluded.currency,
           active=excluded.active, source=excluded.source, updated_at=excluded.updated_at""",
        prepared,
    )
    return created, updated


def sync_zoho_items(progress_callback: Optional[Callable[[dict[str, Any]], None]] = None) -> dict[str, Any]:
    # A catalogue GET can start a background refresh just before a manager
    # clicks Sync. Serialize both paths so they cannot contend on the unique
    # item indexes and trip the database statement timeout.
    with _ZOHO_SYNC_LOCK:
        return _sync_zoho_items_locked(progress_callback)


def _sync_zoho_items_locked(progress_callback: Optional[Callable[[dict[str, Any]], None]] = None) -> dict[str, Any]:
    global _ZOHO_LAST_CHECK_AT
    if not settings.zoho_enabled:
        raise HTTPException(status_code=503, detail="ZOHO_CLIENT_ID and ZOHO_CLIENT_SECRET are required.")
    if not settings.ZOHO_ORGANIZATION_ID:
        raise HTTPException(status_code=503, detail="ZOHO_ORGANIZATION_ID is required.")
    conn = get_connection()
    try:
        access_token = _access_token(conn)
        page, created, updated, active_count, inactive_count = 1, 0, 0, 0, 0
        now = datetime.now(timezone.utc).isoformat()
        while True:
            refreshed_after_unauthorized = False
            while True:
                response = requests.get(
                    f"{settings.ZOHO_API_BASE_URL}/items",
                    headers={"Authorization": f"Zoho-oauthtoken {access_token}"},
                    params={"organization_id": settings.ZOHO_ORGANIZATION_ID, "page": page, "per_page": 200},
                    timeout=30,
                )
                if response.status_code == 401 and _setting(conn, "zoho_refresh_token") and not refreshed_after_unauthorized:
                    _save_setting(conn, "zoho_access_token", "")
                    access_token = _access_token(conn)
                    refreshed_after_unauthorized = True
                    continue
                break
            if not response.ok:
                try:
                    error_body = response.json()
                    reason = error_body.get("message") or error_body.get("code")
                except ValueError:
                    reason = None
                reason = f": {reason}" if reason else ""
                raise HTTPException(status_code=502, detail=f"Zoho Books item request failed ({response.status_code}){reason}.")
            try:
                payload = response.json()
            except ValueError:
                raise HTTPException(status_code=502, detail="Zoho Books returned an invalid response.")
            if payload.get("code", 0) not in (0, "0"):
                raise HTTPException(status_code=502, detail=f"Zoho Books item request failed ({payload.get('code')}): {payload.get('message', 'Unknown Zoho error')}.")
            items = payload.get("items", [])
            if not items:
                break
            page_rows: list[tuple] = []
            for item in items:
                values = _zoho_item(item, now)
                if values[11]:
                    active_count += 1
                else:
                    inactive_count += 1
                page_rows.append(values)
            c_inc, u_inc = _upsert_zoho_items_batch(conn, page_rows)
            created += c_inc
            updated += u_inc
            conn.commit()
            if progress_callback:
                progress_callback({
                    "page": page,
                    "processed": active_count + inactive_count,
                    "created": created,
                    "updated": updated,
                    "active": active_count,
                    "inactive": inactive_count,
                })
            if len(items) < 200:
                break
            page += 1
        _save_setting(conn, "zoho_items_last_sync", now)
        # Rows imported before the Books integration were Inventory records
        # with the generic `zoho` source. Retain them for historical foreign
        # keys, but keep them out of the Books catalogue.
        conn.execute(
            "UPDATE items SET source = 'zoho_inventory_legacy', active = 0 WHERE source = 'zoho'"
        )
        conn.commit()
        _ZOHO_LAST_CHECK_AT = time.monotonic()
        return {
            "status": "success", "created": created, "updated": updated, "pages": page,
            "active": active_count, "inactive": inactive_count,
        }
    finally:
        conn.close()


def get_zoho_item_sync_status(job_id: str) -> dict[str, Any]:
    with _ZOHO_JOB_STATUS_LOCK:
        if _ZOHO_JOB_STATUS.get("job_id") != job_id:
            raise HTTPException(status_code=404, detail="Zoho sync job not found or expired.")
        return dict(_ZOHO_JOB_STATUS)


def start_zoho_item_sync() -> dict[str, Any]:
    with _ZOHO_JOB_STATUS_LOCK:
        if _ZOHO_JOB_STATUS.get("state") == "running":
            return dict(_ZOHO_JOB_STATUS)
        job_id = uuid.uuid4().hex
        _ZOHO_JOB_STATUS.clear()
        _ZOHO_JOB_STATUS.update({
            "job_id": job_id, "state": "running", "page": 0, "processed": 0,
            "created": 0, "updated": 0, "active": 0, "inactive": 0,
            "started_at": datetime.now(timezone.utc).isoformat(),
        })
    threading.Thread(target=_run_zoho_item_sync, args=(job_id,), daemon=True).start()
    with _ZOHO_JOB_STATUS_LOCK:
        return dict(_ZOHO_JOB_STATUS)


def get_zoho_vendor_sync_status(job_id: str) -> dict[str, Any]:
    with _ZOHO_VENDOR_JOB_LOCK:
        if _ZOHO_VENDOR_JOB_STATUS.get("job_id") != job_id:
            raise HTTPException(status_code=404, detail="Zoho vendor sync job not found or expired.")
        return dict(_ZOHO_VENDOR_JOB_STATUS)


def start_zoho_vendor_sync() -> dict[str, Any]:
    with _ZOHO_VENDOR_JOB_LOCK:
        if _ZOHO_VENDOR_JOB_STATUS.get("state") == "running":
            return dict(_ZOHO_VENDOR_JOB_STATUS)
        job_id = uuid.uuid4().hex
        _ZOHO_VENDOR_JOB_STATUS.clear()
        _ZOHO_VENDOR_JOB_STATUS.update({"job_id": job_id, "state": "running", "processed": 0, "created": 0, "updated": 0})
    threading.Thread(target=_run_zoho_vendor_sync, args=(job_id,), daemon=True).start()
    with _ZOHO_VENDOR_JOB_LOCK:
        return dict(_ZOHO_VENDOR_JOB_STATUS)


def _run_zoho_vendor_sync(job_id: str) -> None:
    try:
        if not settings.zoho_enabled or not settings.ZOHO_ORGANIZATION_ID:
            raise RuntimeError("Zoho credentials and organization ID are required.")
        conn = get_connection()
        created = updated = processed = page = 0
        try:
            token = _access_token(conn)
            while True:
                response = requests.get(f"{settings.ZOHO_API_BASE_URL}/contacts", headers={"Authorization": f"Zoho-oauthtoken {token}"}, params={"organization_id": settings.ZOHO_ORGANIZATION_ID, "page": page + 1, "per_page": 200, "contact_type": "vendor"}, timeout=30)
                if response.status_code == 401 and _setting(conn, "zoho_refresh_token"):
                    _save_setting(conn, "zoho_access_token", "")
                    token = _access_token(conn)
                    response = requests.get(f"{settings.ZOHO_API_BASE_URL}/contacts", headers={"Authorization": f"Zoho-oauthtoken {token}"}, params={"organization_id": settings.ZOHO_ORGANIZATION_ID, "page": page + 1, "per_page": 200, "contact_type": "vendor"}, timeout=30)
                if not response.ok:
                    try:
                        error_body = response.json()
                        reason = error_body.get("message") or error_body.get("code")
                    except ValueError:
                        reason = None
                    if reason and "scope" in str(reason).lower():
                        raise RuntimeError(f"Zoho denied vendor access ({response.status_code}: {reason}). Reconnect Zoho and approve the Contacts read permission.")
                    raise RuntimeError(f"Zoho Books vendor request failed ({response.status_code}){': ' + str(reason) if reason else ''}.")
                body = response.json()
                if body.get("code", 0) not in (0, "0"):
                    raise RuntimeError(body.get("message", "Zoho contact sync failed"))
                contacts = body.get("contacts", [])
                if not contacts:
                    break
                now = datetime.now(timezone.utc).isoformat()
                for contact in contacts:
                    if contact.get("contact_type") not in (None, "vendor"):
                        continue
                    cid = str(contact.get("contact_id") or "").strip()
                    name = str(contact.get("contact_name") or contact.get("company_name") or "").strip()
                    if not cid or not name:
                        continue
                    exists = conn.execute("SELECT id FROM vendors WHERE zoho_contact_id = ?", (cid,)).fetchone()
                    values = (name, contact.get("contact_persons", [{}])[0].get("first_name") if contact.get("contact_persons") else None, contact.get("email"), contact.get("phone"), contact.get("mobile"), contact.get("gst_no"), contact.get("billing_address", {}).get("state_code"), ", ".join(filter(None, [contact.get("billing_address", {}).get("address"), contact.get("billing_address", {}).get("city"), contact.get("billing_address", {}).get("zip")])), contact.get("payment_terms_label"), 1 if contact.get("status", "active") == "active" else 0, now)
                    if exists:
                        conn.execute("UPDATE vendors SET name=?, contact_person=?, email=?, phone=?, whatsapp=?, gstin=?, state_code=?, address=?, default_payment_terms=?, active=?, source='zoho_books', updated_at=? WHERE zoho_contact_id=?", (*values, cid)); updated += 1
                    else:
                        conn.execute("INSERT INTO vendors (id, zoho_contact_id, name, contact_person, email, phone, whatsapp, gstin, state_code, address, default_payment_terms, active, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'zoho_books', ?, ?)", (f"ven-zoho-{cid}", cid, *values[:-1], now, now)); created += 1
                    processed += 1
                conn.commit(); page += 1
                with _ZOHO_VENDOR_JOB_LOCK:
                    if _ZOHO_VENDOR_JOB_STATUS.get("job_id") == job_id:
                        _ZOHO_VENDOR_JOB_STATUS.update({"page": page, "processed": processed, "created": created, "updated": updated})
                if len(contacts) < 200:
                    break
        finally:
            conn.close()
        result = {"state": "complete", "created": created, "updated": updated, "processed": processed}
    except Exception as exc:
        _logger.warning("Zoho Books vendor sync failed: %s", exc)
        result = {"state": "failed", "error": str(exc)}
    with _ZOHO_VENDOR_JOB_LOCK:
        if _ZOHO_VENDOR_JOB_STATUS.get("job_id") == job_id:
            _ZOHO_VENDOR_JOB_STATUS.update(result, finished_at=datetime.now(timezone.utc).isoformat())


def _run_zoho_item_sync(job_id: str) -> None:
    def report_progress(progress: dict[str, Any]) -> None:
        with _ZOHO_JOB_STATUS_LOCK:
            if _ZOHO_JOB_STATUS.get("job_id") == job_id:
                _ZOHO_JOB_STATUS.update(progress)

    try:
        result = sync_zoho_items(report_progress)
        with _ZOHO_JOB_STATUS_LOCK:
            if _ZOHO_JOB_STATUS.get("job_id") == job_id:
                _ZOHO_JOB_STATUS.update(result)
                _ZOHO_JOB_STATUS.update({
                    "state": "complete", "finished_at": datetime.now(timezone.utc).isoformat(),
                })
    except HTTPException as exc:
        error = str(exc.detail)
        _logger.warning("Zoho Books item sync failed: %s", error)
        with _ZOHO_JOB_STATUS_LOCK:
            if _ZOHO_JOB_STATUS.get("job_id") == job_id:
                _ZOHO_JOB_STATUS.update({
                    "state": "failed", "error": error,
                    "finished_at": datetime.now(timezone.utc).isoformat(),
                })
    except Exception as exc:
        _logger.exception("Zoho Books item sync failed")
        with _ZOHO_JOB_STATUS_LOCK:
            if _ZOHO_JOB_STATUS.get("job_id") == job_id:
                _ZOHO_JOB_STATUS.update({
                    "state": "failed", "error": f"Sync failed: {exc}",
                    "finished_at": datetime.now(timezone.utc).isoformat(),
                })


def _background_zoho_sync() -> None:
    global _ZOHO_SYNC_RUNNING
    try:
        sync_zoho_items()
    except Exception:
        _logger.debug("Background Zoho item sync skipped or failed", exc_info=True)
    finally:
        with _ZOHO_SYNC_LOCK:
            _ZOHO_SYNC_RUNNING = False


def maybe_sync_zoho_items() -> None:
    """Trigger a non-blocking background Zoho catalogue refresh at most once every 5 minutes."""
    global _ZOHO_LAST_CHECK_AT, _ZOHO_SYNC_RUNNING
    if not settings.zoho_enabled or not settings.ZOHO_ORGANIZATION_ID:
        return
    now_mono = time.monotonic()
    if _ZOHO_LAST_CHECK_AT and (now_mono - _ZOHO_LAST_CHECK_AT) < 300:
        return
    with _ZOHO_SYNC_LOCK:
        if _ZOHO_SYNC_RUNNING:
            return
        if _ZOHO_LAST_CHECK_AT and (now_mono - _ZOHO_LAST_CHECK_AT) < 300:
            return
        _ZOHO_LAST_CHECK_AT = now_mono
    conn = get_connection()
    try:
        last_sync = _setting(conn, "zoho_items_last_sync")
        has_token = bool(_setting(conn, "zoho_access_token") or _setting(conn, "zoho_refresh_token"))
    finally:
        conn.close()
    if not has_token:
        return
    if last_sync:
        try:
            if datetime.now(timezone.utc) - datetime.fromisoformat(last_sync) < timedelta(minutes=5):
                return
        except ValueError:
            pass
    with _ZOHO_SYNC_LOCK:
        if _ZOHO_SYNC_RUNNING:
            return
        _ZOHO_SYNC_RUNNING = True
    threading.Thread(target=_background_zoho_sync, daemon=True).start()
