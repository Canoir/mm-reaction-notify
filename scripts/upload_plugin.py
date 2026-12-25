#!/usr/bin/env python3
"""Upload, enable, and end-to-end verify com.vahedi.reaction-notify on Mattermost."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import sys
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, Request, build_opener
import uuid

PROJECT_ROOT = Path(__file__).resolve().parent.parent
MANIFEST_PATH = PROJECT_ROOT / "plugin.json"
MANIFEST = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
PLUGIN_ID = MANIFEST["id"]
PLUGIN_VERSION = MANIFEST["version"]
LOCAL_JS = PROJECT_ROOT / "webapp" / "dist" / "main.js"
DEFAULT_BUNDLE = PROJECT_ROOT / "dist" / f"{PLUGIN_ID}-{PLUGIN_VERSION}.tar.gz"

_SKILL_SCRIPTS = Path.home() / ".agents" / "skills" / "mattermost-api" / "scripts"
if _SKILL_SCRIPTS.is_dir():
    sys.path.insert(0, str(_SKILL_SCRIPTS))

try:
    from mattermost_api import NoRedirects, client_from_environment  # noqa: E402
except ImportError:
    class NoRedirects(HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            return None

    def client_from_environment() -> tuple[str, str, dict]:
        base = os.environ.get("MATTERMOST_URL", "").strip().rstrip("/")
        pat = (os.environ.get("MATTERMOST_PAT") or os.environ.get("MATTERMOST_TOKEN") or "").strip()
        if not base or not pat:
            raise RuntimeError("Set MATTERMOST_URL and MATTERMOST_TOKEN (or MATTERMOST_PAT) environment variables.")
        req = Request(f"{base}/api/v4/users/me", headers={"Authorization": f"Bearer {pat}", "Accept": "application/json"})
        with build_opener(NoRedirects()).open(req, timeout=15) as resp:
            me = json.loads(resp.read().decode("utf-8"))
        return base, pat, me


def encode_multipart(field_name: str, filename: str, content: bytes, *, force: bool = True) -> tuple[bytes, str]:
    boundary = f"----mm-reaction-notify-{uuid.uuid4().hex}"
    parts = [
        (
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="{field_name}"; filename="{filename}"\r\n'
            f"Content-Type: application/gzip\r\n\r\n"
        ).encode("utf-8")
        + content
        + b"\r\n"
    ]
    if force:
        parts.append(
            (
                f"--{boundary}\r\n"
                f'Content-Disposition: form-data; name="force"\r\n\r\n'
                f"true\r\n"
            ).encode("utf-8")
        )
    parts.append(f"--{boundary}--\r\n".encode("utf-8"))
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def api_get_status_and_body(base: str, path: str, *, pat: str | None = None, timeout: int = 30) -> tuple[int, bytes]:
    headers = {"Accept": "*/*"}
    if pat:
        headers["Authorization"] = f"Bearer {pat}"
    req = Request(f"{base}{path}", headers=headers)
    try:
        with build_opener(NoRedirects()).open(req, timeout=timeout) as resp:
            return resp.status, resp.read()
    except HTTPError as exc:
        return exc.code, exc.read()


def upload_and_verify(bundle_path: Path, *, dry_run: bool = False) -> dict:
    if not bundle_path.is_file():
        raise FileNotFoundError(f"Plugin bundle not found: {bundle_path}")
    if not LOCAL_JS.is_file():
        raise FileNotFoundError(f"Local webapp bundle not found: {LOCAL_JS}")

    base, pat, me = client_from_environment()
    if "system_admin" not in str(me.get("roles") or "").split():
        raise RuntimeError("system_admin role is required to upload Mattermost plugins")

    local_sha256 = hashlib.sha256(LOCAL_JS.read_bytes()).hexdigest()
    size = bundle_path.stat().st_size
    if dry_run:
        return {
            "status": "dry_run_ok",
            "server": base,
            "user": me["username"],
            "plugin_id": PLUGIN_ID,
            "version": PLUGIN_VERSION,
            "bundle": str(bundle_path),
            "bundle_bytes": size,
            "local_js_sha256": local_sha256,
        }

    payload, content_type = encode_multipart("plugin", bundle_path.name, bundle_path.read_bytes(), force=True)
    req = Request(
        f"{base}/api/v4/plugins?force=true",
        data=payload,
        method="POST",
        headers={
            "Accept": "application/json",
            "Authorization": f"Bearer {pat}",
            "Content-Type": content_type,
        },
    )
    try:
        with build_opener(NoRedirects()).open(req, timeout=90) as resp:
            uploaded = json.loads(resp.read().decode("utf-8"))
    except HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:400]
        raise RuntimeError(f"Plugin upload failed: HTTP {exc.code}: {detail}") from None

    enable_req = Request(
        f"{base}/api/v4/plugins/{PLUGIN_ID}/enable",
        data=b"",
        method="POST",
        headers={
            "Accept": "application/json",
            "Authorization": f"Bearer {pat}",
        },
    )
    try:
        with build_opener(NoRedirects()).open(enable_req, timeout=30):
            pass
    except HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:400]
        raise RuntimeError(f"Plugin enable failed: HTTP {exc.code}: {detail}") from None

    _, statuses_raw = api_get_status_and_body(base, "/api/v4/plugins/statuses", pat=pat)
    statuses = json.loads(statuses_raw.decode("utf-8"))
    status_row = next((s for s in statuses if s.get("plugin_id") == PLUGIN_ID), None)

    _, webapp_raw = api_get_status_and_body(base, "/api/v4/plugins/webapp", pat=pat)
    webapp_plugins = json.loads(webapp_raw.decode("utf-8"))
    webapp_row = next((p for p in webapp_plugins if p.get("id") == PLUGIN_ID), None)

    remote_sha256 = None
    remote_bundle_url = None
    if webapp_row:
        bp = str(webapp_row.get("webapp", {}).get("bundle_path") or "")
        if bp.startswith("/static/") and not bp.startswith("/static/plugins/"):
            bp = bp.replace("/static/", "/static/plugins/", 1)
        if bp:
            remote_bundle_url = f"{base}{bp}"
            _, remote_bytes = api_get_status_and_body(base, bp, pat=pat)
            remote_sha256 = hashlib.sha256(remote_bytes).hexdigest()

    # Verify bot account exists directly (works even on servers with >100 bots)
    bot_status, bot_raw = api_get_status_and_body(base, "/api/v4/users/username/reaction-notify", pat=pat)
    bot_row = None
    if bot_status == 200:
        cand = json.loads(bot_raw.decode("utf-8"))
        if cand.get("is_bot"):
            bot_row = {"user_id": cand.get("id"), "username": cand.get("username")}
    if bot_row is None:
        _, bots_raw = api_get_status_and_body(base, "/api/v4/bots?page=0&per_page=200", pat=pat)
        bots = json.loads(bots_raw.decode("utf-8"))
        bot_row = next((b for b in bots if b.get("username") == "reaction-notify"), None)

    # Verify HTTP API guards and static icon
    unauth_status, _ = api_get_status_and_body(base, f"/plugins/{PLUGIN_ID}/api/v1/inbox", pat=None)
    inbox_status, inbox_raw = api_get_status_and_body(base, f"/plugins/{PLUGIN_ID}/api/v1/inbox", pat=pat)
    icon_status, _ = api_get_status_and_body(base, f"/plugins/{PLUGIN_ID}/public/app-bar-icon.svg", pat=pat)

    sha_match = remote_sha256 == local_sha256
    state_ok = bool(status_row and status_row.get("state") == 2 and not status_row.get("error"))
    all_ok = state_ok and sha_match and bool(bot_row) and unauth_status == 401 and inbox_status == 200 and icon_status == 200

    return {
        "status": "enabled_verified" if all_ok else "verification_mismatch",
        "server": base,
        "plugin_id": PLUGIN_ID,
        "uploaded": uploaded,
        "plugin_status": status_row,
        "webapp_version": webapp_row.get("version") if webapp_row else None,
        "remote_bundle_url": remote_bundle_url,
        "local_js_sha256": local_sha256,
        "remote_js_sha256": remote_sha256,
        "sha256_match": sha_match,
        "bot_verified": bool(bot_row),
        "bot_user_id": bot_row.get("user_id") if bot_row else None,
        "unauth_status": unauth_status,
        "inbox_status": inbox_status,
        "inbox_unread_count": json.loads(inbox_raw.decode("utf-8")).get("unread_count") if inbox_status == 200 else None,
        "icon_status": icon_status,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", type=Path, default=DEFAULT_BUNDLE)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    result = upload_and_verify(args.bundle, dry_run=args.dry_run)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["status"] in ("dry_run_ok", "enabled_verified") else 1


if __name__ == "__main__":
    raise SystemExit(main())
