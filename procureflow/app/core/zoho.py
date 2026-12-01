"""Zoho Inventory item synchronisation."""

from datetime import datetime, timezone, timedelta
from typing import Any

import requests
from fastapi import HTTPException

from ..config import settings
from .db import get_connection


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
    if not response.ok or not response.json().get("access_token"):
        raise HTTPException(status_code=502, detail="Zoho token refresh failed. Reconnect Zoho.")
    access_token = response.json()["access_token"]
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
        "zoho", "{}", now, now,
    )


def sync_zoho_items() -> dict[str, Any]:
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
            response = requests.get(
                f"{settings.ZOHO_API_BASE_URL}/items",
                headers={"Authorization": f"Zoho-oauthtoken {access_token}"},
                params={"organization_id": settings.ZOHO_ORGANIZATION_ID, "page": page, "per_page": 200},
                timeout=30,
            )
            if response.status_code == 401 and _setting(conn, "zoho_refresh_token"):
                _save_setting(conn, "zoho_access_token", "")
                access_token = _access_token(conn)
                continue
            if not response.ok:
                raise HTTPException(status_code=502, detail=f"Zoho item request failed ({response.status_code}).")
            items = response.json().get("items", [])
            if not items:
                break
            for item in items:
                values = _zoho_item(item, now)
                if values[11]:
                    active_count += 1
                else:
                    inactive_count += 1
                existing = conn.execute("SELECT id FROM items WHERE zoho_item_id = ?", (values[1],)).fetchone()
                try:
                    conn.execute(
                        """INSERT INTO items (id, zoho_item_id, sku, name, description, part_number, hsn_code,
                           unit, default_rate, default_tax_percent, currency, active, source, custom_values,
                           created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                           ON CONFLICT(zoho_item_id) DO UPDATE SET sku=excluded.sku, name=excluded.name,
                           description=excluded.description, part_number=excluded.part_number,
                           hsn_code=excluded.hsn_code, unit=excluded.unit, default_rate=excluded.default_rate,
                           default_tax_percent=excluded.default_tax_percent, currency=excluded.currency,
                           active=excluded.active, source=excluded.source, updated_at=excluded.updated_at""",
                        values,
                    )
                except Exception:
                    fallback = list(values)
                    fallback[2] = f"zoho-{values[1]}"
                    conn.execute(
                        """INSERT INTO items (id, zoho_item_id, sku, name, description, part_number, hsn_code,
                           unit, default_rate, default_tax_percent, currency, active, source, custom_values,
                           created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                           ON CONFLICT(zoho_item_id) DO UPDATE SET sku=excluded.sku, name=excluded.name,
                           description=excluded.description, part_number=excluded.part_number,
                           hsn_code=excluded.hsn_code, unit=excluded.unit, default_rate=excluded.default_rate,
                           default_tax_percent=excluded.default_tax_percent, active=excluded.active,
                           source=excluded.source, updated_at=excluded.updated_at""",
                        tuple(fallback),
                    )
                if existing:
                    updated += 1
                else:
                    created += 1
            if len(items) < 200:
                break
            page += 1
        _save_setting(conn, "zoho_items_last_sync", now)
        conn.commit()
        return {
            "status": "success", "created": created, "updated": updated, "pages": page,
            "active": active_count, "inactive": inactive_count,
        }
    finally:
        conn.close()


def maybe_sync_zoho_items() -> None:
    """Refresh the local catalogue at most once every five minutes."""
    if not settings.zoho_enabled or not settings.ZOHO_ORGANIZATION_ID:
        return
    conn = get_connection()
    try:
        last_sync = _setting(conn, "zoho_items_last_sync")
    finally:
        conn.close()
    if last_sync:
        try:
            if datetime.now(timezone.utc) - datetime.fromisoformat(last_sync) < timedelta(minutes=5):
                return
        except ValueError:
            pass
    sync_zoho_items()
