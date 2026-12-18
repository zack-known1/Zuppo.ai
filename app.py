"""Zuppo AI Video Studio Backend.

Features:
1. Real Google OAuth 2.0 authentication (no fake/local email bypass).
   Requests Google profile + Gemini Generative Language OAuth scope so signed-in
   users can authenticate Gemini via Google OAuth token without entering an API key
   (or via server env keys).
2. Unified model catalog (Gemini, Claude, Arena.ai, Grok, DeepSeek, OpenAI).
3. Prompt -> edits ONLY according to the Tampermonkey v38 video engine ->
   runs inside the isolated Right Preview iframe so the user previews & downloads
   1080p/4K MP4 videos without seeing raw JS code.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import importlib.util
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
import urllib.parse
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Optional

import httpx
from fastapi import Depends, FastAPI, File, HTTPException, Request, Response, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from engine_builder import (
    BASE_STORY_SPEC,
    _extract_js_decl_span,
    assemble_stage2_module,
    build_local_stage2_module_for_clips,
    build_natural_continuation_prompt,
    build_natural_followup_edit_prompt,
    build_natural_plan_script_prompt,
    build_natural_repair_prompt,
    build_sanitized_story_meta,
    build_surgical_scene_repair_prompt,
    compile_runner_js,
    detect_story_instruction_conflict,
    generate_local_story_spec,
    inject_handle_and_clean_story_in_module,
    inspect_and_verify_story_module,
    isolate_broken_scene_in_module,
    merge_scene_renderers_into_story_module,
    normalize_and_validate_spec,
    parse_imported_tampermonkey_userjs,
    parse_plan_and_script_output,
    strip_js_comments,
    strip_markdown_text,
    validate_story_spec,
    verify_stage2_module_in_node,
)

def _resolve_data_dir() -> Path:
    env_dir = (os.environ.get("STUDIO_DATA_DIR") or "").strip()
    if env_dir:
        p = Path(env_dir)
        try:
            p.mkdir(parents=True, exist_ok=True)
            return p
        except Exception:
            pass
    render_disk = Path("/var/data")
    if render_disk.exists() and render_disk.is_dir() and os.access(str(render_disk), os.W_OK):
        return render_disk
    return BASE_DIR


BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = _resolve_data_dir()
STATIC_DIR = BASE_DIR / "static"
PROJECTS_DIR = DATA_DIR / "projects"
SECRET_FILE = DATA_DIR / ".studio_secret"
CONFIG_FILE = DATA_DIR / ".studio_config.json"
TOKENS_FILE = DATA_DIR / ".studio_tokens.json"
ACCESS_FILE = DATA_DIR / ".studio_access.json"

STATIC_DIR.mkdir(parents=True, exist_ok=True)
PROJECTS_DIR.mkdir(parents=True, exist_ok=True)


def _load_dotenv_file() -> None:
    env_path = BASE_DIR / ".env"
    if not env_path.exists():
        return
    try:
        for raw_line in env_path.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            key = k.strip()
            val = v.strip().strip('"').strip("'")
            if key and val and key not in os.environ:
                os.environ[key] = val
    except Exception:
        pass


_load_dotenv_file()

SESSION_COOKIE = "zuppo_studio_session"
OAUTH_TOKEN_COOKIE = "zuppo_oauth_tok"
OAUTH_STATE_COOKIE = "zuppo_oauth_state"
ACCESS_GATE_COOKIE = "zuppo_access_gate"
PASS_VAULT_COOKIE = "zuppo_pass_vault"
ADMIN_COOKIE = "zuppo_admin_session"

GOOGLE_BASE_SCOPES = "openid email profile"
GOOGLE_GEMINI_SCOPE = "https://www.googleapis.com/auth/generative-language.retriever"


def get_google_scopes(include_gemini: bool = False) -> str:
    flag = os.environ.get("GOOGLE_ENABLE_GEMINI_OAUTH", "0").strip().lower()
    if include_gemini and flag in {"1", "true", "yes"}:
        return f"{GOOGLE_BASE_SCOPES} {GOOGLE_GEMINI_SCOPE}"
    return GOOGLE_BASE_SCOPES

app = FastAPI(title="Zuppo AI Video Studio", version="2.1.0")


@app.exception_handler(Exception)
async def global_exception_handler(_request: Request, exc: Exception):
    return JSONResponse(status_code=500, content={"detail": f"{type(exc).__name__}: {exc}"})


app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.middleware("http")
async def add_static_no_cache(request: Request, call_next):
    resp = await call_next(request)
    if request.url.path.startswith("/static/"):
        resp.headers["Cache-Control"] = "no-cache, must-revalidate"
    return resp


# ---------------------------------------------------------------------------
# Secrets, Config, Token Store & Signed Cookie Sessions
# ---------------------------------------------------------------------------
def get_secret_key() -> bytes:
    env_sec = (os.environ.get("SESSION_SECRET") or "").strip()
    if env_sec:
        return hashlib.sha256(env_sec.encode("utf-8")).digest()
    if SECRET_FILE.exists():
        raw = SECRET_FILE.read_text(encoding="utf-8").strip()
        if raw:
            return raw.encode("utf-8")
    gsec = (os.environ.get("GOOGLE_CLIENT_SECRET") or "").strip()
    if gsec:
        return hashlib.sha256(f"zuppo-studio:{gsec}".encode("utf-8")).digest()
    gen = secrets.token_hex(32)
    SECRET_FILE.write_text(gen, encoding="utf-8")
    return gen.encode("utf-8")


def _xor_bytes(data: bytes, key_material: bytes) -> bytes:
    stream = bytearray()
    counter = 0
    while len(stream) < len(data):
        stream.extend(hashlib.sha256(key_material + counter.to_bytes(4, "big")).digest())
        counter += 1
    return bytes(b ^ s for b, s in zip(data, stream))


def seal_oauth_cookie(tok_data: dict[str, Any]) -> str:
    raw = json.dumps(tok_data, separators=(",", ":")).encode("utf-8")
    masked = base64.urlsafe_b64encode(_xor_bytes(raw, get_secret_key())).decode("ascii")
    return sign_token({"d": masked, "exp": int(time.time()) + 90 * 24 * 3600})


def unseal_oauth_cookie(cookie_val: str) -> Optional[dict[str, Any]]:
    outer = verify_token(cookie_val)
    if not outer or not outer.get("d"):
        return None
    try:
        raw = _xor_bytes(base64.urlsafe_b64decode(outer["d"].encode("ascii")), get_secret_key())
        data = json.loads(raw.decode("utf-8"))
        return data if isinstance(data, dict) else None
    except Exception:
        return None


_STORE_LOCK = threading.RLock()
_REMOTE_HYDRATED = False


def _remote_cloud_provider() -> str:
    if os.environ.get("UPSTASH_REDIS_REST_URL") and os.environ.get("UPSTASH_REDIS_REST_TOKEN"):
        return "upstash"
    if os.environ.get("GITHUB_GIST_ID") and os.environ.get("GITHUB_TOKEN"):
        return "gist"
    return ""


def _remote_sync_get(key_name: str) -> Optional[dict[str, Any]]:
    prov = _remote_cloud_provider()
    if not prov:
        return None
    try:
        if prov == "upstash":
            url = os.environ["UPSTASH_REDIS_REST_URL"].rstrip("/")
            tok = os.environ["UPSTASH_REDIS_REST_TOKEN"].strip()
            r = httpx.get(f"{url}/get/{urllib.parse.quote(key_name)}", headers={"Authorization": f"Bearer {tok}"}, timeout=8.0)
            if r.status_code == 200:
                res = r.json().get("result")
                if isinstance(res, str) and res.strip():
                    parsed = json.loads(res)
                    return parsed if isinstance(parsed, dict) else None
        elif prov == "gist":
            gid = os.environ["GITHUB_GIST_ID"].strip()
            tok = os.environ["GITHUB_TOKEN"].strip()
            r = httpx.get(
                f"https://api.github.com/gists/{gid}",
                headers={"Authorization": f"Bearer {tok}", "Accept": "application/vnd.github+json"},
                timeout=8.0,
            )
            if r.status_code == 200:
                files = r.json().get("files") or {}
                fobj = files.get(key_name) or {}
                raw = fobj.get("content") or ""
                if raw.strip():
                    parsed = json.loads(raw)
                    return parsed if isinstance(parsed, dict) else None
    except Exception:
        return None
    return None


def _remote_sync_set(key_name: str, data: dict[str, Any]) -> None:
    prov = _remote_cloud_provider()
    if not prov:
        return
    raw = json.dumps(data, ensure_ascii=False)

    def _worker():
        try:
            if prov == "upstash":
                url = os.environ["UPSTASH_REDIS_REST_URL"].rstrip("/")
                tok = os.environ["UPSTASH_REDIS_REST_TOKEN"].strip()
                httpx.post(
                    f"{url}/set/{urllib.parse.quote(key_name)}",
                    headers={"Authorization": f"Bearer {tok}"},
                    content=raw.encode("utf-8"),
                    timeout=8.0,
                )
            elif prov == "gist":
                gid = os.environ["GITHUB_GIST_ID"].strip()
                tok = os.environ["GITHUB_TOKEN"].strip()
                httpx.patch(
                    f"https://api.github.com/gists/{gid}",
                    headers={"Authorization": f"Bearer {tok}", "Accept": "application/vnd.github+json"},
                    json={"files": {key_name: {"content": raw}}},
                    timeout=8.0,
                )
        except Exception:
            pass

    threading.Thread(target=_worker, daemon=True).start()


def _ensure_remote_hydrated() -> None:
    global _REMOTE_HYDRATED
    if _REMOTE_HYDRATED:
        return
    _REMOTE_HYDRATED = True
    if not _remote_cloud_provider():
        return
    if not CONFIG_FILE.exists():
        remote_cfg = _remote_sync_get("zuppo_studio_config.json")
        if isinstance(remote_cfg, dict):
            _atomic_write_json(CONFIG_FILE, remote_cfg, keep_backup=True)
    if not ACCESS_FILE.exists():
        remote_acc = _remote_sync_get("zuppo_studio_access.json")
        if isinstance(remote_acc, dict):
            _atomic_write_json(ACCESS_FILE, remote_acc, keep_backup=True)
    if not TOKENS_FILE.exists():
        remote_tok = _remote_sync_get("zuppo_studio_tokens.json")
        if isinstance(remote_tok, dict):
            _atomic_write_json(TOKENS_FILE, remote_tok, keep_backup=True)


def _atomic_write_json(path: Path, data: Any, keep_backup: bool = False) -> None:
    text = json.dumps(data, ensure_ascii=False, indent=2)
    tmp = path.with_name(f"{path.name}.tmp.{os.getpid()}.{threading.get_ident()}")
    with _STORE_LOCK:
        tmp.write_text(text, encoding="utf-8")
        os.replace(str(tmp), str(path))
        if keep_backup:
            bak = path.with_name(f"{path.name}.bak")
            bak_tmp = path.with_name(f"{path.name}.bak.tmp.{os.getpid()}")
            bak_tmp.write_text(text, encoding="utf-8")
            os.replace(str(bak_tmp), str(bak))


def load_config() -> dict[str, Any]:
    with _STORE_LOCK:
        _ensure_remote_hydrated()
        for cand in (CONFIG_FILE, CONFIG_FILE.with_name(f"{CONFIG_FILE.name}.bak")):
            if not cand.exists():
                continue
            try:
                data = json.loads(cand.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    data.setdefault("oauth", {})
                    data.setdefault("models", {})
                    data.setdefault("user_models", {})
                    data.setdefault("server_key_pools", {})
                    return data
            except Exception:
                continue
        return {"oauth": {}, "models": {}, "user_models": {}, "server_key_pools": {}}


def save_config(cfg: dict[str, Any]) -> None:
    _atomic_write_json(CONFIG_FILE, cfg, keep_backup=True)
    _remote_sync_set("zuppo_studio_config.json", cfg)


def load_tokens_store() -> dict[str, Any]:
    with _STORE_LOCK:
        _ensure_remote_hydrated()
        for cand in (TOKENS_FILE, TOKENS_FILE.with_name(f"{TOKENS_FILE.name}.bak")):
            if not cand.exists():
                continue
            try:
                data = json.loads(cand.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    return data
            except Exception:
                continue
        return {}


def save_tokens_store(store: dict[str, Any]) -> None:
    _atomic_write_json(TOKENS_FILE, store, keep_backup=True)
    _remote_sync_set("zuppo_studio_tokens.json", store)


def load_access_store() -> dict[str, Any]:
    default = {"passes": {}, "email_to_code": {}, "verified_sessions": {}, "deleted_codes": []}
    with _STORE_LOCK:
        _ensure_remote_hydrated()
        for cand in (ACCESS_FILE, ACCESS_FILE.with_name(f"{ACCESS_FILE.name}.bak")):
            if not cand.exists():
                continue
            try:
                data = json.loads(cand.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    data.setdefault("passes", {})
                    data.setdefault("email_to_code", {})
                    data.setdefault("verified_sessions", {})
                    data.setdefault("deleted_codes", [])
                    return data
            except Exception:
                continue
        return default


def save_access_store(store: dict[str, Any]) -> None:
    _atomic_write_json(ACCESS_FILE, store, keep_backup=True)
    _remote_sync_set("zuppo_studio_access.json", store)


def get_admin_credentials() -> tuple[str, str]:
    aid = (os.environ.get("ADMIN_ID") or "zuppo-admin").strip()
    apw = (os.environ.get("ADMIN_PASSWORD") or "Zuppo@Admin2026").strip()
    return aid, apw


def is_admin_authenticated(request: Request) -> bool:
    tok = verify_token(request.cookies.get(ADMIN_COOKIE) or "")
    if not tok or tok.get("role") != "admin":
        return False
    expected_id, _ = get_admin_credentials()
    got_id = str(tok.get("admin_id") or "")
    return bool(expected_id and got_id and hmac.compare_digest(got_id, expected_id))


def sign_token(payload: dict[str, Any]) -> str:
    body = base64.urlsafe_b64encode(json.dumps(payload, separators=(",", ":")).encode("utf-8")).decode("ascii")
    sig = hmac.new(get_secret_key(), body.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{body}.{sig}"


def verify_token(token: str) -> Optional[dict[str, Any]]:
    if not token or "." not in token:
        return None
    body, sig = token.rsplit(".", 1)
    expected = hmac.new(get_secret_key(), body.encode("ascii"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(sig, expected):
        return None
    try:
        data = json.loads(base64.urlsafe_b64decode(body.encode("ascii")).decode("utf-8"))
        if data.get("exp") and time.time() > float(data["exp"]):
            return None
        return data
    except Exception:
        return None


def is_https_request(request: Optional[Request]) -> bool:
    if not request:
        return False
    proto = (request.headers.get("x-forwarded-proto") or request.url.scheme or "").split(",")[0].strip().lower()
    return proto == "https"


def sanitize_public_user(user: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
    if not user:
        return None
    email = str(user.get("email") or "")
    return {
        "name": str(user.get("name") or ""),
        "email": email,
        "picture": str(user.get("picture") or ""),
        "auth_mode": str(user.get("auth_mode") or "google_oauth"),
    }


def _is_pass_expired(rec: Optional[dict[str, Any]]) -> bool:
    if not isinstance(rec, dict):
        return False
    exp = str(rec.get("expires_at") or "").strip()
    if not exp:
        return False
    try:
        return datetime.now() > datetime.fromisoformat(exp)
    except Exception:
        return False


def _resolve_pass_plan_and_limit(rec: Optional[dict[str, Any]]) -> tuple[str, int, list[str]]:
    if not isinstance(rec, dict):
        return "free", 5, ["classic_2d"]
    raw_plan = str(rec.get("plan") or "").strip().lower()
    raw_lim = int(rec.get("daily_limit") or 0)
    if raw_plan == "premium" or (not raw_plan and raw_lim >= 10):
        plan = "premium"
    else:
        plan = "free"
    default_lim = 10 if plan == "premium" else 5
    daily_limit = max(1, raw_lim or default_lim)
    style_access = ["classic_2d", "premium"] if plan == "premium" else ["classic_2d"]
    return plan, daily_limit, style_access


def _get_pass_quota_info(rec: Optional[dict[str, Any]]) -> dict[str, Any]:
    plan, daily_limit, style_access = _resolve_pass_plan_and_limit(rec)
    if not isinstance(rec, dict):
        return {
            "plan": plan,
            "style_access": style_access,
            "daily_used": 0,
            "daily_limit": daily_limit,
            "remaining_today": daily_limit,
            "total_used": 0,
            "expires_at": None,
            "days_left": 30,
            "expired": False,
        }
    today = datetime.now().strftime("%Y-%m-%d")
    daily_used = int(rec.get("daily_used") or 0) if rec.get("usage_date") == today else 0
    remaining_today = max(0, daily_limit - daily_used)
    exp_str = str(rec.get("expires_at") or "").strip() or None
    days_left = int(rec.get("validity_days") or 30)
    expired = False
    if exp_str:
        try:
            delta_sec = (datetime.fromisoformat(exp_str) - datetime.now()).total_seconds()
            expired = delta_sec <= 0
            days_left = max(0, int((delta_sec + 86399) // 86400)) if not expired else 0
        except Exception:
            pass
    return {
        "plan": plan,
        "style_access": style_access,
        "daily_used": daily_used,
        "daily_limit": daily_limit,
        "remaining_today": remaining_today,
        "total_used": int(rec.get("total_used") or 0),
        "expires_at": exp_str,
        "days_left": days_left,
        "expired": expired,
    }


def _try_heal_pass_from_cookies(
    request: Request,
    store: dict[str, Any],
    email: str,
    sid: str,
) -> Optional[str]:
    """Self-heal verified pass if server ephemeral disk restarted, using HMAC-signed cookies."""
    deleted = set(store.get("deleted_codes") or [])
    for cookie_name, check_sid in ((ACCESS_GATE_COOKIE, True), (PASS_VAULT_COOKIE, False)):
        tok = verify_token(request.cookies.get(cookie_name) or "")
        if not tok:
            continue
        if str(tok.get("email") or "").strip().lower() != email:
            continue
        if check_sid and sid and tok.get("sid") != sid:
            continue
        code_norm = str(tok.get("code") or "").strip().upper()
        snap = tok.get("pass_snap")
        if not code_norm or code_norm in deleted or not isinstance(snap, dict):
            continue
        if code_norm not in store["passes"]:
            rec = {
                "code": code_norm,
                "name": str(snap.get("name") or email),
                "name_norm": str(snap.get("name_norm") or _normalize_person_name(snap.get("name") or email)),
                "bound_email": email,
                "status": "locked",
                "revoked": False,
                "plan": str(snap.get("plan") or ("premium" if int(snap.get("daily_limit") or 5) >= 10 else "free")),
                "daily_limit": max(1, int(snap.get("daily_limit") or 5)),
                "validity_days": max(1, int(snap.get("validity_days") or 30)),
                "daily_used": 0,
                "usage_date": "",
                "total_used": int(snap.get("total_used") or 0),
                "created_at": str(snap.get("created_at") or datetime.now().isoformat(timespec="seconds")),
                "created_by": str(snap.get("created_by") or "auto-recovered"),
                "activated_at": snap.get("activated_at"),
                "expires_at": snap.get("expires_at"),
                "last_login_at": datetime.now().isoformat(timespec="seconds"),
            }
            if _is_pass_expired(rec):
                return None
            store["passes"][code_norm] = rec
            store["email_to_code"][email] = code_norm
            if sid:
                store["verified_sessions"][sid] = {"email": email, "code": code_norm, "verified_at": int(time.time())}
            save_access_store(store)
        return code_norm
    return None


def _resolve_user_pass_record(
    request: Request,
    user: Optional[dict[str, Any]],
) -> Optional[dict[str, Any]]:
    if not user:
        return None
    email = str(user.get("email") or "").strip().lower()
    sid = str(user.get("sid") or "")
    if not email or not sid:
        return None

    store = load_access_store()
    passes = store.get("passes", {})
    sess = store.get("verified_sessions", {}).get(sid)
    code_norm = ""
    if isinstance(sess, dict) and str(sess.get("email") or "").strip().lower() == email:
        code_norm = str(sess.get("code") or "").strip().upper()
    else:
        gate_tok = verify_token(request.cookies.get(ACCESS_GATE_COOKIE) or "")
        if (
            gate_tok
            and gate_tok.get("sid") == sid
            and str(gate_tok.get("email") or "").strip().lower() == email
        ):
            code_norm = str(gate_tok.get("code") or "").strip().upper()

    if not code_norm or code_norm not in passes:
        healed = _try_heal_pass_from_cookies(request, store, email, sid)
        if healed:
            code_norm = healed
            passes = store.get("passes", {})

    if not code_norm:
        return None
    rec = passes.get(code_norm)
    if not isinstance(rec, dict) or rec.get("revoked"):
        return None
    if str(rec.get("bound_email") or "").strip().lower() != email:
        return None
    return rec


def is_user_access_verified(request: Request, user: Optional[dict[str, Any]]) -> bool:
    rec = _resolve_user_pass_record(request, user)
    if not rec:
        return False
    return not _is_pass_expired(rec)


def _require_active_pass_unblocked(user: dict[str, Any], style_tier: str = "classic_2d") -> dict[str, Any]:
    """Verify user's pass is active and allows style_tier — NEVER deducts download quota on generate/edit."""
    email = str(user.get("email") or "").strip().lower()
    store = load_access_store()
    code_norm = str(store.get("email_to_code", {}).get(email) or "").strip().upper()
    rec = store.get("passes", {}).get(code_norm) if code_norm else None
    if not isinstance(rec, dict):
        raise HTTPException(status_code=403, detail="Access locked: please verify your Name and Unique ID.")
    if rec.get("revoked"):
        raise HTTPException(status_code=403, detail="Your access has been blocked by the administrator.")
    if _is_pass_expired(rec):
        raise HTTPException(status_code=403, detail="Your 1-month access has expired. Contact the administrator to renew your ID.")
    q = _get_pass_quota_info(rec)
    req_tier = str(style_tier or "classic_2d").strip().lower()
    if req_tier == "premium" and "premium" not in (q.get("style_access") or []):
        raise HTTPException(
            status_code=403,
            detail="Premium Characters requires a Premium plan (10 downloads/day). Switch to 2D Classic (Free) or upgrade your plan.",
        )
    return q


def consume_user_download_quota(
    user: dict[str, Any],
    *,
    run_id: str,
    quality: str = "1080p",
    export_sig: str = "",
) -> tuple[bool, dict[str, Any]]:
    """Consume 1 download credit idempotently per finalized export version; never deducts on generate/edit."""
    email = str(user.get("email") or "").strip().lower()
    store = load_access_store()
    code_norm = str(store.get("email_to_code", {}).get(email) or "").strip().upper()
    rec = store.get("passes", {}).get(code_norm) if code_norm else None
    if not isinstance(rec, dict):
        raise HTTPException(status_code=403, detail="Access locked: please verify your Name and Unique ID.")
    if rec.get("revoked"):
        raise HTTPException(status_code=403, detail="Your access has been blocked by the administrator.")
    if _is_pass_expired(rec):
        raise HTTPException(status_code=403, detail="Your 1-month access has expired. Contact the administrator to renew your ID.")

    today = datetime.now().strftime("%Y-%m-%d")
    if rec.get("usage_date") != today:
        rec["usage_date"] = today
        rec["daily_used"] = 0
        rec["downloaded_exports"] = []
    exported_list = [str(x) for x in (rec.get("downloaded_exports") or []) if str(x)]
    export_key = f"{run_id}:{export_sig or quality}"
    if export_key in exported_list:
        rec["last_login_at"] = datetime.now().isoformat(timespec="seconds")
        save_access_store(store)
        return True, _get_pass_quota_info(rec)

    q = _get_pass_quota_info(rec)
    if q["daily_used"] >= q["daily_limit"]:
        raise HTTPException(
            status_code=429,
            detail=f"Daily download limit reached ({q['daily_limit']}/{q['daily_limit']} downloads used today). You can still edit existing projects or download again tomorrow.",
        )
    rec["daily_used"] = int(rec.get("daily_used") or 0) + 1
    rec["total_used"] = int(rec.get("total_used") or 0) + 1
    exported_list.append(export_key)
    rec["downloaded_exports"] = exported_list[-60:]
    rec["last_login_at"] = datetime.now().isoformat(timespec="seconds")
    save_access_store(store)
    return False, _get_pass_quota_info(rec)


def check_user_generation_quota(user: dict[str, Any]) -> dict[str, Any]:
    """Legacy wrapper: verify active pass without deducting generation/edit quota."""
    return _require_active_pass_unblocked(user)


def increment_user_generation_quota(user: dict[str, Any]) -> dict[str, Any]:
    """Legacy no-op for quota deduction: quota is now deducted ONLY on video download."""
    return _require_active_pass_unblocked(user)


def get_current_user(request: Request) -> Optional[dict[str, Any]]:
    token = request.cookies.get(SESSION_COOKIE)
    user = verify_token(token or "")
    if not user or not user.get("email") or not user.get("sid"):
        return None
    if request.cookies.get(OAUTH_TOKEN_COOKIE):
        cookie_tok = unseal_oauth_cookie(request.cookies.get(OAUTH_TOKEN_COOKIE) or "")
        user_email = str(user.get("email") or "").strip().lower()
        tok_email = str((cookie_tok or {}).get("email") or "").strip().lower()
        if cookie_tok and (not tok_email or tok_email == user_email):
            user["_cookie_tok"] = cookie_tok
    return user


def require_user(request: Request) -> dict[str, Any]:
    user = get_current_user(request)
    if not user:
        raise HTTPException(status_code=401, detail="Please sign in with your verified Google account first.")
    return user


def require_verified_access(request: Request) -> dict[str, Any]:
    user = require_user(request)
    if not is_user_access_verified(request, user):
        raise HTTPException(status_code=403, detail="Access locked: please verify your Name and Unique ID.")
    return user


def require_admin(request: Request) -> dict[str, Any]:
    if not is_admin_authenticated(request):
        raise HTTPException(status_code=401, detail="Admin authentication required.")
    aid, _ = get_admin_credentials()
    return {"admin_id": aid, "role": "admin"}


def set_session_cookie(resp: Response, user: dict[str, Any], secure: bool = False) -> None:
    max_age_sec = 90 * 24 * 3600
    payload = {
        "sid": user["sid"],
        "email": user["email"],
        "name": user["name"],
        "picture": user.get("picture", ""),
        "auth_mode": "google_oauth",
        "exp": int(time.time()) + max_age_sec,
    }
    resp.set_cookie(
        key=SESSION_COOKIE,
        value=sign_token(payload),
        httponly=True,
        samesite="lax",
        secure=secure,
        max_age=max_age_sec,
        path="/",
    )


def maybe_update_oauth_cookie(
    response: Optional[Response],
    user: Optional[dict[str, Any]],
    request: Optional[Request] = None,
) -> None:
    if not response or not user:
        return
    updated = user.get("_updated_oauth_tok")
    if isinstance(updated, dict) and updated.get("access_token"):
        response.set_cookie(
            key=OAUTH_TOKEN_COOKIE,
            value=seal_oauth_cookie(updated),
            httponly=True,
            samesite="lax",
            secure=is_https_request(request),
            max_age=90 * 24 * 3600,
            path="/",
        )


def get_public_base_url(request: Request) -> str:
    proto = (request.headers.get("x-forwarded-proto") or request.url.scheme or "http").split(",")[0].strip()
    host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc).split(",")[0].strip()
    return f"{proto}://{host}"


def get_google_oauth_creds() -> tuple[str, str, str]:
    cfg = load_config().get("oauth", {})
    cid = (os.environ.get("GOOGLE_CLIENT_ID") or cfg.get("client_id") or "").strip()
    csec = (os.environ.get("GOOGLE_CLIENT_SECRET") or cfg.get("client_secret") or "").strip()
    gcp_proj = (os.environ.get("GOOGLE_CLOUD_PROJECT") or cfg.get("project_id") or "").strip()
    return cid, csec, gcp_proj


def safe_run_dir(run_id: str) -> Path:
    clean = re.sub(r"[^a-zA-Z0-9_-]", "", run_id)
    if not clean or clean != run_id:
        raise HTTPException(status_code=400, detail="Invalid run ID.")
    pdir = (PROJECTS_DIR / clean).resolve()
    if pdir.parent != PROJECTS_DIR.resolve():
        raise HTTPException(status_code=400, detail="Invalid run path.")
    return pdir


def verify_dir_owner(rdir: Path, meta_filename: str, user: dict[str, Any]) -> dict[str, Any]:
    meta_file = rdir / meta_filename
    if not meta_file.exists():
        raise HTTPException(status_code=404, detail="Item not found.")
    try:
        meta = json.loads(meta_file.read_text(encoding="utf-8"))
    except Exception:
        raise HTTPException(status_code=404, detail="Metadata corrupted.")
    owner = str(meta.get("owner") or "").strip().lower()
    caller = str(user.get("email") or "").strip().lower()
    if not owner or not caller or owner != caller:
        raise HTTPException(status_code=403, detail="Access denied: this story/video belongs to a different account.")
    return meta


# ---------------------------------------------------------------------------
# Unified Model Catalog
# ---------------------------------------------------------------------------
GEMINI_MODEL_UPGRADES: dict[str, str] = {
    "gemini-1.5-flash": "gemini-3.5-flash-lite",
    "gemini-1.5-flash-8b": "gemini-3.5-flash-lite",
    "gemini-1.5-pro": "gemini-3.5-pro",
}


def normalize_gemini_model_name(model_name: str) -> str:
    clean = str(model_name or "").strip()
    if clean.startswith("models/"):
        clean = clean[len("models/") :]
    if not clean:
        return "gemini-3.5-flash"
    low = clean.lower()
    if low in GEMINI_MODEL_UPGRADES:
        return GEMINI_MODEL_UPGRADES[low]
    return clean


MODEL_CATALOG: dict[str, dict[str, Any]] = {
    "gemini": {
        "id": "gemini",
        "name": "Google Gemini",
        "badge": "Gemini",
        "env_var": "GEMINI_API_KEY",
        "default_base_url": "https://generativelanguage.googleapis.com/v1beta",
        "models": [
            "gemini-3.5-flash",
            "gemini-3.5-flash-lite",
            "gemini-3.5-pro",
            "gemini-3.8-flash",
            "gemini-2.5-flash",
            "gemini-2.5-pro",
        ],
        "key_placeholder": "AIzaSy... (optional — uses server pool if blank)",
        "supports_custom_base_url": False,
    },
    "groq": {
        "id": "groq",
        "name": "Groq (Free Fast Llama)",
        "badge": "Groq",
        "env_var": "GROQ_API_KEY",
        "default_base_url": "https://api.groq.com/openai/v1",
        "models": [
            "llama-3.3-70b-versatile",
            "meta-llama/llama-4-scout-17b-16e-instruct",
            "qwen/qwen3-32b",
            "llama-3.1-8b-instant",
        ],
        "key_placeholder": "gsk_... (free at console.groq.com)",
        "supports_custom_base_url": True,
    },
    "arena": {
        "id": "arena",
        "name": "OpenRouter / Arena",
        "badge": "OpenRouter",
        "env_var": "OPENROUTER_API_KEY",
        "default_base_url": "https://openrouter.ai/api/v1",
        "models": [
            "meta-llama/llama-3.3-70b-instruct:free",
            "deepseek/deepseek-r1:free",
            "qwen/qwen-2.5-72b-instruct:free",
            "google/gemini-3.5-flash",
            "anthropic/claude-sonnet-4",
            "openai/gpt-4o",
        ],
        "key_placeholder": "sk-or-v1-... (free & paid models)",
        "supports_custom_base_url": True,
    },
    "zuppo_local": {
        "id": "zuppo_local",
        "name": "Zuppo Smart Engine (Unlimited Zero-API)",
        "badge": "Zero-API",
        "env_var": "",
        "default_base_url": "",
        "models": ["zuppo-story-unlimited"],
        "key_placeholder": "No API key needed — 100% unlimited local compiler",
        "supports_custom_base_url": False,
    },
    "claude": {
        "id": "claude",
        "name": "Anthropic Claude",
        "badge": "Claude",
        "env_var": "ANTHROPIC_API_KEY",
        "default_base_url": "https://api.anthropic.com",
        "models": ["claude-sonnet-4-20250514", "claude-3-7-sonnet-20250219", "claude-3-5-haiku-20241022"],
        "key_placeholder": "sk-ant-...",
        "supports_custom_base_url": False,
    },
    "grok": {
        "id": "grok",
        "name": "xAI Grok",
        "badge": "Grok",
        "env_var": "XAI_API_KEY",
        "default_base_url": "https://api.x.ai/v1",
        "models": ["grok-3", "grok-3-mini", "grok-2-latest"],
        "key_placeholder": "xai-...",
        "supports_custom_base_url": True,
    },
    "deepseek": {
        "id": "deepseek",
        "name": "DeepSeek",
        "badge": "DeepSeek",
        "env_var": "DEEPSEEK_API_KEY",
        "default_base_url": "https://api.deepseek.com",
        "models": ["deepseek-chat", "deepseek-reasoner"],
        "key_placeholder": "sk-...",
        "supports_custom_base_url": True,
    },
    "openai": {
        "id": "openai",
        "name": "OpenAI",
        "badge": "OpenAI",
        "env_var": "OPENAI_API_KEY",
        "default_base_url": "https://api.openai.com/v1",
        "models": ["gpt-4o", "gpt-4.1", "o3-mini"],
        "key_placeholder": "sk-...",
        "supports_custom_base_url": True,
    },
}

_POOL_RR_INDEX: dict[str, int] = {}
_KEY_COOLDOWNS: dict[str, float] = {}


def _split_api_keys_blob(raw: Any) -> list[str]:
    if isinstance(raw, list):
        items = [str(x).strip() for x in raw]
    else:
        items = [x.strip() for x in re.split(r"[\s,;]+", str(raw or ""))]
    seen: set[str] = set()
    out: list[str] = []
    for k in items:
        if k and len(k) >= 8 and k not in seen:
            seen.add(k)
            out.append(k)
    return out


def get_server_key_pool(provider: str) -> list[str]:
    meta = MODEL_CATALOG.get(provider)
    if not meta or not meta["env_var"]:
        return []
    cfg = load_config()
    raw_items: list[str] = []
    pools = cfg.get("server_key_pools") or {}
    if isinstance(pools, dict) and pools.get(provider):
        raw_items.extend(_split_api_keys_blob(pools.get(provider)))
    if provider == "gemini" and cfg.get("server_gemini_key"):
        raw_items.extend(_split_api_keys_blob(cfg.get("server_gemini_key")))

    env_single = meta["env_var"]
    for env_name in (f"{env_single}S", env_single):
        if os.environ.get(env_name):
            raw_items.extend(_split_api_keys_blob(os.environ.get(env_name)))
    if provider == "arena":
        for env_name in ("ARENA_API_KEYS", "ARENA_API_KEY", "OPENROUTER_API_KEYS", "OPENROUTER_API_KEY"):
            if os.environ.get(env_name):
                raw_items.extend(_split_api_keys_blob(os.environ.get(env_name)))

    seen: set[str] = set()
    unique: list[str] = []
    for k in raw_items:
        if k not in seen:
            seen.add(k)
            unique.append(k)
    return unique


def _ordered_pool_keys(provider: str) -> list[str]:
    keys = get_server_key_pool(provider)
    if len(keys) <= 1:
        return keys
    idx = _POOL_RR_INDEX.get(provider, 0) % len(keys)
    _POOL_RR_INDEX[provider] = (idx + 1) % len(keys)
    rotated = keys[idx:] + keys[:idx]
    now = time.time()
    healthy = [k for k in rotated if _KEY_COOLDOWNS.get(hashlib.sha256(k.encode()).hexdigest()[:16], 0) <= now]
    cooling = [k for k in rotated if k not in healthy]
    return healthy + cooling


def _mark_key_cooldown(api_key: str, seconds: float = 60.0) -> None:
    if not api_key:
        return
    kh = hashlib.sha256(api_key.encode()).hexdigest()[:16]
    _KEY_COOLDOWNS[kh] = time.time() + seconds


def mask_key(key: str) -> str:
    if not key:
        return ""
    if len(key) <= 8:
        return "••••"
    return f"{key[:4]}••••{key[-4:]}"


def get_user_oauth_tokens(user: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
    if not user or not user.get("sid"):
        return None
    if user.get("_updated_oauth_tok"):
        return user["_updated_oauth_tok"]
    store = load_tokens_store()
    email = (user.get("email") or "").strip().lower()
    tok = store.get(user["sid"])
    if tok and (tok.get("email") or "").strip().lower() not in {"", email}:
        tok = None
    cookie_tok = user.get("_cookie_tok")
    if cookie_tok and (cookie_tok.get("email") or "").strip().lower() not in {"", email}:
        cookie_tok = None
    email_tok = store.get(f"email:{email}") if email else None
    merged = dict(tok or cookie_tok or email_tok or {})
    if not merged:
        return None
    if not merged.get("refresh_token"):
        if cookie_tok and cookie_tok.get("refresh_token"):
            merged["refresh_token"] = cookie_tok["refresh_token"]
        elif email_tok and email_tok.get("refresh_token"):
            merged["refresh_token"] = email_tok["refresh_token"]
    return merged


def get_provider_connection(provider: str, user: Optional[dict[str, Any]] = None) -> dict[str, Any]:
    if provider not in MODEL_CATALOG:
        raise HTTPException(status_code=400, detail=f"Unsupported model provider: {provider}")
    meta = MODEL_CATALOG[provider]
    if provider == "zuppo_local":
        return {
            "api_key": "",
            "user_api_key": "",
            "pool_keys": [],
            "google_oauth_token": "",
            "base_url": "",
            "model": meta["models"][0],
            "connected": True,
            "source": "local",
        }

    cfg = load_config()
    user_email = (user.get("email") or "").strip().lower() if user else ""
    cfg_user_models = cfg.get("user_models", {})
    saved = cfg_user_models.get(user_email, {}).get(provider, {}) if user_email else {}
    user_key = str(saved.get("api_key") or "").strip()
    pool_keys = get_server_key_pool(provider)
    api_key = user_key or (pool_keys[0] if pool_keys else "")
    base_url = (saved.get("base_url") or meta["default_base_url"]).strip()
    selected_model = (saved.get("model") or meta["models"][0]).strip()
    if provider == "gemini":
        selected_model = normalize_gemini_model_name(selected_model)

    oauth_tok = get_user_oauth_tokens(user) if provider == "gemini" else None
    has_google_oauth = bool(
        oauth_tok
        and oauth_tok.get("access_token")
        and "generative-language" in (oauth_tok.get("scope") or "")
    )

    connected = bool(user_key or pool_keys) or (provider == "gemini" and has_google_oauth)
    if user_key:
        source = "saved"
    elif pool_keys:
        source = "env"
    elif provider == "gemini" and has_google_oauth:
        source = "google_oauth"
    else:
        source = "none"

    return {
        "api_key": api_key,
        "user_api_key": user_key,
        "pool_keys": pool_keys,
        "google_oauth_token": oauth_tok.get("access_token", "") if oauth_tok else "",
        "base_url": base_url,
        "model": selected_model,
        "connected": connected,
        "source": source,
    }


# ---------------------------------------------------------------------------
# Request Schemas
# ---------------------------------------------------------------------------
class AdminLoginReq(BaseModel):
    admin_id: str = Field(..., min_length=1, max_length=80)
    password: str = Field(..., min_length=1, max_length=160)


class VerifyAccessReq(BaseModel):
    name: str = Field(..., min_length=2, max_length=80)
    code: str = Field(..., min_length=4, max_length=64)


class AdminCreatePassReq(BaseModel):
    name: str = Field(..., min_length=2, max_length=80)
    code: Optional[str] = Field(None, max_length=64)
    plan: str = Field("free", pattern="^(free|premium)$")
    daily_limit: Optional[int] = Field(None, ge=1, le=500)
    validity_days: int = Field(30, ge=1, le=3650)


class AdminSetPlanReq(BaseModel):
    plan: str = Field("free", pattern="^(free|premium)$")
    daily_limit: Optional[int] = Field(None, ge=1, le=500)


class AdminRenewPassReq(BaseModel):
    days: int = Field(30, ge=1, le=3650)


class AdminGeminiKeyReq(BaseModel):
    api_key: str = Field("", max_length=4000)


class AdminKeyPoolsReq(BaseModel):
    gemini: str = Field("", max_length=8000)
    groq: str = Field("", max_length=8000)
    arena: str = Field("", max_length=8000)
    deepseek: str = Field("", max_length=8000)
    openai: str = Field("", max_length=8000)
    grok: str = Field("", max_length=8000)
    claude: str = Field("", max_length=8000)
class ConnectModelReq(BaseModel):
    provider: str
    model: Optional[str] = None
    api_key: Optional[str] = None
    base_url: Optional[str] = None


class DisconnectModelReq(BaseModel):
    provider: str


class GenerateVideoReq(BaseModel):
    story: str = Field("", max_length=20000)
    prompt: str = Field("", max_length=12000)
    provider: str = "gemini"
    model: Optional[str] = None
    lang: str = "english"
    aspect_ratio: str = "9:16"
    target_duration: Optional[float] = None
    handle: str = "@zuppo.ai4"
    use_base_template: bool = False
    reference_ids: list[str] = Field(default_factory=list)
    selected_characters: list[dict[str, Any]] = Field(default_factory=list)
    style_tier: str = "classic_2d"
    mode: str = "auto"
    active_run_id: Optional[str] = None
    resume_run_id: Optional[str] = None
    selected_clip_id: str = ""
    playhead_sec: Optional[float] = None


class ConsumeDownloadReq(BaseModel):
    run_id: str = Field(..., min_length=3, max_length=120)
    quality: str = "1080p"
    export_sig: str = ""


class HistoryStepReq(BaseModel):
    delta: int = -1


class RestoreSnapshotReq(BaseModel):
    blueprint: dict[str, Any]
    render_scene_body: str = ""
    scene_helpers_source: str = ""
    scene_renderers_map: Optional[dict[str, str]] = None
    lang: str = "hinglish"
    aspect_ratio: str = "9:16"
    handle: str = "@zuppo.ai4"
    subtitle_enabled: bool = True
    mode: str = "edit"


class ImportUserJsReq(BaseModel):
    script: str = Field(..., min_length=20, max_length=350000)
    handle: str = "@zuppo.ai4"
    lang: str = "hinglish"
    aspect_ratio: str = "9:16"


class ExtractUrlReq(BaseModel):
    url: str = Field(..., min_length=5)
    language: str = "auto"


# ---------------------------------------------------------------------------
# Routes: Home & Real Google OAuth 2.0 Authentication
# ---------------------------------------------------------------------------
@app.api_route("/", methods=["GET", "HEAD"])
async def index(request: Request):
    if request.method == "HEAD":
        return Response(status_code=200, headers={"Cache-Control": "no-store"})
    return FileResponse(str(BASE_DIR / "index.html"), headers={"Cache-Control": "no-store"})


@app.api_route("/healthz", methods=["GET", "HEAD"])
async def healthz(request: Request):
    if request.method == "HEAD":
        return Response(status_code=200, headers={"Cache-Control": "no-store"})
    return JSONResponse({"ok": True}, headers={"Cache-Control": "no-store"})


@app.get("/privacy", response_class=HTMLResponse)
async def privacy_policy():
    return HTMLResponse(
        """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Privacy Policy — Zuppo AI Video Studio</title>
  <style>
    body { margin:0; padding:32px 18px; background:#070a12; color:#e2e8f0; font-family:system-ui,-apple-system,Segoe UI,sans-serif; line-height:1.65; }
    main { max-width:740px; margin:0 auto; background:#0e1320; border:1px solid rgba(255,255,255,0.12); border-radius:16px; padding:28px; }
    h1 { margin-top:0; font-size:24px; color:#f8fafc; }
    h2 { font-size:16px; color:#7dd3fc; margin-top:22px; }
    a { color:#38bdf8; }
  </style>
</head>
<body>
  <main>
    <h1>Privacy Policy — Zuppo AI Video Studio</h1>
    <p>Effective Date: December 15, 2026</p>
    <h2>1. Information We Collect</h2>
    <p>When you sign in with Google OAuth, we receive your basic Google profile information (name, email address, and profile picture) to authenticate your session. If you grant Gemini API scope, your OAuth token is stored only on the server to process your video script prompts during your active session.</p>
    <h2>2. How We Use Information</h2>
    <p>Your account information and story prompts are used solely to generate your animated video previews and downloadable MP4 files. We do not sell, rent, or share your personal data or Google account information with third-party advertisers.</p>
    <h2>3. Data Retention &amp; Logout</h2>
    <p>You may sign out at any time using the Logout button, which clears your session cookie and revokes active server-side session tokens. Generated video previews are stored temporarily for playback and export.</p>
    <h2>4. Contact</h2>
    <p>Return to <a href="/">Zuppo AI Video Studio Home</a> or read our <a href="/terms">Terms of Service</a>.</p>
  </main>
</body>
</html>"""
    )


@app.get("/terms", response_class=HTMLResponse)
async def terms_of_service():
    return HTMLResponse(
        """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Terms of Service — Zuppo AI Video Studio</title>
  <style>
    body { margin:0; padding:32px 18px; background:#070a12; color:#e2e8f0; font-family:system-ui,-apple-system,Segoe UI,sans-serif; line-height:1.65; }
    main { max-width:740px; margin:0 auto; background:#0e1320; border:1px solid rgba(255,255,255,0.12); border-radius:16px; padding:28px; }
    h1 { margin-top:0; font-size:24px; color:#f8fafc; }
    h2 { font-size:16px; color:#7dd3fc; margin-top:22px; }
    a { color:#38bdf8; }
  </style>
</head>
<body>
  <main>
    <h1>Terms of Service — Zuppo AI Video Studio</h1>
    <p>Effective Date: December 15, 2026</p>
    <h2>1. Acceptance of Terms</h2>
    <p>By accessing or signing in to Zuppo AI Video Studio, you agree to these Terms of Service and our <a href="/privacy">Privacy Policy</a>.</p>
    <h2>2. Permitted Use</h2>
    <p>This service allows authenticated users to generate 9:16 animated story videos from prompts and export MP4 files. You agree not to use the service to generate unlawful, abusive, or infringing content, and not to attempt unauthorized access to underlying server resources.</p>
    <h2>3. Third-Party AI Models</h2>
    <p>When you select an AI model provider (such as Gemini, Claude, Arena.ai, Grok, DeepSeek, or OpenAI), your prompt is processed through that provider subject to their respective terms and usage limits.</p>
    <h2>4. Disclaimer</h2>
    <p>The service is provided "as is" without warranties of any kind. Return to <a href="/">Zuppo AI Video Studio Home</a>.</p>
  </main>
</body>
</html>"""
    )


@app.get("/api/auth/status")
async def api_auth_status(request: Request, response: Response = None):
    if response is not None:
        response.headers["Cache-Control"] = "no-store, private"
    user = get_current_user(request)
    needs_google_reauth = False
    if user:
        if response is not None:
            set_session_cookie(response, user, secure=is_https_request(request))
        tok_rec = get_user_oauth_tokens(user)
        if tok_rec and "generative-language" in (tok_rec.get("scope") or ""):
            if tok_rec.get("expires_at", 0) <= time.time() + 180:
                if tok_rec.get("refresh_token"):
                    ref = await refresh_google_access_token(user["sid"], tok_rec, user=user)
                    if ref:
                        maybe_update_oauth_cookie(response, user, request)
                    elif user.get("_oauth_revoked") and not os.environ.get("GEMINI_API_KEY", "").strip():
                        needs_google_reauth = True
                elif not os.environ.get("GEMINI_API_KEY", "").strip():
                    needs_google_reauth = True
    cid, csec, gcp_proj = get_google_oauth_creds()
    redirect_uri = get_public_base_url(request) + "/api/auth/google/callback"
    pass_rec = _resolve_user_pass_record(request, user)
    verified = bool(pass_rec and not _is_pass_expired(pass_rec))
    quota = _get_pass_quota_info(pass_rec) if verified else None
    return {
        "authenticated": user is not None,
        "user": sanitize_public_user(user),
        "access_verified": verified,
        "plan": quota.get("plan", "free") if quota else "free",
        "style_access": quota.get("style_access", ["classic_2d"]) if quota else ["classic_2d"],
        "quota": quota,
        "google_oauth_configured": bool(cid and csec),
        "google_project_configured": bool(gcp_proj),
        "needs_google_reauth": needs_google_reauth,
        "redirect_uri": redirect_uri,
    }


@app.get("/api/auth/google/login")
async def api_google_oauth_login(
    request: Request,
    redirect: int = 1,
    reconsent: int = 0,
    include_gemini: int = 0,
):
    cid, csec, _ = get_google_oauth_creds()
    redirect_uri = get_public_base_url(request) + "/api/auth/google/callback"
    if not cid or not csec:
        msg = (
            f"GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not configured on the server. "
            f"Add them in Render Environment Variables (Redirect URI: {redirect_uri})."
        )
        if redirect:
            return RedirectResponse(url=f"/?auth_error={urllib.parse.quote(msg)}", status_code=302)
        return JSONResponse({"needs_setup": True, "google_oauth_configured": False, "redirect_uri": redirect_uri})

    gemini_enabled = os.environ.get("GOOGLE_ENABLE_GEMINI_OAUTH", "0").strip().lower() in {"1", "true", "yes"}
    want_gemini_scope = bool(include_gemini) and gemini_enabled
    state = secrets.token_urlsafe(24)
    prev_tok = unseal_oauth_cookie(request.cookies.get(OAUTH_TOKEN_COOKIE) or "") or {}
    needs_consent = bool(reconsent) or (want_gemini_scope and not bool(prev_tok.get("refresh_token")))
    auth_params: dict[str, str] = {
        "client_id": cid,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": get_google_scopes(include_gemini=want_gemini_scope),
        "include_granted_scopes": "true",
        "access_type": "offline",
        "prompt": "consent select_account" if needs_consent else "select_account",
        "state": state,
    }

    params = urllib.parse.urlencode(auth_params)
    auth_url = f"https://accounts.google.com/o/oauth2/v2/auth?{params}"
    if redirect:
        resp = RedirectResponse(url=auth_url, status_code=302)
    else:
        resp = JSONResponse({"auth_url": auth_url, "google_oauth_configured": True})
    resp.set_cookie(
        OAUTH_STATE_COOKIE,
        sign_token({"state": state, "exp": int(time.time()) + 600}),
        httponly=True,
        samesite="lax",
        secure=is_https_request(request),
        max_age=600,
        path="/",
    )
    return resp


@app.get("/api/auth/google/callback")
async def api_google_oauth_callback(request: Request, code: str = "", state: str = "", error: str = ""):
    if error:
        if error == "access_denied":
            msg = (
                "Google Sign-In blocked (access_denied). Go to Google Cloud Console -> APIs & Services -> "
                "OAuth consent screen -> Audience and click 'PUBLISH APP' (switch from Testing mode to Production)."
            )
            return RedirectResponse(url=f"/?auth_error={urllib.parse.quote(msg)}")
        return RedirectResponse(url=f"/?auth_error={urllib.parse.quote(error)}")
    state_cookie = verify_token(request.cookies.get(OAUTH_STATE_COOKIE) or "")
    if not state_cookie or not state or state_cookie.get("state") != state or not code:
        return RedirectResponse(url="/?auth_error=Invalid+OAuth+state")

    cid, csec, _ = get_google_oauth_creds()
    if not cid or not csec:
        return RedirectResponse(url="/?auth_error=Google+OAuth+credentials+missing")

    redirect_uri = get_public_base_url(request) + "/api/auth/google/callback"
    async with httpx.AsyncClient(timeout=20.0) as client:
        tok_resp = await client.post(
            "https://oauth2.googleapis.com/token",
            data={
                "code": code,
                "client_id": cid,
                "client_secret": csec,
                "redirect_uri": redirect_uri,
                "grant_type": "authorization_code",
            },
        )
        if tok_resp.status_code != 200:
            err_desc = "Google token exchange failed"
            try:
                err_json = tok_resp.json()
                err_part = err_json.get("error_description") or err_json.get("error")
                if err_part:
                    err_desc = f"Google token exchange failed: {err_part}"
            except Exception:
                pass
            return RedirectResponse(url=f"/?auth_error={urllib.parse.quote(err_desc)}")
        tok_data = tok_resp.json()
        access_token = tok_data.get("access_token", "")
        refresh_token = tok_data.get("refresh_token", "")
        expires_in = int(tok_data.get("expires_in") or 3500)

        info_resp = await client.get(
            "https://www.googleapis.com/oauth2/v2/userinfo",
            headers={"Authorization": f"Bearer {access_token}"},
        )
        if info_resp.status_code != 200:
            return RedirectResponse(url="/?auth_error=Failed+to+verify+Google+profile")
        profile = info_resp.json()

    if not profile.get("email") or profile.get("verified_email") is not True:
        return RedirectResponse(url="/?auth_error=Google+account+email+not+verified")

    sid = secrets.token_urlsafe(24)
    email_norm = profile["email"].strip().lower()
    email_key = f"email:{email_norm}"
    granted_scope = tok_data.get("scope", "")
    is_https = is_https_request(request)

    resp = RedirectResponse(url="/", status_code=302)
    resp.delete_cookie(OAUTH_STATE_COOKIE, path="/", secure=is_https, samesite="lax")
    resp.delete_cookie(ACCESS_GATE_COOKIE, path="/", secure=is_https, samesite="lax")

    if access_token:
        store = load_tokens_store()
        prev_tok = unseal_oauth_cookie(request.cookies.get(OAUTH_TOKEN_COOKIE) or "") or store.get(email_key) or {}
        tok_record = {
            "email": email_norm,
            "access_token": access_token,
            "refresh_token": refresh_token or prev_tok.get("refresh_token", ""),
            "expires_at": int(time.time()) + expires_in - 60,
            "scope": granted_scope or prev_tok.get("scope", ""),
        }
        store[sid] = tok_record
        store[email_key] = tok_record
        save_tokens_store(store)
        resp.set_cookie(
            key=OAUTH_TOKEN_COOKIE,
            value=seal_oauth_cookie(tok_record),
            httponly=True,
            samesite="lax",
            secure=is_https,
            max_age=90 * 24 * 3600,
            path="/",
        )
    else:
        resp.delete_cookie(OAUTH_TOKEN_COOKIE, path="/", secure=is_https, samesite="lax")

    set_session_cookie(
        resp,
        {
            "sid": sid,
            "email": email_norm,
            "name": profile.get("name") or email_norm,
            "picture": profile.get("picture", ""),
        },
        secure=is_https,
    )
    return resp


@app.post("/api/auth/logout")
async def api_logout(request: Request, response: Response):
    user = get_current_user(request)
    if user:
        store = load_tokens_store()
        changed = False
        if user.get("sid") and store.pop(user["sid"], None) is not None:
            changed = True
        email_norm = (user.get("email") or "").strip().lower()
        if email_norm and store.pop(f"email:{email_norm}", None) is not None:
            changed = True
        if changed:
            save_tokens_store(store)
        acc = load_access_store()
        if user.get("sid") and acc.get("verified_sessions", {}).pop(user["sid"], None) is not None:
            save_access_store(acc)
    is_https = is_https_request(request)
    response.delete_cookie(SESSION_COOKIE, path="/", secure=is_https, samesite="lax")
    response.delete_cookie(OAUTH_TOKEN_COOKIE, path="/", secure=is_https, samesite="lax")
    response.delete_cookie(OAUTH_STATE_COOKIE, path="/", secure=is_https, samesite="lax")
    response.delete_cookie(ACCESS_GATE_COOKIE, path="/", secure=is_https, samesite="lax")
    return {"ok": True}


# ---------------------------------------------------------------------------
# Routes: Permanent 1-ID-1-User Access Gate & Admin Management Panel (/admin)
# ---------------------------------------------------------------------------
def _normalize_person_name(raw: str) -> str:
    return " ".join(str(raw or "").strip().lower().split())


def _normalize_access_code(raw: str) -> str:
    return re.sub(r"\s+", "", str(raw or "").strip().upper())


def _generate_unique_pass_code(existing: dict[str, Any]) -> str:
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    for _ in range(25):
        chunks = ["".join(secrets.choice(alphabet) for _ in range(4)) for _ in range(3)]
        code = f"ZUP-{'-'.join(chunks)}"
        if code not in existing:
            return code
    return f"ZUP-{secrets.token_hex(6).upper()}"


@app.post("/api/access/verify")
async def api_verify_access_pass(
    req: VerifyAccessReq,
    request: Request,
    response: Response,
    user: dict = Depends(require_user),
):
    email = str(user.get("email") or "").strip().lower()
    sid = str(user.get("sid") or "")
    is_https = is_https_request(request)

    name_norm = _normalize_person_name(req.name)
    code_norm = _normalize_access_code(req.code)
    if len(name_norm) < 2 or len(code_norm) < 4:
        raise HTTPException(status_code=400, detail="Please enter both a valid Name and Unique ID.")

    store = load_access_store()
    passes = store["passes"]
    email_to_code = store["email_to_code"]

    rec = passes.get(code_norm)
    if not isinstance(rec, dict):
        raise HTTPException(status_code=403, detail="Invalid Unique ID. Please check the ID issued by the administrator.")
    if rec.get("revoked"):
        raise HTTPException(status_code=403, detail="This Unique ID has been blocked by the administrator.")
    if rec.get("name_norm") != name_norm:
        raise HTTPException(status_code=403, detail="Name and Unique ID do not match. Please enter the exact Name.")
    if _is_pass_expired(rec):
        raise HTTPException(status_code=403, detail="Your 1-month access has expired. Contact the administrator to renew your ID.")

    bound_email = str(rec.get("bound_email") or "").strip().lower()
    if bound_email and bound_email != email:
        raise HTTPException(
            status_code=403,
            detail="This Unique ID is already permanently locked and burned to another Google account and cannot be shared.",
        )

    existing_user_code = str(email_to_code.get(email) or "").strip().upper()
    if existing_user_code and existing_user_code != code_norm:
        raise HTTPException(
            status_code=403,
            detail="Your account is already bound to an existing Unique ID. A new ID cannot be used; please sign in with your original ID.",
        )

    now_dt = datetime.now()
    now_iso = now_dt.isoformat(timespec="seconds")
    if not bound_email:
        validity_days = max(1, int(rec.get("validity_days") or 30))
        rec["bound_email"] = email
        rec["status"] = "locked"
        rec["activated_at"] = now_iso
        rec["expires_at"] = (now_dt + timedelta(days=validity_days)).isoformat(timespec="seconds")
        plan_eff = str(rec.get("plan") or ("premium" if int(rec.get("daily_limit") or 5) >= 10 else "free"))
        rec["plan"] = plan_eff
        rec["daily_limit"] = max(1, int(rec.get("daily_limit") or (10 if plan_eff == "premium" else 5)))
        email_to_code[email] = code_norm
    elif not rec.get("expires_at"):
        validity_days = max(1, int(rec.get("validity_days") or 30))
        rec["expires_at"] = (now_dt + timedelta(days=validity_days)).isoformat(timespec="seconds")
    rec["last_login_at"] = now_iso

    store["verified_sessions"][sid] = {
        "email": email,
        "code": code_norm,
        "verified_at": int(time.time()),
    }
    save_access_store(store)

    pass_snap = {
        "name": rec.get("name"),
        "name_norm": rec.get("name_norm"),
        "plan": rec.get("plan", "free"),
        "daily_limit": rec.get("daily_limit", 5),
        "validity_days": rec.get("validity_days", 30),
        "total_used": rec.get("total_used", 0),
        "created_at": rec.get("created_at"),
        "created_by": rec.get("created_by"),
        "activated_at": rec.get("activated_at"),
        "expires_at": rec.get("expires_at"),
    }
    gate_cookie = sign_token({
        "sid": sid,
        "email": email,
        "code": code_norm,
        "pass_snap": pass_snap,
        "exp": int(time.time()) + 90 * 24 * 3600,
    })
    vault_cookie = sign_token({
        "email": email,
        "code": code_norm,
        "pass_snap": pass_snap,
        "exp": int(time.time()) + 365 * 24 * 3600,
    })
    response.set_cookie(
        key=ACCESS_GATE_COOKIE,
        value=gate_cookie,
        httponly=True,
        samesite="lax",
        secure=is_https,
        max_age=90 * 24 * 3600,
        path="/",
    )
    response.set_cookie(
        key=PASS_VAULT_COOKIE,
        value=vault_cookie,
        httponly=True,
        samesite="lax",
        secure=is_https,
        max_age=365 * 24 * 3600,
        path="/",
    )
    return {"ok": True, "access_verified": True}


@app.post("/api/admin/login")
async def api_admin_login(req: AdminLoginReq, request: Request, response: Response):
    expected_id, expected_pw = get_admin_credentials()
    got_id = req.admin_id.strip()
    got_pw = req.password.strip()
    if not (hmac.compare_digest(got_id, expected_id) and hmac.compare_digest(got_pw, expected_pw)):
        raise HTTPException(status_code=401, detail="Invalid Admin ID or Password.")
    tok = sign_token({
        "role": "admin",
        "admin_id": expected_id,
        "exp": int(time.time()) + 7 * 24 * 3600,
    })
    response.set_cookie(
        key=ADMIN_COOKIE,
        value=tok,
        httponly=True,
        samesite="lax",
        secure=is_https_request(request),
        max_age=7 * 24 * 3600,
        path="/",
    )
    return {"ok": True}


@app.post("/api/admin/logout")
async def api_admin_logout(request: Request, response: Response):
    response.delete_cookie(ADMIN_COOKIE, path="/", secure=is_https_request(request), samesite="lax")
    return {"ok": True}


@app.get("/admin", response_class=HTMLResponse)
async def admin_page(request: Request):
    if not is_admin_authenticated(request):
        login_html = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Admin Sign In — Zuppo AI Video Studio</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; font-family: "Inter", "Segoe UI", system-ui, sans-serif; }
    body { margin:0; min-height:100vh; display:grid; place-items:center; padding:20px; background:radial-gradient(circle at top,#16213e 0%,#070a12 70%); color:#f8fafc; }
    .card { width:100%; max-width:400px; background:rgba(14,19,32,0.96); border:1px solid rgba(255,255,255,0.12); border-radius:18px; padding:24px; display:flex; flex-direction:column; gap:14px; box-shadow:0 24px 60px rgba(0,0,0,0.65); }
    .hdr { display:flex; align-items:center; gap:10px; }
    .logo { width:36px; height:36px; border-radius:10px; background:linear-gradient(135deg,#f59e0b,#ea580c); display:grid; place-items:center; font-size:18px; }
    h1 { margin:0; font-size:18px; font-weight:800; }
    label { display:block; font-size:11.5px; color:#94a3b8; font-weight:600; margin-bottom:5px; }
    input { width:100%; background:#090d18; border:1px solid rgba(148,163,184,0.28); color:#f8fafc; border-radius:9px; padding:10px 12px; font-size:13.5px; }
    input:focus { outline:none; border-color:#38bdf8; }
    .btn { width:100%; background:linear-gradient(135deg,#f59e0b,#ea580c); border:none; color:#090d16; font-size:13.5px; font-weight:800; padding:11px 14px; border-radius:10px; cursor:pointer; }
    .btn:hover { filter:brightness(1.08); }
    .err { font-size:12px; padding:9px 11px; border-radius:9px; background:rgba(239,68,68,0.14); border:1px solid rgba(239,68,68,0.45); color:#fca5a5; display:none; }
    a.back { text-align:center; font-size:12px; color:#7dd3fc; text-decoration:none; }
  </style>
</head>
<body>
  <form class="card" id="adminLoginForm">
    <div class="hdr"><div class="logo">👑</div><h1>Admin Portal Sign In</h1></div>
    <div>
      <label for="adminIdInput">Admin ID</label>
      <input type="text" id="adminIdInput" autocomplete="username" placeholder="Enter Admin ID" required />
    </div>
    <div>
      <label for="adminPwInput">Admin Password</label>
      <input type="password" id="adminPwInput" autocomplete="current-password" placeholder="Enter Admin Password" required />
    </div>
    <div class="err" id="errBox"></div>
    <button class="btn" type="submit" id="loginBtn">🔓 Sign In to Admin Panel</button>
    <a class="back" href="/">← Back to Studio</a>
  </form>
  <script>
    const form = document.getElementById('adminLoginForm');
    const errBox = document.getElementById('errBox');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      errBox.style.display = 'none';
      const btn = document.getElementById('loginBtn');
      btn.disabled = true;
      try {
        const r = await fetch('/api/admin/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            admin_id: document.getElementById('adminIdInput').value,
            password: document.getElementById('adminPwInput').value
          })
        });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data.detail || 'Sign in failed');
        window.location.reload();
      } catch (err) {
        errBox.textContent = err.message;
        errBox.style.display = 'block';
      } finally {
        btn.disabled = false;
      }
    });
  </script>
</body>
</html>"""
        return HTMLResponse(login_html, headers={"Cache-Control": "no-store, private"})

    html = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Admin Access Control — Zuppo AI Studio</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; font-family: "Inter", "Segoe UI", system-ui, sans-serif; }
    body { margin:0; background:#070a12; color:#f8fafc; min-height:100vh; }
    header { height:56px; background:#0a0e19; border-bottom:1px solid rgba(255,255,255,0.1); padding:0 20px; display:flex; align-items:center; justify-content:space-between; }
    .brand { display:flex; align-items:center; gap:10px; font-weight:800; font-size:16px; }
    .logo { width:34px; height:34px; border-radius:10px; background:linear-gradient(135deg,#f59e0b,#ea580c); display:grid; place-items:center; font-size:18px; }
    .wrap { max-width:1080px; margin:24px auto; padding:0 16px 48px; display:flex; flex-direction:column; gap:18px; }
    .grid-2 { display:grid; grid-template-columns:1.2fr 1fr; gap:16px; }
    @media (max-width:860px) { .grid-2 { grid-template-columns:1fr; } }
    .card { background:#0e1320; border:1px solid rgba(255,255,255,0.12); border-radius:16px; padding:18px; display:flex; flex-direction:column; gap:12px; }
    h2 { margin:0; font-size:15px; font-weight:800; color:#f8fafc; }
    p.sub { margin:0; font-size:12.5px; color:#94a3b8; line-height:1.5; }
    .row { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
    input { flex:1; min-width:160px; background:#090d18; border:1px solid rgba(148,163,184,0.28); color:#f8fafc; border-radius:9px; padding:9px 11px; font-size:13px; }
    input:focus { outline:none; border-color:#38bdf8; }
    .btn { background:#2563eb; border:none; color:#fff; font-size:12.5px; font-weight:700; padding:9px 14px; border-radius:9px; cursor:pointer; text-decoration:none; display:inline-flex; align-items:center; gap:6px; }
    .btn:hover { filter:brightness(1.1); }
    .btn.sec { background:#1e293b; border:1px solid rgba(255,255,255,0.14); }
    .btn.amber { background:linear-gradient(135deg,#f59e0b,#ea580c); color:#090d16; font-weight:800; }
    .btn.green { background:#15803d; }
    .btn.danger { background:#991b1b; }
    .btn.sm { padding:5px 10px; font-size:11.5px; }
    .msg { font-size:12px; padding:9px 12px; border-radius:9px; background:#090d18; border:1px solid rgba(255,255,255,0.12); color:#cbd5e1; }
    .msg.ok { border-color:rgba(34,197,94,0.5); color:#86efac; }
    .msg.err { border-color:rgba(239,68,68,0.5); color:#fca5a5; }
    .hidden { display:none !important; }
    .table-wrap { overflow-x:auto; }
    table { width:100%; border-collapse:collapse; font-size:12.5px; }
    th, td { text-align:left; padding:10px 10px; border-bottom:1px solid rgba(255,255,255,0.08); vertical-align:middle; }
    th { color:#94a3b8; font-size:11px; text-transform:uppercase; letter-spacing:0.04em; }
    .pill { display:inline-block; padding:3px 9px; border-radius:99px; font-size:11px; font-weight:700; }
    .pill.unused { background:rgba(56,189,248,0.15); color:#7dd3fc; border:1px solid rgba(56,189,248,0.35); }
    .pill.locked { background:rgba(245,158,11,0.16); color:#fde68a; border:1px solid rgba(245,158,11,0.35); }
    .pill.revoked { background:rgba(239,68,68,0.16); color:#fca5a5; border:1px solid rgba(239,68,68,0.35); }
    code.id-code { background:#151c2e; border:1px solid rgba(148,163,184,0.25); padding:3px 8px; border-radius:6px; font-family:ui-monospace,monospace; font-size:12px; color:#fbbf24; }
  </style>
</head>
<body>
  <header>
    <div class="brand"><div class="logo">👑</div><span>Zuppo AI — Admin Panel</span></div>
    <div class="row">
      <a class="btn sec sm" href="/">← Back to Studio</a>
      <button class="btn danger sm" id="adminLogoutBtn" type="button">Sign Out</button>
    </div>
  </header>
  <main class="wrap">
    <div class="grid-2">
      <section class="card">
        <h2>➕ Generate User Pass (Name + Unique ID)</h2>
        <p class="sub">1 ID = 1 Google Account forever. <strong>Free Plan</strong> = 2D Classic (5 downloads/day); <strong>Premium Plan</strong> = All Styles (10 downloads/day). Editing &amp; regenerating are free.</p>
        <div class="row">
          <input type="text" id="newUserName" placeholder="User full name (e.g. John Doe)" />
        </div>
        <div class="row">
          <input type="text" id="newUserCode" placeholder="Unique ID (leave blank or click Generate ID)" />
          <button class="btn sec" id="genCodeBtn" type="button">🎲 Generate ID</button>
        </div>
        <div class="row">
          <label style="font-size:12px;color:#94a3b8;">Plan:
            <select id="newPlanSelect" style="background:#090d18;color:#f8fafc;border:1px solid rgba(148,163,184,0.28);border-radius:8px;padding:7px 9px;font-size:12px;margin-left:4px;">
              <option value="free" selected>Free (2D Classic • 5/day)</option>
              <option value="premium">Premium (All Styles • 10/day)</option>
            </select>
          </label>
          <label style="font-size:12px;color:#94a3b8;">Downloads/Day:
            <input type="number" id="newDailyLimit" value="5" min="1" max="500" style="width:72px;min-width:72px;margin-left:4px;" />
          </label>
          <label style="font-size:12px;color:#94a3b8;">Validity (days):
            <input type="number" id="newValidityDays" value="30" min="1" max="3650" style="width:76px;min-width:76px;margin-left:4px;" />
          </label>
          <button class="btn amber" id="createPassBtn" type="button" style="margin-left:auto;">Create Pass</button>
        </div>
        <div class="msg hidden" id="createMsg"></div>
      </section>

      <section class="card">
        <h2>✦ Multi-Provider Key Pool (Saved Until Manually Removed)</h2>
        <p class="sub">Add comma or newline-separated keys per provider. New keys are appended to your existing pool and NEVER auto-removed — they stay saved until you manually delete them. User's own private key always runs first.</p>
        <div class="msg" id="gemStatusMsg">Checking pool status...</div>
        <div id="savedPoolKeysWrap" class="row" style="gap:6px;"></div>
        <div class="row">
          <select id="poolProviderSelect" style="background:#090d18;color:#f8fafc;border:1px solid rgba(148,163,184,0.28);border-radius:9px;padding:8px 10px;font-size:12.5px;">
            <option value="gemini">Google Gemini Keys</option>
            <option value="groq">Groq Keys (Free Fast Llama)</option>
            <option value="arena">OpenRouter / Arena Keys (:free)</option>
            <option value="deepseek">DeepSeek Keys</option>
            <option value="openai">OpenAI Keys</option>
            <option value="grok">xAI Grok Keys</option>
            <option value="claude">Anthropic Claude Keys</option>
          </select>
          <button class="btn green" id="savePoolKeyBtn" type="button">+ Add Keys</button>
          <button class="btn danger sm" id="clearPoolKeyBtn" type="button">Clear Provider</button>
        </div>
        <textarea id="serverPoolInput" rows="2" placeholder="Paste 1 or multiple API keys to add (existing keys stay preserved)..." style="width:100%;background:#090d18;border:1px solid rgba(148,163,184,0.28);color:#f8fafc;border-radius:9px;padding:8px 10px;font-size:12px;font-family:ui-monospace,monospace;"></textarea>
      </section>
    </div>

    <section class="card">
      <div class="row" style="justify-content:space-between;">
        <h2>🔐 Issued User Passes (<span id="passCount">0</span>)</h2>
        <div class="row">
          <span class="pill unused" id="storageModePill">Checking storage...</span>
          <button class="btn sec sm" id="exportVaultBtn" type="button">⬇ Backup JSON</button>
          <button class="btn sec sm" id="importVaultBtn" type="button">⬆ Restore JSON</button>
          <input type="file" id="importVaultInput" accept=".json,application/json" style="display:none;" />
          <button class="btn sec sm" id="refreshBtn" type="button">↻ Refresh</button>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>User Name</th>
              <th>Unique ID</th>
              <th>Status</th>
              <th>Locked Google Email</th>
              <th>Today Quota</th>
              <th>Expires</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody id="passesTbody"></tbody>
        </table>
      </div>
    </section>
  </main>
  <script>
    const $ = id => document.getElementById(id);
    async function api(url, opts = {}) {
      const r = await fetch(url, opts);
      const data = await r.json().catch(() => ({}));
      if (r.status === 401) { window.location.reload(); return; }
      if (!r.ok) throw new Error(data.detail || 'Request failed');
      return data;
    }
    function randCode() {
      const ch = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      const p = () => Array.from({length:4}, () => ch[Math.floor(Math.random()*ch.length)]).join('');
      return `ZUP-${p()}-${p()}-${p()}`;
    }
    $('genCodeBtn').onclick = () => { $('newUserCode').value = randCode(); };

    function showMsg(txt, cls) {
      const el = $('createMsg');
      el.textContent = txt;
      el.className = 'msg ' + (cls || '');
    }

    let latestPoolsMasked = {};
    function renderSavedPoolChips() {
      const wrap = $('savedPoolKeysWrap');
      if (!wrap) return;
      const pid = $('poolProviderSelect').value;
      const items = latestPoolsMasked[pid] || [];
      wrap.innerHTML = '';
      if (!items.length) {
        wrap.innerHTML = '<span style="font-size:11.5px;color:#64748b;">No saved admin keys for ' + pid.toUpperCase() + '.</span>';
        return;
      }
      items.forEach(item => {
        const chip = document.createElement('span');
        chip.className = 'pill locked';
        chip.style.display = 'inline-flex';
        chip.style.alignItems = 'center';
        chip.style.gap = '6px';
        const lbl = document.createElement('span');
        lbl.textContent = item.mask + (item.source === 'env' ? ' (ENV)' : '');
        chip.appendChild(lbl);
        if (item.source !== 'env') {
          const rm = document.createElement('button');
          rm.type = 'button';
          rm.textContent = '✕';
          rm.title = 'Manually remove this key';
          rm.style.cssText = 'background:transparent;border:none;color:#fca5a5;cursor:pointer;font-weight:800;padding:0 2px;';
          rm.onclick = async () => {
            if (!confirm('Manually remove key ' + item.mask + ' from ' + pid.toUpperCase() + '?')) return;
            await api('/api/admin/key-pools/remove', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ provider: pid, index: item.index })
            });
            await loadAll();
          };
          chip.appendChild(rm);
        }
        wrap.appendChild(chip);
      });
    }
    $('poolProviderSelect').onchange = renderSavedPoolChips;

    const ADMIN_VAULT_KEY = 'zuppo_admin_vault_v1';
    let vaultAutoRestoredOnce = false;

    function readAdminVault() {
      try {
        const raw = localStorage.getItem(ADMIN_VAULT_KEY);
        if (!raw) return null;
        const v = JSON.parse(raw);
        return v && typeof v === 'object' ? v : null;
      } catch {
        return null;
      }
    }

    function writeAdminVault(vault) {
      try {
        localStorage.setItem(ADMIN_VAULT_KEY, JSON.stringify(vault));
      } catch {}
    }

    function syncVaultFromServer(data, removeDeletedCode = null) {
      const prev = readAdminVault() || { passes: {}, email_to_code: {}, server_key_pools: {} };
      const srvPasses = data.passes || [];
      const nextPasses = {};
      srvPasses.forEach(p => {
        if (p && p.code) nextPasses[p.code] = p;
      });
      if (removeDeletedCode && prev.passes) {
        delete prev.passes[removeDeletedCode];
      }
      // Keep any server passes; if server had passes, trust current server snapshot
      const vault = {
        passes: nextPasses,
        email_to_code: data.email_to_code || {},
        server_key_pools: data.raw_pools || prev.server_key_pools || {},
        updated_at: new Date().toISOString()
      };
      writeAdminVault(vault);
      return vault;
    }

    async function loadAll() {
      let data = await api('/api/admin/passes');
      if (!data) return;

      // Auto-restore passes & keys if ephemeral server restarted with empty store while Admin Vault has saved items
      const localVault = readAdminVault();
      const srvPassCount = (data.passes || []).length;
      const srvPoolCount = Object.values(data.pool_counts || {}).reduce((a, b) => a + Number(b || 0), 0);
      const localPassCount = localVault && localVault.passes ? Object.keys(localVault.passes).length : 0;
      const localPoolCount = localVault && localVault.server_key_pools
        ? Object.values(localVault.server_key_pools).reduce((a, arr) => a + (Array.isArray(arr) ? arr.length : 0), 0)
        : 0;

      if (!vaultAutoRestoredOnce && localVault && ((srvPassCount === 0 && localPassCount > 0) || (srvPoolCount === 0 && localPoolCount > 0))) {
        vaultAutoRestoredOnce = true;
        try {
          const restored = await api('/api/admin/restore-vault', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(localVault)
          });
          if (restored && (restored.restored_passes > 0 || restored.restored_keys > 0)) {
            showMsg(`♻ Auto-restored ${restored.restored_passes} user account(s) and ${restored.restored_keys} API key(s) after server restart.`, 'ok');
            data = await api('/api/admin/passes');
          }
        } catch {}
      }

      if ($('storageModePill')) {
        const mode = data.storage_mode || 'local';
        $('storageModePill').textContent = mode === 'cloud_sync'
          ? '☁ Cloud Sync Active'
          : (mode === 'persistent_disk' ? '💾 Persistent Disk' : '🛡 Auto-Vault Backup');
      }

      syncVaultFromServer(data);
      $('passCount').textContent = data.passes.length;
      const pc = data.pool_counts || {};
      latestPoolsMasked = data.pool_keys_masked || {};
      renderSavedPoolChips();
      const poolSummary = Object.entries(pc).filter(([,v]) => v > 0).map(([k,v]) => `${k.toUpperCase()}: ${v} key(s)`).join(' • ');
      $('gemStatusMsg').textContent = poolSummary
        ? `✓ Active Server Pool: ${poolSummary} (+ Zero-API Unlimited Fallback)`
        : '⚠ No Server API Keys configured yet — Zero-API Smart Engine is active, or add Gemini/Groq/OpenRouter keys below.';
      $('gemStatusMsg').className = 'msg ' + (poolSummary ? 'ok' : 'err');

      const tb = $('passesTbody');
      tb.innerHTML = '';
      if (!data.passes.length) {
        tb.innerHTML = '<tr><td colspan="7" style="color:#64748b;text-align:center;padding:24px;">No user passes have been generated yet.</td></tr>';
        return;
      }
      data.passes.forEach(p => {
        const tr = document.createElement('tr');
        const stCls = p.revoked ? 'revoked' : (p.expired ? 'revoked' : (p.bound_email ? 'locked' : 'unused'));
        const stTxt = p.revoked ? 'BLOCKED' : (p.expired ? 'EXPIRED' : (p.bound_email ? 'LOCKED & ACTIVE' : 'UNUSED'));
        const tdName = document.createElement('td'); tdName.textContent = p.name;
        const tdCode = document.createElement('td');
        const codeEl = document.createElement('code'); codeEl.className = 'id-code'; codeEl.textContent = p.code;
        tdCode.appendChild(codeEl);
        const tdSt = document.createElement('td');
        const pill = document.createElement('span'); pill.className = 'pill ' + stCls; pill.textContent = stTxt;
        tdSt.appendChild(pill);
        const tdMail = document.createElement('td'); tdMail.textContent = p.bound_email || '— (Available for first user)';
        const tdQuota = document.createElement('td');
        const planTag = (p.plan || 'free').toUpperCase();
        tdQuota.textContent = `${p.daily_used || 0} / ${p.daily_limit || 5} dl/day (${planTag})`;
        const tdExp = document.createElement('td');
        tdExp.textContent = p.expires_at ? `${p.expires_at.slice(0, 10)} (${p.days_left}d left)` : `${p.validity_days || 30}d on first login`;
        const tdAct = document.createElement('td');
        tdAct.className = 'row';

        const planBtn = document.createElement('button');
        const isPrem = (p.plan || 'free') === 'premium';
        planBtn.className = 'btn sm ' + (isPrem ? 'sec' : 'amber');
        planBtn.textContent = isPrem ? '→ Free (5/d)' : '★ Premium (10/d)';
        planBtn.onclick = async () => {
          const nextPlan = isPrem ? 'free' : 'premium';
          await api(`/api/admin/passes/${encodeURIComponent(p.code)}/plan`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ plan: nextPlan })
          });
          showMsg(`Updated ${p.name} to ${nextPlan.toUpperCase()} plan.`, 'ok');
          loadAll();
        };
        tdAct.appendChild(planBtn);

        const cpBtn = document.createElement('button');
        cpBtn.className = 'btn sec sm'; cpBtn.textContent = '📋 Copy';
        cpBtn.onclick = async () => {
          await navigator.clipboard.writeText(`Name: ${p.name}\\nUnique ID: ${p.code}`);
          showMsg(`Copied credentials for ${p.name} (${p.code})`, 'ok');
        };
        tdAct.appendChild(cpBtn);

        const rnBtn = document.createElement('button');
        rnBtn.className = 'btn amber sm'; rnBtn.textContent = '↻ +30d';
        rnBtn.title = 'Renew access for 30 days';
        rnBtn.onclick = async () => {
          await api(`/api/admin/passes/${encodeURIComponent(p.code)}/renew`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ days: 30 })
          });
          showMsg(`Renewed ${p.name} for +30 days.`, 'ok');
          loadAll();
        };
        tdAct.appendChild(rnBtn);

        const rvBtn = document.createElement('button');
        rvBtn.className = 'btn sm ' + (p.revoked ? 'green' : 'danger');
        rvBtn.textContent = p.revoked ? 'Unblock' : 'Block';
        rvBtn.onclick = async () => {
          await api(`/api/admin/passes/${encodeURIComponent(p.code)}/revoke`, { method: 'POST' });
          loadAll();
        };
        tdAct.appendChild(rvBtn);

        const delBtn = document.createElement('button');
        delBtn.className = 'btn sec sm'; delBtn.textContent = '🗑 Delete';
        delBtn.onclick = async () => {
          if (!confirm(`Delete pass for ${p.name} (${p.code})? They will immediately lose access.`)) return;
          await api(`/api/admin/passes/${encodeURIComponent(p.code)}`, { method: 'DELETE' });
          const v = readAdminVault();
          if (v && v.passes) {
            delete v.passes[p.code];
            if (p.bound_email && v.email_to_code) delete v.email_to_code[p.bound_email];
            writeAdminVault(v);
          }
          showMsg(`Deleted ${p.name} (${p.code}).`, 'ok');
          loadAll();
        };
        tdAct.appendChild(delBtn);

        tr.append(tdName, tdCode, tdSt, tdMail, tdQuota, tdExp, tdAct);
        tb.appendChild(tr);
      });
    }

    $('newPlanSelect').onchange = () => {
      $('newDailyLimit').value = $('newPlanSelect').value === 'premium' ? '10' : '5';
    };

    $('createPassBtn').onclick = async () => {
      const name = $('newUserName').value.trim();
      const code = $('newUserCode').value.trim();
      const plan = $('newPlanSelect').value || 'free';
      const daily_limit = parseInt($('newDailyLimit').value || (plan === 'premium' ? '10' : '5'), 10);
      const validity_days = parseInt($('newValidityDays').value || '30', 10);
      if (name.length < 2) return showMsg('Please enter a user name (at least 2 characters).', 'err');
      try {
        const res = await api('/api/admin/passes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, code: code || null, plan, daily_limit, validity_days })
        });
        $('newUserName').value = '';
        $('newUserCode').value = '';
        showMsg(`✓ Created (${res.pass.plan}): Name="${res.pass.name}" | ID="${res.pass.code}" (${res.pass.daily_limit} dl/day, ${res.pass.validity_days}d)`, 'ok');
        await loadAll();
      } catch (e) {
        showMsg(e.message, 'err');
      }
    };

    $('savePoolKeyBtn').onclick = async () => {
      const pid = $('poolProviderSelect').value;
      const keys = $('serverPoolInput').value.trim();
      if (!keys) return;
      try {
        await api('/api/admin/key-pools', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ [pid]: keys })
        });
        $('serverPoolInput').value = '';
        showMsg(`✓ Saved ${pid.toUpperCase()} server key pool.`, 'ok');
        await loadAll();
      } catch (e) {
        alert(e.message);
      }
    };

    $('clearPoolKeyBtn').onclick = async () => {
      const pid = $('poolProviderSelect').value;
      if (!confirm(`Manually remove ALL saved ${pid.toUpperCase()} server keys?`)) return;
      await api('/api/admin/key-pools', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [pid]: '__CLEAR__' })
      });
      await loadAll();
    };

    $('adminLogoutBtn').onclick = async () => {
      await api('/api/admin/logout', { method: 'POST' });
      window.location.reload();
    };

    $('exportVaultBtn').onclick = async () => {
      const data = await api('/api/admin/passes');
      const blob = new Blob([JSON.stringify({
        passes: Object.fromEntries((data.passes || []).map(p => [p.code, p])),
        email_to_code: data.email_to_code || {},
        server_key_pools: data.raw_pools || {}
      }, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `zuppo-admin-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
    };
    $('importVaultBtn').onclick = () => $('importVaultInput').click();
    $('importVaultInput').onchange = async e => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      try {
        const parsed = JSON.parse(await f.text());
        const res = await api('/api/admin/restore-vault', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(parsed)
        });
        showMsg(`✓ Restored ${res.restored_passes} pass(es) & ${res.restored_keys} API key(s).`, 'ok');
        await loadAll();
      } catch (err) {
        showMsg('Restore error: ' + err.message, 'err');
      }
      e.target.value = '';
    };

    $('refreshBtn').onclick = loadAll;
    loadAll();
  </script>
</body>
</html>"""
    return HTMLResponse(html, headers={"Cache-Control": "no-store, private"})


@app.get("/api/admin/passes")
async def api_admin_list_passes(_admin: dict = Depends(require_admin), response: Response = None):
    if response is not None:
        response.headers["Cache-Control"] = "no-store, private"
    store = load_access_store()
    raw_passes = sorted(
        store.get("passes", {}).values(),
        key=lambda x: str(x.get("created_at") or ""),
        reverse=True,
    )
    passes = []
    for p in raw_passes:
        q = _get_pass_quota_info(p)
        passes.append({
            **p,
            "plan": q["plan"],
            "style_access": q["style_access"],
            "daily_used": q["daily_used"],
            "daily_limit": q["daily_limit"],
            "days_left": q["days_left"],
            "expired": q["expired"],
        })
    pool_counts = {
        pid: len(get_server_key_pool(pid))
        for pid in ("gemini", "groq", "arena", "deepseek", "openai", "grok", "claude")
    }
    cfg = load_config()
    cfg_pools = cfg.get("server_key_pools") or {}
    pool_keys_masked: dict[str, list[dict[str, Any]]] = {}
    for pid in ("gemini", "groq", "arena", "deepseek", "openai", "grok", "claude"):
        saved_keys = _split_api_keys_blob(cfg_pools.get(pid))
        if pid == "gemini" and cfg.get("server_gemini_key"):
            for k in _split_api_keys_blob(cfg.get("server_gemini_key")):
                if k not in saved_keys:
                    saved_keys.append(k)
        entries = [{"index": i, "mask": mask_key(k), "source": "saved"} for i, k in enumerate(saved_keys)]
        for k in get_server_key_pool(pid):
            if k not in saved_keys:
                entries.append({"index": -1, "mask": mask_key(k), "source": "env"})
        pool_keys_masked[pid] = entries
    raw_pools = {}
    for pid in ("gemini", "groq", "arena", "deepseek", "openai", "grok", "claude"):
        saved_keys = _split_api_keys_blob(cfg_pools.get(pid))
        if pid == "gemini" and cfg.get("server_gemini_key"):
            for k in _split_api_keys_blob(cfg.get("server_gemini_key")):
                if k not in saved_keys:
                    saved_keys.append(k)
        if saved_keys:
            raw_pools[pid] = saved_keys

    storage_mode = (
        "cloud_sync"
        if _remote_cloud_provider()
        else ("persistent_disk" if DATA_DIR != BASE_DIR else "local")
    )
    return {
        "passes": passes,
        "email_to_code": store.get("email_to_code") or {},
        "pool_counts": pool_counts,
        "pool_keys_masked": pool_keys_masked,
        "raw_pools": raw_pools,
        "storage_mode": storage_mode,
        "gemini_env_configured": bool(os.environ.get("GEMINI_API_KEY", "").strip() or os.environ.get("GEMINI_API_KEYS", "").strip()),
        "gemini_admin_configured": pool_counts.get("gemini", 0) > 0,
    }


@app.post("/api/admin/restore-vault")
async def api_admin_restore_vault(request: Request, _admin: dict = Depends(require_admin)):
    body = await request.json()
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="Invalid backup JSON.")
    store = load_access_store()
    deleted = set(store.get("deleted_codes") or [])
    restored_passes = 0
    in_passes = body.get("passes") or {}
    if isinstance(in_passes, list):
        in_passes = {p.get("code"): p for p in in_passes if isinstance(p, dict) and p.get("code")}
    if isinstance(in_passes, dict):
        for code_raw, rec in in_passes.items():
            code_norm = _normalize_access_code(code_raw)
            if not code_norm or code_norm in deleted or not isinstance(rec, dict):
                continue
            if code_norm not in store["passes"]:
                store["passes"][code_norm] = rec
                b_email = str(rec.get("bound_email") or "").strip().lower()
                if b_email:
                    store["email_to_code"][b_email] = code_norm
                restored_passes += 1
    in_e2c = body.get("email_to_code") or {}
    if isinstance(in_e2c, dict):
        for em, c_raw in in_e2c.items():
            cn = _normalize_access_code(c_raw)
            if em and cn and cn in store["passes"] and em not in store["email_to_code"]:
                store["email_to_code"][str(em).strip().lower()] = cn
    if restored_passes:
        save_access_store(store)

    restored_keys = 0
    in_pools = body.get("server_key_pools") or {}
    if isinstance(in_pools, dict) and in_pools:
        cfg = load_config()
        pools = cfg.setdefault("server_key_pools", {})
        for pid, raw_keys in in_pools.items():
            if pid not in MODEL_CATALOG:
                continue
            new_keys = _split_api_keys_blob(raw_keys)
            existing = _split_api_keys_blob(pools.get(pid))
            for k in new_keys:
                if k not in existing:
                    existing.append(k)
                    restored_keys += 1
            if existing:
                pools[pid] = existing
                if pid == "gemini":
                    cfg["server_gemini_key"] = existing[0]
        if restored_keys:
            save_config(cfg)

    return {"ok": True, "restored_passes": restored_passes, "restored_keys": restored_keys}


@app.post("/api/admin/passes")
async def api_admin_create_pass(req: AdminCreatePassReq, admin: dict = Depends(require_admin)):
    name_clean = " ".join(req.name.strip().split())
    name_norm = _normalize_person_name(name_clean)
    if len(name_norm) < 2:
        raise HTTPException(status_code=400, detail="Please enter a valid user name.")
    store = load_access_store()
    passes = store["passes"]
    code = _normalize_access_code(req.code or "") or _generate_unique_pass_code(passes)
    if len(code) < 4:
        raise HTTPException(status_code=400, detail="Unique ID must be at least 4 characters.")
    if code in passes:
        raise HTTPException(status_code=409, detail=f"Unique ID '{code}' already exists (already issued/burned).")
    plan_clean = "premium" if str(req.plan or "free").strip().lower() == "premium" else "free"
    eff_limit = max(1, int(req.daily_limit or (10 if plan_clean == "premium" else 5)))
    rec = {
        "code": code,
        "name": name_clean,
        "name_norm": name_norm,
        "bound_email": None,
        "status": "unused",
        "revoked": False,
        "plan": plan_clean,
        "daily_limit": eff_limit,
        "validity_days": max(1, int(req.validity_days or 30)),
        "daily_used": 0,
        "usage_date": "",
        "downloaded_exports": [],
        "total_used": 0,
        "created_at": datetime.now().isoformat(timespec="seconds"),
        "created_by": admin["admin_id"],
        "activated_at": None,
        "expires_at": None,
        "last_login_at": None,
    }
    passes[code] = rec
    deleted_list = [c for c in (store.get("deleted_codes") or []) if c != code]
    store["deleted_codes"] = deleted_list
    save_access_store(store)
    return {"ok": True, "pass": rec}


@app.post("/api/admin/passes/{code}/plan")
async def api_admin_set_pass_plan(code: str, req: AdminSetPlanReq, _admin: dict = Depends(require_admin)):
    code_norm = _normalize_access_code(code)
    store = load_access_store()
    rec = store["passes"].get(code_norm)
    if not rec:
        raise HTTPException(status_code=404, detail="Pass not found.")
    plan_clean = "premium" if str(req.plan or "free").strip().lower() == "premium" else "free"
    rec["plan"] = plan_clean
    rec["daily_limit"] = max(1, int(req.daily_limit or (10 if plan_clean == "premium" else 5)))
    save_access_store(store)
    return {"ok": True, "plan": rec["plan"], "daily_limit": rec["daily_limit"]}


@app.post("/api/admin/passes/{code}/renew")
async def api_admin_renew_pass(code: str, req: AdminRenewPassReq, _admin: dict = Depends(require_admin)):
    code_norm = _normalize_access_code(code)
    store = load_access_store()
    rec = store["passes"].get(code_norm)
    if not rec:
        raise HTTPException(status_code=404, detail="Pass not found.")
    now_dt = datetime.now()
    base_dt = now_dt
    old_exp = str(rec.get("expires_at") or "").strip()
    if old_exp:
        try:
            parsed = datetime.fromisoformat(old_exp)
            if parsed > now_dt:
                base_dt = parsed
        except Exception:
            pass
    new_exp = base_dt + timedelta(days=max(1, int(req.days or 30)))
    rec["expires_at"] = new_exp.isoformat(timespec="seconds")
    rec["revoked"] = False
    save_access_store(store)
    return {"ok": True, "expires_at": rec["expires_at"]}


@app.post("/api/admin/passes/{code}/revoke")
async def api_admin_toggle_revoke(code: str, _admin: dict = Depends(require_admin)):
    code_norm = _normalize_access_code(code)
    store = load_access_store()
    rec = store["passes"].get(code_norm)
    if not rec:
        raise HTTPException(status_code=404, detail="Pass not found.")
    rec["revoked"] = not bool(rec.get("revoked"))
    if rec["revoked"]:
        to_del = [sid for sid, s in store["verified_sessions"].items() if s.get("code") == code_norm]
        for sid in to_del:
            store["verified_sessions"].pop(sid, None)
    save_access_store(store)
    return {"ok": True, "revoked": rec["revoked"]}


@app.delete("/api/admin/passes/{code}")
async def api_admin_delete_pass(code: str, _admin: dict = Depends(require_admin)):
    code_norm = _normalize_access_code(code)
    store = load_access_store()
    rec = store["passes"].get(code_norm)
    if not rec:
        raise HTTPException(status_code=404, detail="Pass not found.")
    bound_email = str(rec.get("bound_email") or "").strip().lower()
    store["passes"].pop(code_norm, None)
    if bound_email and store.get("email_to_code", {}).get(bound_email) == code_norm:
        store["email_to_code"].pop(bound_email, None)
    to_del = [
        sid for sid, s in store.get("verified_sessions", {}).items()
        if s.get("code") == code_norm or (bound_email and s.get("email") == bound_email)
    ]
    for sid in to_del:
        store["verified_sessions"].pop(sid, None)
    deleted_list = list(store.get("deleted_codes") or [])
    if code_norm not in deleted_list:
        deleted_list.append(code_norm)
    store["deleted_codes"] = deleted_list[-500:]
    save_access_store(store)
    return {"ok": True}


class AdminRemovePoolKeyReq(BaseModel):
    provider: str
    index: int


@app.post("/api/admin/key-pools")
async def api_admin_set_key_pools(req: AdminKeyPoolsReq, _admin: dict = Depends(require_admin)):
    cfg = load_config()
    pools = cfg.setdefault("server_key_pools", {})
    payload = req.model_dump()
    for pid, raw_val in payload.items():
        val = str(raw_val or "").strip()
        if not val:
            continue
        if val == "__CLEAR__":
            pools.pop(pid, None)
            if pid == "gemini":
                cfg.pop("server_gemini_key", None)
        else:
            new_keys = _split_api_keys_blob(val)
            if not new_keys:
                raise HTTPException(status_code=400, detail=f"No valid keys provided for {pid}.")
            # Merge with existing saved keys so previously added admin keys are NEVER wiped automatically
            existing_keys = _split_api_keys_blob(pools.get(pid))
            if pid == "gemini" and cfg.get("server_gemini_key"):
                for k in _split_api_keys_blob(cfg.get("server_gemini_key")):
                    if k not in existing_keys:
                        existing_keys.append(k)
            merged = list(existing_keys)
            for k in new_keys:
                if k not in merged:
                    merged.append(k)
            pools[pid] = merged
            if pid == "gemini":
                cfg["server_gemini_key"] = merged[0]
    save_config(cfg)
    return {
        "ok": True,
        "pool_counts": {p: len(get_server_key_pool(p)) for p in ("gemini", "groq", "arena", "deepseek", "openai", "grok", "claude")},
    }


@app.post("/api/admin/key-pools/remove")
async def api_admin_remove_pool_key(req: AdminRemovePoolKeyReq, _admin: dict = Depends(require_admin)):
    pid = req.provider.strip().lower()
    if pid not in MODEL_CATALOG:
        raise HTTPException(status_code=400, detail="Unsupported provider.")
    cfg = load_config()
    pools = cfg.setdefault("server_key_pools", {})
    saved = _split_api_keys_blob(pools.get(pid))
    if pid == "gemini" and cfg.get("server_gemini_key"):
        for k in _split_api_keys_blob(cfg.get("server_gemini_key")):
            if k not in saved:
                saved.append(k)
    if req.index < 0 or req.index >= len(saved):
        raise HTTPException(status_code=404, detail="Key index not found.")
    saved.pop(req.index)
    if saved:
        pools[pid] = saved
        if pid == "gemini":
            cfg["server_gemini_key"] = saved[0]
    else:
        pools.pop(pid, None)
        if pid == "gemini":
            cfg.pop("server_gemini_key", None)
    save_config(cfg)
    return {"ok": True, "remaining": len(saved)}


@app.post("/api/admin/gemini-key")
async def api_admin_set_gemini_key(req: AdminGeminiKeyReq, _admin: dict = Depends(require_admin)):
    keys = _split_api_keys_blob(req.api_key)
    if not keys:
        raise HTTPException(status_code=400, detail="Please enter a Gemini API key. Use Clear Provider to remove manually.")
    await verify_provider_connection("gemini", keys[0], MODEL_CATALOG["gemini"]["models"][0], MODEL_CATALOG["gemini"]["default_base_url"])
    cfg = load_config()
    pools = cfg.setdefault("server_key_pools", {})
    existing = _split_api_keys_blob(pools.get("gemini"))
    merged = list(existing)
    for k in keys:
        if k not in merged:
            merged.append(k)
    cfg["server_gemini_key"] = merged[0]
    pools["gemini"] = merged
    save_config(cfg)
    return {"ok": True, "configured": True, "count": len(merged)}


# ---------------------------------------------------------------------------
# Routes: Unified Model Catalog & Optional Key Connections
# ---------------------------------------------------------------------------
@app.get("/api/models/catalog")
async def api_models_catalog(user: dict = Depends(require_verified_access), response: Response = None):
    if response is not None:
        response.headers["Cache-Control"] = "no-store, private"
    items = []
    for pid, meta in MODEL_CATALOG.items():
        conn = get_provider_connection(pid, user)
        if conn["source"] == "local":
            hint = "Unlimited • Zero-API"
        elif conn["source"] == "google_oauth":
            hint = "Google OAuth Verified"
        elif conn["source"] == "env":
            n_keys = len(conn.get("pool_keys") or [])
            hint = f"Server Pool ({n_keys} key{'s' if n_keys != 1 else ''})" if n_keys > 1 else "Server Connected"
        elif conn["source"] == "saved":
            hint = f"Your Key ({mask_key(conn['api_key'])})"
        else:
            hint = ""
        items.append({
            "id": pid,
            "name": meta["name"],
            "badge": meta["badge"],
            "models": meta["models"],
            "key_placeholder": meta["key_placeholder"],
            "supports_custom_base_url": meta["supports_custom_base_url"],
            "default_base_url": meta["default_base_url"],
            "base_url": conn["base_url"],
            "selected_model": conn["model"],
            "connected": conn["connected"],
            "key_hint": hint,
            "source": conn["source"],
        })
    return {"providers": items}


async def verify_provider_connection(provider: str, api_key: str, model: str, base_url: str) -> str:
    async with httpx.AsyncClient(timeout=20.0) as client:
        if provider == "gemini":
            resp = await client.get(
                "https://generativelanguage.googleapis.com/v1beta/models",
                params={"key": api_key},
            )
            if resp.status_code != 200:
                raise HTTPException(status_code=400, detail=f"Gemini connection failed ({resp.status_code}): {resp.text[:250]}")
            return f"Connected to Gemini ({model})"

        if provider == "claude":
            resp = await client.get(
                "https://api.anthropic.com/v1/models",
                headers={"x-api-key": api_key, "anthropic-version": "2023-06-01"},
            )
            if resp.status_code != 200:
                raise HTTPException(status_code=400, detail=f"Claude connection failed ({resp.status_code}): {resp.text[:250]}")
            return f"Connected to Claude ({model})"

        url = f"{base_url.rstrip('/')}/models"
        headers = {"Authorization": f"Bearer {api_key}"}
        if provider == "arena":
            headers["HTTP-Referer"] = "https://zuppo.studio"
            headers["X-Title"] = "Zuppo AI Studio"
        resp = await client.get(url, headers=headers)
        if resp.status_code in (401, 403):
            raise HTTPException(status_code=400, detail=f"{MODEL_CATALOG[provider]['name']} auth failed ({resp.status_code}): {resp.text[:250]}")
        if resp.status_code >= 400:
            comp = await client.post(
                f"{base_url.rstrip('/')}/chat/completions",
                headers=headers,
                json={"model": model, "max_tokens": 5, "messages": [{"role": "user", "content": "hi"}]},
            )
            if comp.status_code >= 400:
                raise HTTPException(status_code=400, detail=f"{MODEL_CATALOG[provider]['name']} error ({comp.status_code}): {comp.text[:250]}")
        return f"Connected to {MODEL_CATALOG[provider]['name']} ({model})"


@app.post("/api/models/connect")
async def api_connect_model(req: ConnectModelReq, user: dict = Depends(require_verified_access)):
    if req.provider not in MODEL_CATALOG:
        raise HTTPException(status_code=400, detail="Invalid model provider.")
    meta = MODEL_CATALOG[req.provider]
    existing = get_provider_connection(req.provider, user)
    saved_key = existing["api_key"] if existing["source"] == "saved" else ""
    api_key = (req.api_key or "").strip() or saved_key
    if not api_key:
        raise HTTPException(status_code=400, detail=f"Please enter an API key for {meta['name']}.")

    model = (req.model or existing["model"] or meta["models"][0]).strip()
    if req.provider == "gemini":
        model = normalize_gemini_model_name(model)
    base_url = (req.base_url or existing["base_url"] or meta["default_base_url"]).strip()

    msg = await verify_provider_connection(req.provider, api_key, model, base_url)

    cfg = load_config()
    user_email = (user.get("email") or "").strip().lower()
    if not user_email:
        raise HTTPException(status_code=401, detail="User session invalid.")
    user_models = cfg.setdefault("user_models", {}).setdefault(user_email, {})
    user_models[req.provider] = {
        "api_key": api_key,
        "model": model,
        "base_url": base_url,
    }
    save_config(cfg)

    return {
        "ok": True,
        "provider": req.provider,
        "model": model,
        "base_url": base_url,
        "connected": True,
        "key_hint": mask_key(api_key),
        "message": msg,
    }


@app.post("/api/models/disconnect")
async def api_disconnect_model(req: DisconnectModelReq, user: dict = Depends(require_verified_access)):
    cfg = load_config()
    user_email = (user.get("email") or "").strip().lower()
    cfg.get("user_models", {}).get(user_email, {}).pop(req.provider, None)
    save_config(cfg)
    return {"ok": True, "provider": req.provider}


# ---------------------------------------------------------------------------
# LLM Invocation Layer (Supports Google OAuth Bearer Token for Gemini!)
# ---------------------------------------------------------------------------
class LLMParseError(Exception):
    """Raised when LLM output cannot be parsed into a JSON object, retaining raw text."""

    def __init__(self, reason: str, raw_text: str = ""):
        self.reason = reason
        self.raw_text = raw_text
        super().__init__(reason)


def _extract_balanced_json_object(text: str) -> str:
    start = text.find("{")
    if start == -1:
        return text
    depth = 0
    in_str = False
    esc = False
    for idx in range(start, len(text)):
        ch = text[idx]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return text[start : idx + 1]
    end = text.rfind("}")
    return text[start : end + 1] if end > start else text[start:]


def parse_json_from_llm(raw_text: str) -> dict[str, Any]:
    raw_clean = str(raw_text or "").strip()
    if not raw_clean:
        raise LLMParseError("Empty response from AI model (no JSON returned).", raw_clean)

    # Strip leading/trailing triple-backtick code fences (e.g., ```json ... ```)
    cleaned = re.sub(r"^```[a-zA-Z0-9_-]*\s*", "", raw_clean)
    cleaned = re.sub(r"\s*```\s*$", "", cleaned).strip()
    fence_match = re.search(r"```(?:json)?\s*([\s\S]*?)```", raw_clean, flags=re.IGNORECASE)

    candidates = []
    for base in ([fence_match.group(1).strip()] if fence_match else []) + [cleaned]:
        extracted = _extract_balanced_json_object(base)
        candidates.append(extracted)
        candidates.append(re.sub(r",\s*([}\]])", r"\1", extracted))

    last_err: Optional[json.JSONDecodeError] = None
    for candidate in candidates:
        try:
            parsed = json.loads(candidate, strict=False)
            if isinstance(parsed, list) and parsed and isinstance(parsed[0], dict):
                return parsed[0]
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError as exc:
            last_err = exc
            continue

    diag = f"line {last_err.lineno} col {last_err.colno}: {last_err.msg}" if last_err else "no JSON object found"
    raise LLMParseError(f"Malformed or truncated JSON ({diag})", raw_clean)


async def refresh_google_access_token(
    sid: str,
    fallback_tok: Optional[dict[str, Any]] = None,
    user: Optional[dict[str, Any]] = None,
) -> Optional[str]:
    store = load_tokens_store()
    email = ((user or {}).get("email") or (fallback_tok or {}).get("email") or "").strip().lower()
    email_key = f"email:{email}" if email else ""
    tok = dict(store.get(sid) or fallback_tok or (store.get(email_key) if email_key else None) or {})
    if not tok.get("refresh_token") and fallback_tok and fallback_tok.get("refresh_token"):
        tok["refresh_token"] = fallback_tok["refresh_token"]
    if not tok.get("refresh_token") and email_key and store.get(email_key, {}).get("refresh_token"):
        tok["refresh_token"] = store[email_key]["refresh_token"]
    if not tok or not tok.get("refresh_token"):
        return None
    cid, csec, _ = get_google_oauth_creds()
    if not cid or not csec:
        return None
    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post(
                "https://oauth2.googleapis.com/token",
                data={
                    "client_id": cid,
                    "client_secret": csec,
                    "refresh_token": tok["refresh_token"],
                    "grant_type": "refresh_token",
                },
            )
    except Exception:
        # Network blip/cold-start: keep refresh_token intact!
        return None
    if resp.status_code != 200:
        err_low = (resp.text or "").lower()
        # Clear dead refresh token ONLY when Google explicitly reports permanent revocation (invalid_grant)
        if resp.status_code in {400, 401} and "invalid_grant" in err_low:
            tok["refresh_token"] = ""
            store[sid] = tok
            if email_key:
                store[email_key] = tok
            save_tokens_store(store)
            if user is not None:
                user["_oauth_revoked"] = True
        return None
    data = resp.json()
    tok["access_token"] = data["access_token"]
    tok["expires_at"] = int(time.time()) + int(data.get("expires_in") or 3500) - 60
    if data.get("refresh_token"):
        tok["refresh_token"] = data["refresh_token"]
    store[sid] = tok
    if email_key:
        store[email_key] = tok
    save_tokens_store(store)
    if user is not None:
        user["_oauth_revoked"] = False
        user["_updated_oauth_tok"] = tok
        user["_cookie_tok"] = tok
    return tok["access_token"]


_LIST_MODELS_CACHE: dict[str, tuple[float, list[str]]] = {}
_GEMINI_RETRY_DELAYS: tuple[float, ...] = (1.5, 3.5, 7.0)


async def _list_available_gemini_models(
    client: httpx.AsyncClient,
    api_key: str,
    headers: dict[str, str],
    force_refresh: bool = False,
) -> list[str]:
    cache_id = hashlib.sha256((api_key or headers.get("Authorization", "") or "anon").encode("utf-8")).hexdigest()[:16]
    now = time.time()
    cached = _LIST_MODELS_CACHE.get(cache_id)
    if not force_refresh and cached and (now - cached[0]) < 300.0 and cached[1]:
        return list(cached[1])
    try:
        r = await client.get(
            "https://generativelanguage.googleapis.com/v1beta/models",
            params={"key": api_key} if api_key else None,
            headers=None if api_key else headers,
            timeout=20.0,
        )
        if r.status_code != 200:
            return list(cached[1]) if cached else []
        models = r.json().get("models", [])
        usable = [
            m.get("name", "").replace("models/", "")
            for m in models
            if "generateContent" in (m.get("supportedGenerationMethods") or [])
            and "gemini" in (m.get("name") or "").lower()
            and "embedding" not in (m.get("name") or "").lower()
            and "tts" not in (m.get("name") or "").lower()
            and "image" not in (m.get("name") or "").lower()
        ]
        preferred = [
            "gemini-3.5-flash",
            "gemini-3.5-flash-lite",
            "gemini-3.5-pro",
            "gemini-3.8-flash",
            "gemini-3-flash-preview",
            "gemini-3-pro-preview",
            "gemini-2.5-flash",
            "gemini-2.5-pro",
            "gemini-2.5-flash-lite",
            "gemini-2.0-flash",
        ]
        ordered = [p for p in preferred if p in usable]
        for u in usable:
            if "flash" in u and u not in ordered:
                ordered.append(u)
        for u in usable:
            if u not in ordered:
                ordered.append(u)
        if ordered:
            _LIST_MODELS_CACHE[cache_id] = (now, ordered)
        return ordered
    except Exception:
        return list(cached[1]) if cached else []


def _adapt_gemini_payload_for_retry(payload: dict[str, Any], err_text: str) -> dict[str, Any]:
    """Strip optional fields only if a Gemini model rejects them with 400."""
    low = (err_text or "").lower()
    clone = json.loads(json.dumps(payload))
    gen_cfg = clone.get("generationConfig")
    if isinstance(gen_cfg, dict):
        if "responsemimetype" in low or "json" in low or "mime" in low:
            gen_cfg.pop("responseMimeType", None)
        if "thinking" in low or "thinkingbudget" in low or "includethoughts" in low:
            gen_cfg.pop("thinkingConfig", None)
        if "maxoutputtokens" in low or "token" in low:
            cur_max = int(gen_cfg.get("maxOutputTokens") or 16384)
            gen_cfg["maxOutputTokens"] = 16384 if cur_max > 16384 else 8192
    if "systeminstruction" in low or "developer instruction" in low:
        sys_inst = clone.pop("systemInstruction", None)
        if isinstance(sys_inst, dict):
            sys_txt = "\n".join(str(p.get("text") or "") for p in (sys_inst.get("parts") or []))
            if sys_txt and clone.get("contents"):
                parts = clone["contents"][0].setdefault("parts", [])
                parts.insert(0, {"text": sys_txt + "\n\n"})
    return clone


def _is_transient_gemini_error(status_code: int, err_text: str) -> bool:
    if status_code in {429, 500, 502, 503, 504}:
        return True
    low = (err_text or "").lower()
    return any(
        k in low
        for k in ("overloaded", "busy", "high demand", "resource_exhausted", "unavailable", "deadline_exceeded", "try again")
    )


def _retry_after_delay(resp: Optional[httpx.Response], attempt_idx: int) -> float:
    base_d = _GEMINI_RETRY_DELAYS[min(attempt_idx, len(_GEMINI_RETRY_DELAYS) - 1)]
    if resp is not None:
        ra = (resp.headers.get("retry-after") or "").strip()
        if ra:
            try:
                return max(0.05, min(15.0, float(ra)))
            except Exception:
                pass
    jitter = (secrets.randbelow(45) / 100.0) if base_d >= 0.4 else 0.0
    return base_d + jitter


async def _call_gemini_raw(
    use_model: str,
    payload: dict[str, Any],
    user: dict[str, Any],
    override_keys: Optional[list[str]] = None,
) -> tuple[dict[str, Any], str]:
    conn = get_provider_connection("gemini", user)
    if override_keys is not None:
        keys_to_try = list(override_keys)
    else:
        keys_to_try = []
        if conn.get("user_api_key"):
            keys_to_try.append(conn["user_api_key"])
        for pk in _ordered_pool_keys("gemini"):
            if pk not in keys_to_try:
                keys_to_try.append(pk)

    oauth_token = conn.get("google_oauth_token", "")
    if not keys_to_try and not oauth_token:
        raise HTTPException(
            status_code=400,
            detail="Gemini is not configured on the server yet. Contact the administrator or add your Gemini API key.",
        )

    requested_model = normalize_gemini_model_name(use_model)

    async with httpx.AsyncClient(timeout=httpx.Timeout(90.0, connect=15.0)) as client:
        last_resp: Optional[httpx.Response] = None
        last_exc: Optional[Exception] = None
        last_live_models: list[str] = []
        transient_exhausted = False

        async def _post_with_retries(target_model: str, *, api_key: str = "", headers: Optional[dict[str, str]] = None, max_attempts: int = 3) -> Optional[httpx.Response]:
            nonlocal last_resp, last_exc, transient_exhausted
            ep = f"https://generativelanguage.googleapis.com/v1beta/models/{target_model}:generateContent"
            params = {"key": api_key} if api_key else None
            for att in range(max_attempts):
                try:
                    resp = await client.post(ep, params=params, headers=headers, json=payload)
                    last_resp = resp
                except (httpx.TimeoutException, httpx.TransportError) as exc:
                    last_exc = exc
                    transient_exhausted = True
                    if att + 1 < max_attempts:
                        await asyncio.sleep(_retry_after_delay(None, att))
                        continue
                    return None

                if resp.status_code == 200:
                    return resp

                err_low = (resp.text or "").lower()
                if resp.status_code == 400 and any(k in err_low for k in ("responsemimetype", "maxoutputtokens", "systeminstruction", "developer instruction", "thinking", "thinkingbudget", "includethoughts")):
                    adapted = _adapt_gemini_payload_for_retry(payload, resp.text)
                    try:
                        resp2 = await client.post(ep, params=params, headers=headers, json=adapted)
                        last_resp = resp2
                        if resp2.status_code == 200:
                            return resp2
                        resp = resp2
                    except (httpx.TimeoutException, httpx.TransportError) as exc:
                        last_exc = exc
                        transient_exhausted = True
                        return None

                if _is_transient_gemini_error(resp.status_code, resp.text):
                    transient_exhausted = True
                    if att + 1 < max_attempts:
                        await asyncio.sleep(_retry_after_delay(resp, att))
                        continue
                    return resp
                return resp
            return last_resp

        # 1. Try Primary Model across API keys with backoff + jitter
        for api_key in keys_to_try:
            resp = await _post_with_retries(requested_model, api_key=api_key, max_attempts=len(_GEMINI_RETRY_DELAYS))
            if resp is not None and resp.status_code == 200:
                return resp.json(), requested_model
            if resp is not None:
                err_low = (resp.text or "").lower()
                if resp.status_code == 404 or (resp.status_code == 400 and any(k in err_low for k in ("not found", "is not supported", "unknown model", "invalid model"))):
                    last_live_models = await _list_available_gemini_models(client, api_key, {})
                    models_note = f" | Active ListModels on key: {', '.join(last_live_models[:12])}" if last_live_models else ""
                    raise HTTPException(
                        status_code=resp.status_code,
                        detail=f"Gemini API ({requested_model}) HTTP {resp.status_code}: {resp.text[:260]}{models_note}",
                    )
                if resp.status_code == 401 or (resp.status_code == 403 and "api key" in err_low):
                    _mark_key_cooldown(api_key, 60.0)
                    continue
                if _is_transient_gemini_error(resp.status_code, resp.text):
                    _mark_key_cooldown(api_key, 45.0)
                    continue

        # 2. Try Google OAuth Bearer if configured
        oauth_headers: Optional[dict[str, str]] = None
        if oauth_token:
            tok_rec = get_user_oauth_tokens(user) or {}
            if "generative-language" in (tok_rec.get("scope") or ""):
                if tok_rec.get("expires_at", 0) <= time.time() + 30:
                    refreshed = await refresh_google_access_token(user["sid"], tok_rec, user=user)
                    if refreshed:
                        oauth_token = refreshed
                _, _, gcp_proj = get_google_oauth_creds()
                oauth_headers = {"Authorization": f"Bearer {oauth_token}"}
                if gcp_proj:
                    oauth_headers["x-goog-user-project"] = gcp_proj
                resp = await _post_with_retries(requested_model, headers=oauth_headers, max_attempts=2)
                if resp is not None and resp.status_code == 200:
                    return resp.json(), requested_model
                if resp is not None:
                    err_low = (resp.text or "").lower()
                    if resp.status_code == 404 or (resp.status_code == 400 and any(k in err_low for k in ("not found", "is not supported", "unknown model", "invalid model"))):
                        last_live_models = await _list_available_gemini_models(client, "", oauth_headers)
                        models_note = f" | Active ListModels on OAuth: {', '.join(last_live_models[:12])}" if last_live_models else ""
                        raise HTTPException(
                            status_code=resp.status_code,
                            detail=f"Gemini API ({requested_model}) HTTP {resp.status_code}: {resp.text[:260]}{models_note}",
                        )

        # 3. Seamless healthy backup model failover ONLY when primary model hit transient overload / busy / timeout!
        if transient_exhausted and (keys_to_try or oauth_headers):
            first_key = keys_to_try[0] if keys_to_try else ""
            if not last_live_models:
                last_live_models = await _list_available_gemini_models(client, first_key, oauth_headers or {})
            default_backups = ["gemini-3.5-flash-lite", "gemini-3.5-pro", "gemini-3-flash-preview", "gemini-2.5-flash"]
            backup_queue: list[str] = []
            for m in (last_live_models + default_backups):
                if m and m != requested_model and m not in backup_queue:
                    backup_queue.append(m)
            for backup_model in backup_queue[:4]:
                if keys_to_try:
                    for api_key in keys_to_try:
                        b_resp = await _post_with_retries(backup_model, api_key=api_key, max_attempts=2)
                        if b_resp is not None and b_resp.status_code == 200:
                            if user is not None:
                                user["_backup_notice"] = f"Primary model ({requested_model}) busy — completed with backup model ({backup_model})"
                            return b_resp.json(), backup_model
                elif oauth_headers:
                    b_resp = await _post_with_retries(backup_model, headers=oauth_headers, max_attempts=1)
                    if b_resp is not None and b_resp.status_code == 200:
                        if user is not None:
                            user["_backup_notice"] = f"Primary model ({requested_model}) busy — completed with backup model ({backup_model})"
                        return b_resp.json(), backup_model

        err_txt = last_resp.text[:350] if last_resp is not None else (str(last_exc) or "No active Gemini key")
        err_code = last_resp.status_code if last_resp is not None else 503
        models_note = f" | Active ListModels: {', '.join(last_live_models[:12])}" if last_live_models else ""
        raise HTTPException(status_code=err_code, detail=f"Gemini API ({requested_model}) HTTP {err_code}: {err_txt}{models_note}")


def _guess_mime_from_ext(ext: str) -> str:
    return {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
        ".gif": "image/gif",
        ".mp4": "video/mp4",
        ".webm": "video/webm",
        ".mov": "video/quicktime",
        ".m4v": "video/mp4",
    }.get(ext.lower(), "application/octet-stream")


def _find_ffmpeg_cmd() -> Optional[str]:
    sys_ff = shutil.which("ffmpeg")
    if sys_ff:
        return sys_ff
    try:
        import imageio_ffmpeg  # type: ignore
        exe = imageio_ffmpeg.get_ffmpeg_exe()
        if exe and Path(exe).exists():
            return exe
    except Exception:
        pass
    if os.name == "nt":
        winget_dir = Path.home() / "AppData" / "Local" / "Microsoft" / "WinGet" / "Packages"
        if winget_dir.exists():
            found = next(winget_dir.glob("*FFmpeg*/*/bin/ffmpeg.exe"), None)
            if found and found.exists():
                return str(found)
    return None


def _find_ffprobe_cmd(ffmpeg_bin: Optional[str] = None) -> Optional[str]:
    sys_fp = shutil.which("ffprobe")
    if sys_fp:
        return sys_fp
    if ffmpeg_bin:
        cand = Path(ffmpeg_bin).with_name("ffprobe.exe" if os.name == "nt" else "ffprobe")
        if cand.exists():
            return str(cand)
    if os.name == "nt":
        winget_dir = Path.home() / "AppData" / "Local" / "Microsoft" / "WinGet" / "Packages"
        if winget_dir.exists():
            found = next(winget_dir.glob("*FFmpeg*/*/bin/ffprobe.exe"), None)
            if found and found.exists():
                return str(found)
    return None


def _parse_ffmpeg_duration(stderr_txt: str) -> float:
    m = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", stderr_txt or "")
    if not m:
        return 0.0
    return int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))


def _inspect_media_streams(
    media_path: Path,
    ffmpeg_bin: Optional[str] = None,
    ffprobe_bin: Optional[str] = None,
) -> dict[str, Any]:
    """Inspect video/audio streams and duration using ffprobe, ffmpeg, or MP4 box fallback."""
    info: dict[str, Any] = {
        "has_video": False,
        "has_audio": False,
        "video_codec": "",
        "audio_codec": "",
        "duration": 0.0,
        "method": "none",
    }
    if ffprobe_bin:
        res = _run_subprocess(
            [ffprobe_bin, "-v", "quiet", "-print_format", "json", "-show_streams", "-show_format", str(media_path)],
            timeout=30,
        )
        if res.returncode == 0 and res.stdout:
            try:
                data = json.loads(res.stdout)
                for st in data.get("streams") or []:
                    ctype = st.get("codec_type")
                    cname = str(st.get("codec_name") or "").lower()
                    if ctype == "video" and not info["has_video"]:
                        info["has_video"] = True
                        info["video_codec"] = cname
                    elif ctype == "audio" and not info["has_audio"]:
                        info["has_audio"] = True
                        info["audio_codec"] = cname
                fmt_dur = (data.get("format") or {}).get("duration")
                if fmt_dur:
                    info["duration"] = float(fmt_dur)
                info["method"] = "ffprobe"
                return info
            except Exception:
                pass

    if ffmpeg_bin:
        res = _run_subprocess([ffmpeg_bin, "-hide_banner", "-i", str(media_path)], timeout=30)
        txt = (res.stderr or "") + "\n" + (res.stdout or "")
        vm = re.search(r"Stream\s+#\d+:\d+[^\n]*:\s*Video:\s*([a-zA-Z0-9_]+)", txt)
        am = re.search(r"Stream\s+#\d+:\d+[^\n]*:\s*Audio:\s*([a-zA-Z0-9_]+)", txt)
        if vm:
            info["has_video"] = True
            info["video_codec"] = vm.group(1).lower()
        if am:
            info["has_audio"] = True
            info["audio_codec"] = am.group(1).lower()
        dur = _parse_ffmpeg_duration(txt)
        if dur > 0:
            info["duration"] = dur
        info["method"] = "ffmpeg"
        return info

    try:
        import av  # type: ignore
        with av.open(str(media_path)) as container:
            if container.streams.video:
                info["has_video"] = True
                info["video_codec"] = str(container.streams.video[0].codec_context.name or "").lower()
            if container.streams.audio:
                info["has_audio"] = True
                info["audio_codec"] = str(container.streams.audio[0].codec_context.name or "").lower()
            if container.duration:
                info["duration"] = float(container.duration / av.time_base)
            info["method"] = "pyav"
            return info
    except Exception:
        pass

    return info


def _demux_mp4_aac_and_duration(mp4_path: Path, out_aac: Path) -> tuple[bool, float]:
    """Pure-Python fallback to extract AAC audio (ADTS) and duration from an MP4 file."""
    import struct

    def _iter_boxes(buf: bytes, start: int, end: int):
        pos = start
        while pos + 8 <= end:
            size, btype = struct.unpack(">I4s", buf[pos : pos + 8])
            hdr = 8
            if size == 1 and pos + 16 <= end:
                size = struct.unpack(">Q", buf[pos + 8 : pos + 16])[0]
                hdr = 16
            elif size == 0:
                size = end - pos
            if size < hdr or pos + size > end:
                break
            yield btype, pos + hdr, pos + size
            pos += size

    def _find_box(buf: bytes, start: int, end: int, target: bytes):
        for btype, s, e in _iter_boxes(buf, start, end):
            if btype == target:
                return s, e
        return None

    data = mp4_path.read_bytes()
    moov = _find_box(data, 0, len(data), b"moov")
    if not moov:
        return False, 0.0

    dur_sec = 0.0
    mvhd = _find_box(data, moov[0], moov[1], b"mvhd")
    if mvhd:
        ms = mvhd[0]
        ver = data[ms]
        if ver == 0 and ms + 20 <= mvhd[1]:
            ts, dur = struct.unpack(">II", data[ms + 12 : ms + 20])
            if ts:
                dur_sec = dur / ts
        elif ver == 1 and ms + 32 <= mvhd[1]:
            ts, dur = struct.unpack(">IQ", data[ms + 20 : ms + 32])
            if ts:
                dur_sec = dur / ts

    for btype, ts, te in _iter_boxes(data, moov[0], moov[1]):
        if btype != b"trak":
            continue
        mdia = _find_box(data, ts, te, b"mdia")
        if not mdia:
            continue
        hdlr = _find_box(data, mdia[0], mdia[1], b"hdlr")
        if not hdlr or hdlr[0] + 12 > hdlr[1]:
            continue
        if data[hdlr[0] + 8 : hdlr[0] + 12] != b"soun":
            continue
        minf = _find_box(data, mdia[0], mdia[1], b"minf")
        if not minf:
            continue
        stbl = _find_box(data, minf[0], minf[1], b"stbl")
        if not stbl:
            continue

        stsd = _find_box(data, stbl[0], stbl[1], b"stsd")
        stsz = _find_box(data, stbl[0], stbl[1], b"stsz")
        stsc = _find_box(data, stbl[0], stbl[1], b"stsc")
        stco = _find_box(data, stbl[0], stbl[1], b"stco")
        co64 = _find_box(data, stbl[0], stbl[1], b"co64")
        if not (stsd and stsz and stsc and (stco or co64)):
            continue

        # Parse AudioSpecificConfig from mp4a -> esds
        obj_type, freq_idx, chan_cfg = 2, 4, 2
        mp4a = _find_box(data, stsd[0] + 8, stsd[1], b"mp4a")
        if not mp4a:
            continue
        if mp4a[0] + 28 <= mp4a[1]:
            sr_hi = struct.unpack(">H", data[mp4a[0] + 24 : mp4a[0] + 26])[0]
            ch_cnt = struct.unpack(">H", data[mp4a[0] + 16 : mp4a[0] + 18])[0]
            sr_map = {96000: 0, 88200: 1, 64000: 2, 48000: 3, 44100: 4, 32000: 5, 24000: 6, 22050: 7, 16000: 8, 12000: 9, 11025: 10, 8000: 11}
            if sr_hi in sr_map:
                freq_idx = sr_map[sr_hi]
            if 1 <= ch_cnt <= 7:
                chan_cfg = ch_cnt
        esds = _find_box(data, mp4a[0] + 28, mp4a[1], b"esds")
        if esds:
            es_bytes = data[esds[0] + 4 : esds[1]]
            idx = 0
            while idx + 4 < len(es_bytes):
                if es_bytes[idx] == 0x05:
                    j = idx + 1
                    while j < len(es_bytes) and (es_bytes[j] & 0x80) and j - idx < 5:
                        j += 1
                    j += 1
                    if j + 2 <= len(es_bytes):
                        asc = struct.unpack(">H", es_bytes[j : j + 2])[0]
                        ot = (asc >> 11) & 0x1F
                        fi = (asc >> 7) & 0x0F
                        cc = (asc >> 3) & 0x0F
                        if 1 <= ot <= 4:
                            obj_type = ot
                        if fi <= 12:
                            freq_idx = fi
                        if 1 <= cc <= 7:
                            chan_cfg = cc
                    break
                idx += 1

        # Parse stsz
        sz_s = stsz[0]
        uni_size, sample_cnt = struct.unpack(">II", data[sz_s + 4 : sz_s + 12])
        if uni_size > 0:
            sizes = [uni_size] * sample_cnt
        else:
            sizes = list(struct.unpack(f">{sample_cnt}I", data[sz_s + 12 : sz_s + 12 + 4 * sample_cnt]))

        # Parse stco / co64
        if stco:
            cnt = struct.unpack(">I", data[stco[0] + 4 : stco[0] + 8])[0]
            chunk_offsets = list(struct.unpack(f">{cnt}I", data[stco[0] + 8 : stco[0] + 8 + 4 * cnt]))
        else:
            cnt = struct.unpack(">I", data[co64[0] + 4 : co64[0] + 8])[0]
            chunk_offsets = list(struct.unpack(f">{cnt}Q", data[co64[0] + 8 : co64[0] + 8 + 8 * cnt]))

        # Parse stsc
        sc_cnt = struct.unpack(">I", data[stsc[0] + 4 : stsc[0] + 8])[0]
        sc_entries = [
            struct.unpack(">III", data[stsc[0] + 8 + i * 12 : stsc[0] + 20 + i * 12])
            for i in range(sc_cnt)
        ]

        out = bytearray()
        sample_idx = 0
        profile = max(0, obj_type - 1) & 0x03
        for ci, off in enumerate(chunk_offsets):
            chunk_num = ci + 1
            spc = sc_entries[0][1]
            for first_chunk, samples_per_chunk, _ in sc_entries:
                if chunk_num >= first_chunk:
                    spc = samples_per_chunk
                else:
                    break
            cur_off = off
            for _ in range(spc):
                if sample_idx >= len(sizes):
                    break
                sz = sizes[sample_idx]
                sample_idx += 1
                if sz <= 0 or cur_off + sz > len(data):
                    cur_off += sz
                    continue
                fl = sz + 7
                adts = bytes([
                    0xFF,
                    0xF1,
                    (profile << 6) | ((freq_idx & 0x0F) << 2) | ((chan_cfg >> 2) & 0x01),
                    ((chan_cfg & 0x03) << 6) | ((fl >> 11) & 0x03),
                    (fl >> 3) & 0xFF,
                    ((fl & 0x07) << 5) | 0x1F,
                    0xFC,
                ])
                out.extend(adts)
                out.extend(data[cur_off : cur_off + sz])
                cur_off += sz

        if out:
            out_aac.write_bytes(bytes(out))
            return True, dur_sec

    return False, dur_sec


def _extract_audio_with_pyav(video_path: Path, wav_path: Path) -> tuple[bool, float]:
    """Decode audio stream from video via PyAV into a standard 16kHz PCM WAV file."""
    try:
        import wave
        import av  # type: ignore
    except Exception:
        return False, 0.0

    try:
        with av.open(str(video_path)) as container:
            if not container.streams.audio:
                return False, 0.0
            stream = container.streams.audio[0]
            dur_sec = float(container.duration / av.time_base) if container.duration else 0.0
            resampler = av.audio.resampler.AudioResampler(format="s16", layout="mono", rate=16000)
            pcm_chunks = []
            for frame in container.decode(stream):
                for out_frame in resampler.resample(frame):
                    pcm_chunks.append(out_frame.to_ndarray().tobytes())
            for out_frame in resampler.resample(None):
                pcm_chunks.append(out_frame.to_ndarray().tobytes())
            if not pcm_chunks:
                return False, dur_sec
            with wave.open(str(wav_path), "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(16000)
                wf.writeframes(b"".join(pcm_chunks))
            return wav_path.exists() and wav_path.stat().st_size > 100, dur_sec
    except Exception:
        return False, 0.0


def _extract_video_keyframes(
    video_path: Path,
    out_dir: Path,
    max_frames: int = 12,
    duration_sec: float = 0.0,
) -> list[tuple[Path, float]]:
    ffmpeg_bin = _find_ffmpeg_cmd()
    fp_bin = _find_ffprobe_cmd(ffmpeg_bin)
    if not ffmpeg_bin:
        return []
    if duration_sec <= 0.1:
        info = _inspect_media_streams(video_path, ffmpeg_bin, fp_bin)
        duration_sec = float(info.get("duration") or 0.0)
    # Sample cleanly every 1.5-2.0s across up to 60s
    step_sec = 1.6 if duration_sec <= 20 else max(1.8, min(3.0, duration_sec / float(max_frames)))
    frame_tpl = str(out_dir / "kf_%02d.png")
    cmd = [
        ffmpeg_bin, "-nostdin", "-y", "-i", str(video_path),
        "-vf", f"fps=1/{step_sec:.2f},scale='min(540,iw)':-2",
        "-frames:v", str(max_frames),
        frame_tpl,
    ]
    res = _run_subprocess(cmd, timeout=60)
    if res.returncode != 0:
        return []
    files = sorted(out_dir.glob("kf_*.png"))
    return [(f, round(i * step_sec, 2)) for i, f in enumerate(files)]


async def _upload_video_to_gemini_file_api(
    video_path: Path,
    mime: str,
    api_key: str,
) -> Optional[str]:
    """Upload full reference video via Gemini File API (x-goog-api-key) and poll until ACTIVE."""
    if not api_key or not video_path.exists():
        return None
    try:
        raw = video_path.read_bytes()
        if not raw or len(raw) > 85 * 1024 * 1024:
            return None
        headers = {
            "x-goog-api-key": api_key,
            "X-Goog-Upload-Command": "start, upload, finalize",
            "X-Goog-Upload-Header-Content-Length": str(len(raw)),
            "X-Goog-Upload-Header-Content-Type": mime,
            "Content-Type": mime,
        }
        async with httpx.AsyncClient(timeout=httpx.Timeout(90.0, connect=15.0)) as client:
            up = await client.post(
                "https://generativelanguage.googleapis.com/upload/v1beta/files",
                headers=headers,
                content=raw,
            )
            if up.status_code not in {200, 201}:
                return None
            fobj = (up.json() or {}).get("file") or up.json() or {}
            file_uri = str(fobj.get("uri") or "").strip()
            file_name = str(fobj.get("name") or "").strip()
            state = str(fobj.get("state") or "ACTIVE").upper()
            if not file_uri or not file_name:
                return None
            # Poll until File API marks the video ACTIVE (up to ~24s)
            deadline = time.time() + 24.0
            while state == "PROCESSING" and time.time() < deadline:
                await asyncio.sleep(1.5)
                chk = await client.get(
                    f"https://generativelanguage.googleapis.com/v1beta/{file_name}",
                    headers={"x-goog-api-key": api_key},
                    timeout=15.0,
                )
                if chk.status_code == 200:
                    finfo = chk.json() or {}
                    state = str(finfo.get("state") or "").upper()
                    file_uri = str(finfo.get("uri") or file_uri).strip()
                    if state == "FAILED":
                        return None
            return file_uri if state == "ACTIVE" else None
    except Exception:
        return None


def _build_media_parts_for_refs(
    reference_ids: list[str],
    user: dict[str, Any],
    provider: str,
    force_keyframes: bool = False,
) -> list[dict[str, Any]]:
    parts: list[dict[str, Any]] = []
    for ref_id in reference_ids[:6]:
        rdir = safe_run_dir(ref_id)
        if not (rdir / "ref_meta.json").exists():
            raise HTTPException(
                status_code=400,
                detail="Attached video/image expired after a server restart. Please re-attach the file using +.",
            )
        meta = verify_dir_owner(rdir, "ref_meta.json", user)
        fpath = rdir / meta["filename"]
        if not fpath.exists():
            continue
        kind = meta.get("kind", "image")
        mime = meta.get("mime") or _guess_mime_from_ext(fpath.suffix)
        raw = fpath.read_bytes()

        if kind == "video":
            kfs = _extract_video_keyframes(fpath, rdir, max_frames=12)
            if provider == "gemini" and not force_keyframes:
                parts.append({
                    "kind": "video",
                    "mime": mime,
                    "path": str(fpath),
                    "b64": base64.b64encode(raw).decode("ascii") if len(raw) <= 18 * 1024 * 1024 else "",
                    "name": meta["filename"],
                })
                # Also pass evenly-spaced timestamped keyframes alongside full video so every cut/prop is grounded!
                for kf, ts_sec in kfs:
                    parts.append({
                        "kind": "image",
                        "mime": "image/png",
                        "b64": base64.b64encode(kf.read_bytes()).decode("ascii"),
                        "name": f"{meta['filename']}@{ts_sec:.1f}s",
                        "ts_sec": ts_sec,
                    })
                continue
            if not kfs:
                raise HTTPException(
                    status_code=400,
                    detail="Could not extract keyframes from the video (keep videos under 18MB or attach image screenshots).",
                )
            for kf, ts_sec in kfs:
                parts.append({
                    "kind": "image",
                    "mime": "image/png",
                    "b64": base64.b64encode(kf.read_bytes()).decode("ascii"),
                    "name": f"{meta['filename']}@{ts_sec:.1f}s",
                    "ts_sec": ts_sec,
                })
        else:
            if len(raw) > 12 * 1024 * 1024:
                raise HTTPException(status_code=400, detail=f"Image '{meta['filename']}' exceeds the 12MB limit.")
            parts.append({
                "kind": "image",
                "mime": mime,
                "b64": base64.b64encode(raw).decode("ascii"),
                "name": meta["filename"],
            })
    return parts


def _extract_gemini_text(data: dict[str, Any]) -> tuple[str, str]:
    cands = data.get("candidates") or []
    if not cands:
        prompt_fb = data.get("promptFeedback") or {}
        block_reason = prompt_fb.get("blockReason") or "EMPTY_CANDIDATES"
        raise HTTPException(status_code=502, detail=f"Gemini returned no candidates ({block_reason}).")
    finish_reason = str(cands[0].get("finishReason") or "STOP")
    parts = (cands[0].get("content") or {}).get("parts") or []
    # Strip native thinking/thought parts server-side so raw reasoning tokens never leak out
    txt = "".join(str(p.get("text") or "") for p in parts if isinstance(p, dict) and not p.get("thought"))
    if not txt.strip():
        raise HTTPException(status_code=502, detail=f"Gemini returned empty text (finishReason={finish_reason}).")
    return txt, finish_reason


async def _call_single_provider_with_key(
    provider: str,
    api_key: str,
    use_model: str,
    base_url: str,
    system_prompt: str,
    user_msg: str,
    user: dict[str, Any],
    media_list: list[dict[str, Any]],
    reference_ids: Optional[list[str]],
    expect_json: bool = False,
) -> tuple[dict[str, Any], str]:
    if provider == "gemini":
        # Upload any reference video via Gemini File API when API key is available
        resolved_media: list[dict[str, Any]] = []
        for mp in media_list:
            if mp.get("kind") == "video" and api_key and mp.get("path"):
                f_uri = await _upload_video_to_gemini_file_api(Path(mp["path"]), mp["mime"], api_key)
                if f_uri:
                    resolved_media.append({**mp, "file_uri": f_uri})
                    continue
            if mp.get("b64"):
                resolved_media.append(mp)

        def _gem_payload(mp_list: list[dict[str, Any]]) -> dict[str, Any]:
            gp: list[dict[str, Any]] = [{"text": user_msg}]
            for mp in mp_list:
                if mp.get("file_uri"):
                    gp.append({"file_data": {"mime_type": mp["mime"], "file_uri": mp["file_uri"]}})
                elif mp.get("b64"):
                    if mp.get("ts_sec") is not None:
                        gp.append({"text": f"[Reference Keyframe @ {float(mp['ts_sec']):.1f}s]"})
                    gp.append({"inline_data": {"mime_type": mp["mime"], "data": mp["b64"]}})
            is_thinking_model = ("2.5" in use_model) or ("3." in use_model) or ("gemini-3" in use_model)
            gen_cfg: dict[str, Any] = {
                "temperature": 0.45,
                "maxOutputTokens": 65536 if is_thinking_model else 16384,
            }
            if is_thinking_model and not expect_json:
                gen_cfg["thinkingConfig"] = {
                    "thinkingBudget": 4096,
                    "includeThoughts": False,
                }
            if expect_json:
                gen_cfg["responseMimeType"] = "application/json"
            return {
                "systemInstruction": {"parts": [{"text": system_prompt}]},
                "contents": [{"role": "user", "parts": gp}],
                "generationConfig": gen_cfg,
            }

        try:
            data, used_m = await _call_gemini_raw(use_model, _gem_payload(resolved_media), user, override_keys=[api_key])
        except HTTPException as exc:
            has_video_mp = any(mp.get("kind") == "video" for mp in media_list)
            if exc.status_code == 400 and has_video_mp and reference_ids:
                kf_parts = await asyncio.to_thread(_build_media_parts_for_refs, reference_ids, user, "gemini", True)
                data, used_m = await _call_gemini_raw(use_model, _gem_payload(kf_parts), user, override_keys=[api_key])
            else:
                raise
        txt, finish_reason = _extract_gemini_text(data)
        if not expect_json:
            return {"raw_text": txt, "finish_reason": finish_reason}, used_m
        try:
            return parse_json_from_llm(txt), used_m
        except LLMParseError as exc:
            extra = " [truncated by MAX_TOKENS]" if finish_reason == "MAX_TOKENS" else ""
            raise LLMParseError(f"{used_m}: {exc.reason}{extra}", exc.raw_text) from exc

    async with httpx.AsyncClient(timeout=180.0) as client:
        if provider == "claude":
            claude_content: Any = user_msg
            if media_list:
                blocks: list[dict[str, Any]] = [
                    {
                        "type": "image",
                        "source": {"type": "base64", "media_type": mp["mime"], "data": mp["b64"]},
                    }
                    for mp in media_list if mp["kind"] == "image"
                ]
                blocks.append({"type": "text", "text": user_msg})
                claude_content = blocks
            resp = await client.post(
                "https://api.anthropic.com/v1/messages",
                headers={
                    "x-api-key": api_key,
                    "anthropic-version": "2023-06-01",
                    "content-type": "application/json",
                },
                json={
                    "model": use_model,
                    "max_tokens": 16384,
                    "temperature": 0.35,
                    "system": system_prompt,
                    "messages": [{"role": "user", "content": claude_content}],
                },
            )
            if resp.status_code != 200:
                if resp.status_code in {401, 403, 429, 503}:
                    _mark_key_cooldown(api_key, 60.0)
                raise HTTPException(status_code=resp.status_code, detail=f"Claude error: {resp.text[:350]}")
            data = resp.json()
            text = "".join(block.get("text", "") for block in data.get("content", []) if block.get("type") == "text")
            if not expect_json:
                return {"raw_text": text, "finish_reason": str(data.get("stop_reason") or "")}, use_model
            return parse_json_from_llm(text), use_model

        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }
        if provider == "arena":
            headers["HTTP-Referer"] = "https://zuppo.studio"
            headers["X-Title"] = "Zuppo AI Studio"

        oai_user_content: Any = user_msg
        if media_list:
            img_blocks = [
                {
                    "type": "image_url",
                    "image_url": {"url": f"data:{mp['mime']};base64,{mp['b64']}"},
                }
                for mp in media_list if mp["kind"] == "image"
            ]
            if img_blocks:
                oai_user_content = [{"type": "text", "text": user_msg}, *img_blocks]

        payload: dict[str, Any] = {
            "model": use_model,
            "temperature": 0.35,
            "max_tokens": 16384,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": oai_user_content},
            ],
        }
        if expect_json:
            payload["response_format"] = {"type": "json_object"}
        resp = await client.post(f"{base_url}/chat/completions", headers=headers, json=payload)
        if resp.status_code == 400 and expect_json and "response_format" in resp.text:
            payload.pop("response_format", None)
            resp = await client.post(f"{base_url}/chat/completions", headers=headers, json=payload)
        if resp.status_code != 200:
            if resp.status_code in {401, 402, 403, 429, 503}:
                _mark_key_cooldown(api_key, 60.0)
            raise HTTPException(status_code=resp.status_code, detail=f"{MODEL_CATALOG[provider]['name']} error: {resp.text[:350]}")
        data = resp.json()
        text = data["choices"][0]["message"]["content"]
        if not expect_json:
            return {"raw_text": text, "finish_reason": ""}, use_model
        return parse_json_from_llm(text), use_model


async def call_connected_model(
    provider: str,
    model: str,
    system_prompt: str,
    user_msg: str,
    user: dict[str, Any],
    media_parts: Optional[list[dict[str, Any]]] = None,
    reference_ids: Optional[list[str]] = None,
    expect_json: bool = True,
) -> tuple[dict[str, Any], str, str]:
    """Run user's own API key FIRST, then rotate Admin's key pool; surface exact errors (no silent Zero-API fallback)."""
    media_list = media_parts or []
    cascade_order = [provider]

    last_err: Optional[Exception] = None
    tried_any_key = False
    for pid in cascade_order:
        if pid == "zuppo_local":
            continue
        conn = get_provider_connection(pid, user)
        use_model = (model.strip() if pid == provider and model else conn["model"]).strip()
        if pid == "gemini":
            use_model = normalize_gemini_model_name(use_model)
        base_url = conn["base_url"].rstrip("/")

        keys_to_try: list[str] = []
        # Priority 1: User's own private API key FIRST
        if conn.get("user_api_key"):
            keys_to_try.append(conn["user_api_key"])
        # Priority 2: Admin's server key pool (rotated round-robin)
        for pk in _ordered_pool_keys(pid):
            if pk not in keys_to_try:
                keys_to_try.append(pk)

        if not keys_to_try and not (pid == "gemini" and conn.get("google_oauth_token")):
            raise HTTPException(
                status_code=400,
                detail=f"Model config error: {MODEL_CATALOG[pid]['name']} has no configured API key. Add your key in ⚙ API Keys / Models or ask admin to configure the server pool.",
            )

        if not keys_to_try and pid == "gemini" and conn.get("google_oauth_token"):
            tried_any_key = True
            raw, used_m = await _call_single_provider_with_key(
                pid, "", use_model, base_url, system_prompt, user_msg, user, media_list, reference_ids, expect_json=expect_json
            )
            return raw, pid, used_m

        for api_key in keys_to_try:
            tried_any_key = True
            try:
                raw, used_m = await _call_single_provider_with_key(
                    pid,
                    api_key,
                    use_model,
                    base_url,
                    system_prompt,
                    user_msg,
                    user,
                    media_list,
                    reference_ids,
                    expect_json=expect_json,
                )
                return raw, pid, used_m
            except (HTTPException, LLMParseError) as exc:
                last_err = exc
                continue
            except Exception as exc:
                last_err = exc
                continue

    if isinstance(last_err, LLMParseError):
        raise last_err
    if isinstance(last_err, HTTPException):
        raise last_err
    if last_err is not None:
        raise HTTPException(status_code=502, detail=str(last_err))
    raise HTTPException(
        status_code=502 if tried_any_key else 400,
        detail=f"{MODEL_CATALOG.get(provider, {}).get('name', provider)} request failed with no usable credentials.",
    )


# ---------------------------------------------------------------------------
# Routes: Story-to-Video Generation & Hidden Runner Execution
# ---------------------------------------------------------------------------
@app.post("/api/studio/references")
async def api_upload_reference_media(file: UploadFile = File(...), user: dict = Depends(require_verified_access)):
    orig_name = Path(file.filename or "ref.png").name
    ext = Path(orig_name).suffix.lower()
    image_exts = {".png", ".jpg", ".jpeg", ".webp", ".gif"}
    video_exts = {".mp4", ".webm", ".mov", ".m4v"}
    if ext not in image_exts and ext not in video_exts:
        raise HTTPException(status_code=400, detail=f"Unsupported file '{orig_name}'. Please upload an image/screenshot or video (.mp4/.webm/.mov).")

    raw = await file.read()
    if len(raw) > 25 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="File size must be under 25MB.")

    ref_id = f"ref_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}"
    rdir = PROJECTS_DIR / ref_id
    rdir.mkdir(parents=True, exist_ok=True)
    safe_fname = f"media{ext}"
    (rdir / safe_fname).write_bytes(raw)
    kind = "video" if ext in video_exts else "image"
    mime = file.content_type or _guess_mime_from_ext(ext)
    meta = {
        "ref_id": ref_id,
        "owner": user["email"],
        "filename": safe_fname,
        "display_name": orig_name[:80],
        "mime": mime,
        "kind": kind,
        "size": len(raw),
        "created_at": datetime.now().isoformat(timespec="seconds"),
    }
    (rdir / "ref_meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    return {
        "ref_id": ref_id,
        "kind": kind,
        "display_name": meta["display_name"],
        "mime": mime,
        "size": len(raw),
    }


def _inspect_reference_video_for_clone(reference_ids: list[str], user: dict[str, Any]) -> tuple[Optional[float], Optional[Path]]:
    ff_bin = _find_ffmpeg_cmd()
    fp_bin = _find_ffprobe_cmd(ff_bin)
    for ref_id in reference_ids[:4]:
        rdir = safe_run_dir(ref_id)
        if not (rdir / "ref_meta.json").exists():
            continue
        meta = verify_dir_owner(rdir, "ref_meta.json", user)
        if meta.get("kind") != "video":
            continue
        fpath = rdir / meta["filename"]
        if not fpath.exists():
            continue
        info = _inspect_media_streams(fpath, ff_bin, fp_bin)
        dur = float(info.get("duration") or 0.0)
        return (round(min(60.0, dur), 2) if dur > 0 else None), (fpath if info.get("has_audio") or dur > 0 else None)
    return None, None


def _save_hidden_job_state(
    rdir: Path,
    *,
    plan_text: str,
    script_source: str,
    story_meta: dict[str, Any],
    history: list[dict[str, Any]],
    history_index: int,
) -> None:
    """Persist hidden plan, STORY_MODULE script, sanitized storyMeta, and Undo/Redo history on backend only."""
    rdir.mkdir(parents=True, exist_ok=True)
    (rdir / "plan.txt").write_text(plan_text or "", encoding="utf-8")
    (rdir / "story_module.js").write_text(script_source or "", encoding="utf-8")
    (rdir / "story_meta.json").write_text(json.dumps(story_meta, ensure_ascii=False, indent=2), encoding="utf-8")
    (rdir / "history.json").write_text(
        json.dumps({"index": history_index, "items": history[-15:]}, ensure_ascii=False),
        encoding="utf-8",
    )


def _load_hidden_job_state(rdir: Path) -> dict[str, Any]:
    plan_text = (rdir / "plan.txt").read_text(encoding="utf-8") if (rdir / "plan.txt").exists() else ""
    script_source = (rdir / "story_module.js").read_text(encoding="utf-8") if (rdir / "story_module.js").exists() else ""
    story_meta: dict[str, Any] = {}
    if (rdir / "story_meta.json").exists():
        try:
            story_meta = json.loads((rdir / "story_meta.json").read_text(encoding="utf-8"))
        except Exception:
            story_meta = {}
    history: list[dict[str, Any]] = []
    history_index = 0
    if (rdir / "history.json").exists():
        try:
            hraw = json.loads((rdir / "history.json").read_text(encoding="utf-8"))
            history = list(hraw.get("items") or [])
            history_index = int(hraw.get("index") or 0)
        except Exception:
            history = []
            history_index = 0
    return {
        "plan_text": plan_text,
        "script_source": script_source,
        "story_meta": story_meta,
        "history": history,
        "history_index": history_index,
    }


def _mint_sandbox_token(run_id: str, owner_email: str, ttl_sec: int = 300) -> str:
    return sign_token({
        "purpose": "sandbox_module",
        "run_id": run_id,
        "owner": (owner_email or "").strip().lower(),
        "exp": int(time.time()) + max(30, ttl_sec),
    })


def _verify_sandbox_token(token: str, run_id: str) -> dict[str, Any]:
    payload = verify_token(token)
    if not payload or payload.get("purpose") != "sandbox_module":
        raise HTTPException(status_code=403, detail="Invalid sandbox token.")
    if payload.get("run_id") != run_id:
        raise HTTPException(status_code=403, detail="Sandbox token mismatch.")
    if int(payload.get("exp") or 0) < int(time.time()):
        raise HTTPException(status_code=403, detail="Sandbox token expired; reload preview.")
    return payload


def _wrap_story_module_for_sandbox(story_module_js: str) -> str:
    """Wrap comment-stripped STORY_MODULE inside a closed IIFE for sandbox='allow-scripts' iframe execution."""
    clean_mod = strip_js_comments(story_module_js)
    return f"""(function () {{
  'use strict';
  {clean_mod}

  const mod = (typeof STORY_MODULE !== 'undefined' && STORY_MODULE) ? STORY_MODULE : null;
  const renderers = (mod && mod.SCENE_RENDERERS) ? mod.SCENE_RENDERERS : {{}};
  const renderSceneFn = (mod && typeof mod.renderScene === 'function') ? mod.renderScene : null;
  const defaultHandle = (mod && mod.STORY && mod.STORY.handle) ? mod.STORY.handle : '@zuppo.ai4';

  const canvas = document.createElement('canvas');
  canvas.width = 360;
  canvas.height = 640;
  const ctx = canvas.getContext('2d');
  const prevCanvas = document.createElement('canvas');
  prevCanvas.width = 360;
  prevCanvas.height = 640;
  const prevCtx = prevCanvas.getContext('2d');
  const smCanvas = document.createElement('canvas');
  smCanvas.width = 18;
  smCanvas.height = 32;
  const smCtx = smCanvas.getContext('2d');

  function sampleThumb() {{
    smCtx.clearRect(0, 0, 18, 32);
    smCtx.drawImage(canvas, 0, 0, 18, 32);
    const d = smCtx.getImageData(0, 0, 18, 32).data;
    let rMin = 255, rMax = 0, gMin = 255, gMax = 0, bMin = 255, bMax = 0;
    const vec = new Uint8Array(18 * 32 * 3);
    for (let i = 0, j = 0; i < d.length; i += 4, j += 3) {{
      const r = d[i], g = d[i + 1], b = d[i + 2];
      vec[j] = r; vec[j + 1] = g; vec[j + 2] = b;
      if (r < rMin) rMin = r; if (r > rMax) rMax = r;
      if (g < gMin) gMin = g; if (g > gMax) gMax = g;
      if (b < bMin) bMin = b; if (b > bMax) bMax = b;
    }}
    return {{ vec, variance: (rMax - rMin) + (gMax - gMin) + (bMax - bMin) }};
  }}

  function drawOneScene(targetCtx, sceneType, lt, clipSrcDur, zoom, stateArg) {{
    targetCtx.save();
    try {{
      if (renderSceneFn) {{
        renderSceneFn(targetCtx, sceneType, Math.max(0, lt), Math.max(0.1, clipSrcDur), zoom || 1.0, stateArg);
      }} else {{
        const fn = renderers[sceneType];
        if (typeof fn !== 'function') {{
          throw new Error('Missing SCENE_RENDERERS.' + sceneType);
        }}
        if ((zoom || 1) > 1) {{
          targetCtx.translate(180, 320);
          targetCtx.scale(zoom, zoom);
          targetCtx.translate(-180, -320);
        }}
        fn(targetCtx, Math.max(0, lt), Math.max(0.1, clipSrcDur), zoom || 1.0, stateArg);
      }}
    }} finally {{
      targetCtx.restore();
    }}
  }}

  window.addEventListener('message', async function (ev) {{
    const msg = ev.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'INIT_SCRIPT') {{
      try {{
        if (!mod || !renderSceneFn) throw new Error('STORY_MODULE failed to initialize inside sandbox.');
        const seen = new Set();
        const thumbs = [];
        const clips = Array.isArray(msg.clips) ? msg.clips : ((mod.STORY && mod.STORY.clips) || []);
        for (let i = 0; i < clips.length; i++) {{
          const cl = clips[i];
          if (!cl || !cl.sceneType || seen.has(cl.sceneType)) continue;
          seen.add(cl.sceneType);
          const fn = renderers[cl.sceneType];
          if (typeof fn !== 'function') throw new Error('Missing SCENE_RENDERERS.' + cl.sceneType);
          const dur = Math.max(0.5, Number(cl.srcDuration) || 4.0);
          const pts = [Math.min(0.2, dur * 0.25), dur * 0.5, Math.max(0, dur - 0.1)];
          let midThumb = null;
          for (let p = 0; p < pts.length; p++) {{
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.fillStyle = '#0f172a';
            ctx.fillRect(0, 0, 360, 640);
            const stateArg = {{ isSpeaking: p === 1, mouthOpen: p === 1, handle: msg.handle || defaultHandle }};
            drawOneScene(ctx, cl.sceneType, pts[p], dur, p === 1 ? 1.0 : (Number(cl.zoom) || 1.0), stateArg);
            if (p === 1) midThumb = sampleThumb();
          }}
          if (midThumb && midThumb.variance < 12) {{
            throw new Error('Blank/solid-color scene rendered for ' + cl.sceneType);
          }}
          if (midThumb) thumbs.push({{ sceneType: cl.sceneType, vec: midThumb.vec }});
        }}
        for (let a = 0; a < thumbs.length; a++) {{
          for (let b = a + 1; b < thumbs.length; b++) {{
            const va = thumbs[a].vec, vb = thumbs[b].vec;
            let diff = 0;
            for (let k = 0; k < va.length; k++) diff += Math.abs(va[k] - vb[k]);
            if ((diff / va.length) < 1.2) {{
              throw new Error('Duplicate scene visuals: ' + thumbs[a].sceneType + ' vs ' + thumbs[b].sceneType);
            }}
          }}
        }}
        parent.postMessage({{ source: 'zuppo-scene-sandbox', type: 'INIT_RESULT', ok: true }}, '*');
      }} catch (err) {{
        parent.postMessage({{ source: 'zuppo-scene-sandbox', type: 'INIT_RESULT', ok: false, error: (err && err.message) ? err.message : String(err) }}, '*');
      }}
    }} else if (msg.type === 'RENDER_FRAME') {{
      const reqId = msg.reqId;
      try {{
        const scale = Math.max(1, Math.min(3, Number(msg.scale) || 1));
        const cw = Math.round(360 * scale);
        const ch = Math.round(640 * scale);
        if (canvas.width !== cw || canvas.height !== ch) {{ canvas.width = cw; canvas.height = ch; }}
        ctx.setTransform(scale, 0, 0, scale, 0, 0);
        ctx.clearRect(0, 0, 360, 640);
        const stateArg = {{
          isSpeaking: Boolean(msg.isSpeaking),
          mouthOpen: Boolean(msg.mouthOpen),
          handle: msg.handle || defaultHandle,
          overrideCharacter: msg.overrideCharacter || ''
        }};
        if (msg.prevScene && msg.transType && msg.transType !== 'cut' && typeof msg.transFrac === 'number' && msg.transFrac < 1) {{
          if (prevCanvas.width !== cw || prevCanvas.height !== ch) {{ prevCanvas.width = cw; prevCanvas.height = ch; }}
          prevCtx.setTransform(scale, 0, 0, scale, 0, 0);
          prevCtx.clearRect(0, 0, 360, 640);
          drawOneScene(prevCtx, msg.prevScene.sceneType, msg.prevScene.lt, msg.prevScene.clipSrcDur, msg.prevScene.zoom || 1.0, stateArg);
          const frac = Math.max(0, Math.min(1, msg.transFrac));
          if (msg.transType === 'slideLeft') {{
            const dx = Math.round(frac * 360);
            ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.drawImage(prevCanvas, -dx * scale, 0);
            ctx.restore();
            ctx.save(); ctx.translate(360 - dx, 0);
            drawOneScene(ctx, msg.sceneType, msg.lt, msg.clipSrcDur, msg.zoom, stateArg);
            ctx.restore();
          }} else {{
            ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.drawImage(prevCanvas, 0, 0);
            ctx.restore();
            ctx.save();
            ctx.globalAlpha = frac;
            if (msg.transType === 'zoomIn') {{
              const z = 1.08 - 0.08 * frac;
              ctx.translate(180, 320); ctx.scale(z, z); ctx.translate(-180, -320);
            }}
            drawOneScene(ctx, msg.sceneType, msg.lt, msg.clipSrcDur, msg.zoom, stateArg);
            ctx.restore();
          }}
        }} else {{
          drawOneScene(ctx, msg.sceneType, msg.lt, msg.clipSrcDur, msg.zoom, stateArg);
        }}
        if (typeof createImageBitmap === 'function') {{
          const bmp = await createImageBitmap(canvas);
          parent.postMessage({{ source: 'zuppo-scene-sandbox', type: 'FRAME_DONE', reqId, ok: true, bmp }}, '*', [bmp]);
        }} else {{
          parent.postMessage({{ source: 'zuppo-scene-sandbox', type: 'FRAME_DONE', reqId, ok: false, error: 'no-bitmap' }}, '*');
        }}
      }} catch (err) {{
        parent.postMessage({{ source: 'zuppo-scene-sandbox', type: 'FRAME_DONE', reqId, ok: false, error: (err && err.message) ? err.message : String(err) }}, '*');
      }}
    }}
  }});
  parent.postMessage({{ source: 'zuppo-scene-sandbox', type: 'SANDBOX_BOOTED' }}, '*');
}})();"""


def _build_story_module_from_local_spec(spec: dict[str, Any]) -> str:
    """Wrap local Zero-API stage2ModuleJs into the unified STORY_MODULE contract."""
    stg2 = str(spec.get("stage2ModuleJs") or "").strip()
    if not stg2:
        _, _, stg2 = build_local_stage2_module_for_clips(spec["clips"], spec["characters"], spec.get("handle", "@zuppo.ai4"))
    story_obj = {
        "title": spec["title"],
        "handle": spec["handle"],
        "totalDuration": spec["duration"],
        "fps": 30,
        "clips": spec["clips"],
        "beats": spec["beats"],
        "sfx": spec["sfx"],
    }
    return (
        "const STORY_MODULE = (function () {\n"
        "  'use strict';\n"
        f"  const CHARACTERS = {json.dumps(spec['characters'], ensure_ascii=False)};\n"
        f"  const STORY = {json.dumps(story_obj, ensure_ascii=False)};\n"
        f"  {stg2}\n"
        "  function renderScene(ctx, sceneType, lt, clipSrcDur, zoom, state) {\n"
        "    const fn = SCENE_RENDERERS[sceneType];\n"
        "    if (!fn) throw new Error('Missing SCENE_RENDERERS.' + sceneType);\n"
        "    ctx.save();\n"
        "    if (zoom && zoom !== 1.0) { ctx.translate(180, 320); ctx.scale(zoom, zoom); ctx.translate(-180, -320); }\n"
        "    fn(ctx, Math.max(0, lt), Math.max(0.1, clipSrcDur), zoom || 1.0, state || {});\n"
        "    ctx.restore();\n"
        "  }\n"
        "  return { CHARACTERS, STORY, SCENE_HELPERS, SCENE_RENDERERS, renderScene };\n"
        "})();\n"
    )


def _detect_generation_mode(
    req_mode: str,
    story_txt: str,
    prompt_txt: str,
    reference_ids: list[str],
    active_run_id: Optional[str],
) -> str:
    """Resolve user generation intent automatically unless explicitly overridden."""
    explicit = str(req_mode or "auto").strip().lower()
    if explicit in {"new", "edit", "clone"}:
        return explicit

    low_p = (prompt_txt or "").lower()
    has_ref = bool(reference_ids)
    clone_kw = any(k in low_p for k in ("clone this", "clone video", "remake video", "match attached", "exact same video", "copy this video"))
    if has_ref or clone_kw:
        return "clone"

    if active_run_id:
        edit_kw = any(
            k in low_p
            for k in (
                "change scene", "in scene", "scene 1", "scene 2", "scene 3", "scene 4", "scene 5",
                "scene 6", "scene 7", "scene 8", "clip ", "replace", "swap", "make it faster", "make it slower",
                "speed up", "slow down", "add rain", "fix text", "change background", "subtitle", "yellow box",
                "remove ", "give him", "give her", "put a ", "change character", "make him", "make her",
            )
        )
        new_kw = any(k in low_p for k in ("new story", "new video", "brand new", "create a story", "different story", "start over"))
        if new_kw:
            return "new"
        if edit_kw:
            return "edit"
        if not (story_txt or "").strip() and len(low_p) > 0 and len(low_p) <= 180:
            return "edit"
    return "new"


def _save_generation_checkpoint(
    run_id: str,
    owner_email: str,
    payload: dict[str, Any],
) -> None:
    rdir = PROJECTS_DIR / run_id
    rdir.mkdir(parents=True, exist_ok=True)
    cp = {
        "run_id": run_id,
        "owner": (owner_email or "").strip().lower(),
        **payload,
        "saved_at": datetime.now().isoformat(timespec="seconds"),
    }
    _atomic_write_json(rdir / "checkpoint.json", cp)


def _load_generation_checkpoint(run_id: str, owner_email: str) -> dict[str, Any]:
    rdir = safe_run_dir(run_id)
    cp_file = rdir / "checkpoint.json"
    if not cp_file.exists():
        raise HTTPException(status_code=404, detail="Saved checkpoint not found for this job.")
    try:
        cp = json.loads(cp_file.read_text(encoding="utf-8"))
    except Exception:
        raise HTTPException(status_code=404, detail="Checkpoint metadata corrupted.")
    caller = (owner_email or "").strip().lower()
    if not caller or str(cp.get("owner") or "").strip().lower() != caller:
        raise HTTPException(status_code=403, detail="Access denied for checkpoint.")
    return cp


async def _run_studio_generate_pipeline(
    req: GenerateVideoReq,
    request: Request,
    user: dict[str, Any],
    response: Optional[Response] = None,
    progress_cb=None,
) -> dict[str, Any]:
    user.pop("_backup_notice", None)

    async def _emit(pct: int, stage: str, message: str):
        if progress_cb is not None:
            await progress_cb({"pct": pct, "stage": stage, "message": message})

    style_tier = "premium" if str(req.style_tier or "classic_2d").strip().lower() == "premium" else "classic_2d"
    _require_active_pass_unblocked(user, style_tier=style_tier)
    is_resuming = bool(req.resume_run_id)
    run_id = (
        re.sub(r"[^a-zA-Z0-9_-]", "", str(req.resume_run_id))
        if is_resuming
        else f"run_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}"
    )
    handle = (req.handle or "@zuppo.ai4").strip() or "@zuppo.ai4"
    lang = req.lang if req.lang in {"english", "hinglish", "hindi"} else "english"
    aspect_ratio = req.aspect_ratio if req.aspect_ratio in {"9:16", "16:9", "1:1", "4:5"} else "9:16"
    story_txt_raw = strip_markdown_text(req.story)
    instr_txt_raw = strip_markdown_text(req.prompt)
    mode = _detect_generation_mode(req.mode, story_txt_raw, instr_txt_raw, req.reference_ids, req.active_run_id)
    sel_chars = [c for c in (req.selected_characters or []) if isinstance(c, dict)]

    clamped_target_dur: Optional[float] = (
        max(5.0, min(60.0, float(req.target_duration)))
        if req.target_duration is not None
        else None
    )
    conflict_warning = ""
    validation_warnings: list[str] = []
    ref_audio_path: Optional[Path] = None
    prev_audio_path: Optional[Path] = None

    plan_text = ""
    script_source = ""
    story_meta: dict[str, Any] = {}
    history: list[dict[str, Any]] = []
    history_index = 0
    provider_used = req.provider
    model_used = req.model or ""

    await _emit(8, "plan", "Planning scenes...")

    if req.use_base_template:
        spec = json.loads(json.dumps(BASE_STORY_SPEC))
        spec["id"] = run_id
        spec["handle"] = handle
        spec["lang"] = lang
        spec["aspectRatio"] = aspect_ratio
        spec["mode"] = "new"
        spec["duration"] = min(60.0, round(sum(c["srcDuration"] / max(0.25, c.get("speed", 1.0)) for c in spec["clips"]), 2))
        spec = normalize_and_validate_spec(spec, lang=lang, handle=handle, run_id=run_id, aspect_ratio=aspect_ratio, mode="new")
        script_source = _build_story_module_from_local_spec(spec)
        story_meta = build_sanitized_story_meta(
            {"characters": spec["characters"], "story": {**spec, "totalDuration": spec["duration"]}},
            run_id=run_id, lang=lang, handle=handle, aspect_ratio=aspect_ratio, mode="new",
            selected_characters=sel_chars,
        )
        provider_used = "base-template"
        model_used = "tampermonkey-v40"
    else:
        story_txt = story_txt_raw
        instr_txt = instr_txt_raw
        if not is_resuming:
            if mode == "edit" and not req.active_run_id:
                raise HTTPException(status_code=400, detail="Generate or load a video first before editing an active video.")
            if mode != "edit" and len(story_txt) < 4 and len(instr_txt) < 4 and not req.reference_ids:
                raise HTTPException(status_code=400, detail="Please enter a story or instruction, or attach reference media.")
            if mode == "edit" and len(instr_txt) < 3 and len(story_txt) < 3:
                raise HTTPException(status_code=400, detail="Enter your edit instruction (for example, 'Change Scene 2 background to a sunny park').")
        if req.provider not in MODEL_CATALOG:
            raise HTTPException(status_code=400, detail="Model configuration error: select a supported AI model.")

        if mode == "new" and not is_resuming:
            conflict_warning = detect_story_instruction_conflict(story_txt, instr_txt)

        if req.provider == "zuppo_local" and not req.reference_ids and mode != "edit" and not is_resuming:
            await _emit(42, "characters", "Creating characters & locations...")
            spec = generate_local_story_spec(
                story_txt,
                instructions=instr_txt,
                lang=lang,
                target_duration=clamped_target_dur,
                handle=handle,
                run_id=run_id,
                aspect_ratio=aspect_ratio,
            )
            script_source = _build_story_module_from_local_spec(spec)
            story_meta = build_sanitized_story_meta(
                {"characters": spec["characters"], "story": {**spec, "totalDuration": spec["duration"]}},
                run_id=run_id, lang=lang, handle=handle, aspect_ratio=aspect_ratio, instructions=instr_txt, mode=mode,
                selected_characters=sel_chars,
            )
            provider_used = "zuppo_local"
            model_used = "zuppo-story-unlimited"
        else:
            if req.provider == "zuppo_local":
                raise HTTPException(
                    status_code=400,
                    detail="Model configuration error: select Gemini or another cloud model for Edit/Clone/Vision workflows.",
                )

            media_parts: list[dict[str, Any]] = []
            ref_duration_sec: Optional[float] = None
            effective_story = story_txt
            effective_instr = instr_txt or (
                "Clone the attached reference video/image scene style, characters, colors, actions, audio timing and replace any watermark with handle."
                if not story_txt and req.reference_ids
                else ""
            )

            if is_resuming:
                cp = _load_generation_checkpoint(run_id, user.get("email") or "")
                plan_text = str(cp.get("plan_text") or "")
                script_source = str(cp.get("script_source") or "")
                mode = str(cp.get("mode") or mode)
                effective_instr = str(cp.get("effective_instr") or effective_instr)
                history = list(cp.get("history") or [])
                history_index = int(cp.get("history_index") or 0)
                if cp.get("prev_audio_path") and Path(cp["prev_audio_path"]).exists():
                    prev_audio_path = Path(cp["prev_audio_path"])
                if cp.get("ref_audio_path") and Path(cp["ref_audio_path"]).exists():
                    ref_audio_path = Path(cp["ref_audio_path"])
                if not script_source:
                    raise HTTPException(status_code=400, detail="Checkpoint contains no generated scenes to resume.")
                await _emit(80, "verify", "Resuming from saved checkpoint...")
            else:
                if req.reference_ids:
                    media_parts = await asyncio.to_thread(_build_media_parts_for_refs, req.reference_ids, user, req.provider)
                    ref_duration_sec, ref_audio_path = await asyncio.to_thread(_inspect_reference_video_for_clone, req.reference_ids, user)
                if mode == "clone" and ref_duration_sec and not clamped_target_dur:
                    clamped_target_dur = ref_duration_sec

                if mode == "edit":
                    src_dir = safe_run_dir(req.active_run_id or "")
                    src_meta = verify_dir_owner(src_dir, "meta.json", user)
                    if src_meta.get("audio_file") and (src_dir / src_meta["audio_file"]).exists():
                        prev_audio_path = src_dir / src_meta["audio_file"]
                    job_state = _load_hidden_job_state(src_dir)
                    if not job_state["script_source"]:
                        raise HTTPException(status_code=400, detail="Edit error: original video module not found for this run.")
                    history = list(job_state["history"])
                    history_index = int(job_state["history_index"])
                    if not history and job_state["story_meta"]:
                        history = [{
                            "plan": job_state["plan_text"],
                            "scriptSource": job_state["script_source"],
                            "storyMeta": job_state["story_meta"],
                            "createdAt": datetime.now().isoformat(timespec="seconds"),
                        }]
                        history_index = 0

                    await _emit(26, "characters", "Inspecting scene & applying edit...")
                    sys_p, user_p = build_natural_followup_edit_prompt(
                        job_state["plan_text"],
                        job_state["script_source"],
                        effective_instr or effective_story,
                        selected_clip_id=req.selected_clip_id,
                        playhead_sec=req.playhead_sec,
                        handle=handle,
                        lang=lang,
                        selected_characters=sel_chars,
                    )
                    raw_res, provider_used, model_used = await call_connected_model(
                        req.provider, req.model or "", sys_p, user_p, user,
                        media_parts=media_parts, reference_ids=req.reference_ids, expect_json=False,
                    )
                    await _emit(68, "render", "Updating requested scene & props...")
                    new_plan, new_script = parse_plan_and_script_output(str(raw_res.get("raw_text") or ""))
                    plan_text = new_plan or job_state["plan_text"]
                    script_source = inject_handle_and_clean_story_in_module(new_script or job_state["script_source"], handle)
                else:
                    await _emit(18, "characters", "Creating characters & locations...")
                    sys_p, user_p = build_natural_plan_script_prompt(
                        effective_story,
                        effective_instr,
                        lang=lang,
                        target_duration=clamped_target_dur,
                        handle=handle,
                        aspect_ratio=aspect_ratio,
                        mode=mode,
                        has_media=bool(media_parts),
                        ref_duration_sec=ref_duration_sec,
                        selected_characters=sel_chars,
                        style_tier=style_tier,
                    )
                    raw_res, provider_used, model_used = await call_connected_model(
                        req.provider, req.model or "", sys_p, user_p, user,
                        media_parts=media_parts, reference_ids=req.reference_ids, expect_json=False,
                    )
                    await _emit(52, "render", "Building scenes & timeline...")
                    plan_text, script_source = parse_plan_and_script_output(str(raw_res.get("raw_text") or ""))
                    script_source = inject_handle_and_clean_story_in_module(script_source, handle)

                    # Checkpoint after Phase 2 primary output
                    _save_generation_checkpoint(run_id, user.get("email") or "", {
                        "pct": 52, "mode": mode, "effective_instr": effective_instr,
                        "plan_text": plan_text, "script_source": script_source,
                        "history": history, "history_index": history_index,
                    })

                    # Behind-the-scenes batched completion for longer stories (>5-6 scenes / 30s-60s)
                    first_check = await asyncio.to_thread(inspect_and_verify_story_module, script_source, handle, False)
                    extracted_first = first_check.get("extracted") or {}
                    missing_types = list(first_check.get("missingSceneTypes") or [])
                    if extracted_first and missing_types:
                        _, _, helpers_only = _extract_js_decl_span(script_source, "SCENE_HELPERS")
                        chars_json = json.dumps(extracted_first.get("characters") or {}, ensure_ascii=False)
                        story_json = json.dumps(extracted_first.get("story") or {}, ensure_ascii=False)
                        total_batches = max(1, (len(missing_types) + 3) // 4)
                        for batch_idx, b_i in enumerate(range(0, len(missing_types), 4), start=1):
                            if batch_idx > 1:
                                await asyncio.sleep(0.45)  # throttle burst to prevent 429
                            batch_miss = missing_types[b_i : b_i + 4]
                            pct_val = min(78, 54 + int((batch_idx / total_batches) * 22))
                            await _emit(pct_val, "render", f"Rendering scenes (Batch {batch_idx}/{total_batches})...")
                            c_sys, c_user = build_natural_continuation_prompt(
                                plan_text, chars_json, story_json, helpers_only or "{}", batch_miss, handle=handle,
                            )
                            try:
                                c_res, provider_used, model_used = await call_connected_model(
                                    req.provider, req.model or "", c_sys, c_user, user, expect_json=False,
                                )
                            except HTTPException as exc:
                                _save_generation_checkpoint(run_id, user.get("email") or "", {
                                    "pct": pct_val, "mode": mode, "effective_instr": effective_instr,
                                    "plan_text": plan_text, "script_source": script_source,
                                    "history": history, "history_index": history_index,
                                    "ref_audio_path": str(ref_audio_path or ""),
                                    "prev_audio_path": str(prev_audio_path or ""),
                                })
                                raise HTTPException(
                                    status_code=exc.status_code,
                                    detail=f"[checkpoint:{run_id}:{pct_val}] {exc.detail}",
                                ) from exc
                            _, batch_js = parse_plan_and_script_output(str(c_res.get("raw_text") or ""))
                            script_source = merge_scene_renderers_into_story_module(script_source, batch_js)

            # Save checkpoint before Pre-Flight Verification & Surgical Repair (eliminates 93% total loss!)
            _save_generation_checkpoint(run_id, user.get("email") or "", {
                "pct": 82, "mode": mode, "effective_instr": effective_instr,
                "plan_text": plan_text, "script_source": script_source,
                "history": history, "history_index": history_index,
                "ref_audio_path": str(ref_audio_path or ""),
                "prev_audio_path": str(prev_audio_path or ""),
            })

            await _emit(82, "verify", "Checking scene transitions...")
            ver = await asyncio.to_thread(inspect_and_verify_story_module, script_source, handle, True)
            repair_attempt = 0
            while not ver.get("ok") and repair_attempt < 2:
                repair_attempt += 1
                failing_sts = list(ver.get("failingSceneTypes") or [])
                errs_list = list(ver.get("errors") or [])
                use_surgical = bool(ver.get("extracted") and failing_sts and len(failing_sts) <= 3)
                pct_rep = 86 + repair_attempt * 3
                await _emit(
                    pct_rep,
                    "repair",
                    f"Repairing {len(failing_sts)} scene(s) ({repair_attempt}/2)..." if use_surgical else f"Refining scene frames ({repair_attempt}/2)...",
                )
                try:
                    if use_surgical:
                        rep_sys, rep_user = build_surgical_scene_repair_prompt(
                            plan_text, script_source, failing_sts, errs_list, handle=handle,
                        )
                    else:
                        rep_sys, rep_user = build_natural_repair_prompt(
                            plan_text, script_source, errs_list, handle=handle,
                        )
                    rep_res, provider_used, model_used = await call_connected_model(
                        req.provider, req.model or "", rep_sys, rep_user, user, expect_json=False,
                    )
                except HTTPException as exc:
                    raise HTTPException(
                        status_code=exc.status_code,
                        detail=f"[checkpoint:{run_id}:{pct_rep}] {exc.detail}",
                    ) from exc

                rep_plan, rep_script = parse_plan_and_script_output(str(rep_res.get("raw_text") or ""))
                if rep_plan:
                    plan_text = rep_plan
                if rep_script:
                    if use_surgical and "STORY_MODULE" not in rep_script:
                        script_source = merge_scene_renderers_into_story_module(script_source, rep_script)
                    else:
                        script_source = inject_handle_and_clean_story_in_module(rep_script, handle)
                _save_generation_checkpoint(run_id, user.get("email") or "", {
                    "pct": pct_rep, "mode": mode, "effective_instr": effective_instr,
                    "plan_text": plan_text, "script_source": script_source,
                    "history": history, "history_index": history_index,
                    "ref_audio_path": str(ref_audio_path or ""),
                    "prev_audio_path": str(prev_audio_path or ""),
                })
                ver = await asyncio.to_thread(inspect_and_verify_story_module, script_source, handle, True)

            # Last-resort per-scene isolation if <= 2 scenes failed after repair retries while majority succeeded
            if not ver.get("ok") and ver.get("extracted"):
                failing_sts = list(ver.get("failingSceneTypes") or [])
                all_r_keys = list((ver["extracted"] or {}).get("rendererKeys") or [])
                if failing_sts and len(all_r_keys) >= 2 and len(failing_sts) < len(all_r_keys):
                    patched_src = isolate_broken_scene_in_module(
                        script_source, failing_sts, list(ver.get("errors") or [])
                    )
                    re_ver = await asyncio.to_thread(inspect_and_verify_story_module, patched_src, handle, True)
                    if re_ver.get("ok"):
                        script_source = patched_src
                        ver = re_ver
                        validation_warnings.append(
                            f"Isolated & recovered {len(failing_sts)} scene(s): {', '.join(failing_sts)}"
                        )

            if not ver.get("ok") or not ver.get("extracted"):
                err_summary = " | ".join(list(ver.get("errors") or ["Verification failed"]))[:320]
                raise HTTPException(
                    status_code=502,
                    detail=f"[checkpoint:{run_id}:88] Pre-flight verification failed after {repair_attempt} repair attempt(s): {err_summary}",
                )

            await _emit(95, "finalize", "Finalizing audio & subtitles...")
            story_meta = build_sanitized_story_meta(
                ver["extracted"],
                run_id=run_id,
                lang=lang,
                handle=handle,
                aspect_ratio=aspect_ratio,
                target_duration=clamped_target_dur,
                instructions=effective_instr,
                mode=mode,
                selected_characters=sel_chars,
            )

    if mode == "edit" and history:
        history = history[: history_index + 1]
    history.append({
        "plan": plan_text,
        "scriptSource": script_source,
        "storyMeta": story_meta,
        "createdAt": datetime.now().isoformat(timespec="seconds"),
    })
    if len(history) > 15:
        history = history[-15:]
    history_index = len(history) - 1

    compiled_js = compile_runner_js(story_meta, hide_script_in_runner=True)

    rdir = PROJECTS_DIR / run_id
    rdir.mkdir(parents=True, exist_ok=True)
    (rdir / "runner.js").write_text(compiled_js, encoding="utf-8")
    _save_hidden_job_state(
        rdir,
        plan_text=plan_text,
        script_source=script_source,
        story_meta=story_meta,
        history=history,
        history_index=history_index,
    )

    auto_audio_name = None
    if mode == "clone" and ref_audio_path and ref_audio_path.exists():
        auto_audio_name = f"ref_audio{ref_audio_path.suffix.lower()}"
        try:
            shutil.copy2(ref_audio_path, rdir / auto_audio_name)
        except Exception:
            auto_audio_name = None
    elif mode == "edit" and prev_audio_path and prev_audio_path.exists():
        auto_audio_name = prev_audio_path.name
        try:
            shutil.copy2(prev_audio_path, rdir / auto_audio_name)
        except Exception:
            auto_audio_name = None

    backup_notice = str(user.pop("_backup_notice", "") or "")
    meta = {
        "run_id": run_id,
        "title": story_meta["title"],
        "mode": mode,
        "handle": story_meta["handle"],
        "lang": story_meta["lang"],
        "aspect_ratio": story_meta.get("aspectRatio", aspect_ratio),
        "duration": story_meta["duration"],
        "clips_count": len(story_meta["clips"]),
        "beats_count": len(story_meta["beats"]),
        "provider": provider_used,
        "model": model_used,
        "prompt": (req.story.strip() or req.prompt.strip())[:1000] if not req.use_base_template else "Sample Animation Story",
        "style_tier": style_tier,
        "owner": user["email"],
        "created_at": datetime.now().isoformat(timespec="seconds"),
        "audio_file": auto_audio_name,
        "validation_report": {"passed": True, "warnings": validation_warnings},
        "backup_notice": backup_notice,
    }
    (rdir / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    quota = _require_active_pass_unblocked(user, style_tier=style_tier)
    if response is not None:
        maybe_update_oauth_cookie(response, user, request)

    result = {
        "run_id": run_id,
        "job_id": run_id,
        "title": meta["title"],
        "mode": mode,
        "detected_mode": mode,
        "style_tier": style_tier,
        "duration": meta["duration"],
        "aspect_ratio": meta["aspect_ratio"],
        "clips_count": meta["clips_count"],
        "beats_count": meta["beats_count"],
        "provider": provider_used,
        "model": model_used,
        "quota": quota,
        "validation_report": meta["validation_report"],
        "conflict_warning": conflict_warning,
        "backup_notice": backup_notice,
        "story_meta": story_meta,
        "can_undo": history_index > 0,
        "can_redo": history_index < len(history) - 1,
        "preview_url": f"/preview/{run_id}",
    }
    await _emit(100, "done", "Finalizing preview...")
    return result


@app.post("/api/quota/consume-download")
async def api_quota_consume_download(
    req: ConsumeDownloadReq,
    user: dict = Depends(require_verified_access),
):
    rdir = safe_run_dir(req.run_id)
    verify_dir_owner(rdir, "meta.json", user)
    already_counted, quota = consume_user_download_quota(
        user,
        run_id=req.run_id,
        quality=req.quality,
        export_sig=req.export_sig,
    )
    return {
        "allowed": True,
        "already_counted": already_counted,
        "quota": quota,
    }


@app.post("/api/studio/generate")
async def api_studio_generate(
    req: GenerateVideoReq,
    request: Request,
    user: dict = Depends(require_verified_access),
    response: Response = None,
):
    return await _run_studio_generate_pipeline(req, request, user, response=response)


@app.post("/api/studio/generate/stream")
async def api_studio_generate_stream(
    req: GenerateVideoReq,
    request: Request,
    user: dict = Depends(require_verified_access),
):
    """Stream real pipeline milestone progress events (NDJSON) for the centered % circular loader."""
    queue: asyncio.Queue[Optional[str]] = asyncio.Queue()

    async def _progress(evt: dict[str, Any]):
        await queue.put(json.dumps(evt, ensure_ascii=False) + "\n")

    def _parse_checkpoint_err(raw_detail: str) -> tuple[str, str, int]:
        m = re.match(r"^\[checkpoint:([a-zA-Z0-9_-]+):(\d+)\]\s*([\s\S]*)$", raw_detail or "")
        if m:
            return m.group(3).strip(), m.group(1), int(m.group(2))
        return raw_detail, "", 0

    async def _runner():
        try:
            res = await _run_studio_generate_pipeline(req, request, user, response=None, progress_cb=_progress)
            await queue.put(json.dumps({"pct": 100, "stage": "done", "message": "Finalizing preview...", "done": True, "result": res}, ensure_ascii=False) + "\n")
        except HTTPException as exc:
            clean_msg, cp_run_id, cp_pct = _parse_checkpoint_err(str(exc.detail))
            await queue.put(json.dumps({
                "error": True, "status": exc.status_code, "detail": clean_msg,
                "checkpoint_run_id": cp_run_id, "checkpoint_pct": cp_pct,
            }, ensure_ascii=False) + "\n")
        except Exception as exc:
            await queue.put(json.dumps({"error": True, "status": 500, "detail": str(exc)}, ensure_ascii=False) + "\n")
        finally:
            await queue.put(None)

    task = asyncio.create_task(_runner())

    async def _gen():
        try:
            while True:
                item = await queue.get()
                if item is None:
                    break
                yield item
        finally:
            if not task.done():
                task.cancel()

    return StreamingResponse(_gen(), media_type="application/x-ndjson", headers={"Cache-Control": "no-store"})


@app.post("/api/studio/runs/{run_id}/history")
async def api_step_run_history(
    run_id: str,
    req: HistoryStepReq,
    user: dict = Depends(require_verified_access),
):
    """Step Undo (-1) or Redo (+1) through backend-stored hidden history without exposing plan/script to UI."""
    rdir = safe_run_dir(run_id)
    meta = verify_dir_owner(rdir, "meta.json", user)
    job_state = _load_hidden_job_state(rdir)
    history = list(job_state.get("history") or [])
    cur_idx = int(job_state.get("history_index") or 0)
    if not history:
        raise HTTPException(status_code=400, detail="No edit history available for this video.")

    delta = -1 if int(req.delta) < 0 else 1
    next_idx = cur_idx + delta
    if next_idx < 0 or next_idx >= len(history):
        raise HTTPException(status_code=400, detail="Nothing left to undo/redo.")

    snap = history[next_idx]
    plan_text = str(snap.get("plan") or "")
    script_source = str(snap.get("scriptSource") or "")
    story_meta = dict(snap.get("storyMeta") or {})
    if not script_source or not story_meta:
        raise HTTPException(status_code=400, detail="History snapshot is incomplete.")

    new_run_id = f"run_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}"
    story_meta["id"] = new_run_id
    compiled_js = compile_runner_js(story_meta, hide_script_in_runner=True)

    new_dir = PROJECTS_DIR / new_run_id
    new_dir.mkdir(parents=True, exist_ok=True)
    (new_dir / "runner.js").write_text(compiled_js, encoding="utf-8")
    _save_hidden_job_state(
        new_dir,
        plan_text=plan_text,
        script_source=script_source,
        story_meta=story_meta,
        history=history,
        history_index=next_idx,
    )

    audio_file = meta.get("audio_file")
    copied_audio = None
    if audio_file and (rdir / audio_file).exists():
        try:
            shutil.copy2(rdir / audio_file, new_dir / audio_file)
            copied_audio = audio_file
        except Exception:
            copied_audio = None

    new_meta = {
        "run_id": new_run_id,
        "title": story_meta["title"],
        "mode": story_meta.get("mode", "edit"),
        "handle": story_meta["handle"],
        "lang": story_meta["lang"],
        "aspect_ratio": story_meta.get("aspectRatio", "9:16"),
        "duration": story_meta["duration"],
        "clips_count": len(story_meta["clips"]),
        "beats_count": len(story_meta["beats"]),
        "provider": "history-snapshot",
        "model": "undo-redo",
        "prompt": meta.get("prompt") or story_meta["title"],
        "owner": user["email"],
        "created_at": datetime.now().isoformat(timespec="seconds"),
        "audio_file": copied_audio,
        "validation_report": {"passed": True, "warnings": []},
    }
    (new_dir / "meta.json").write_text(json.dumps(new_meta, ensure_ascii=False, indent=2), encoding="utf-8")
    return {
        "run_id": new_run_id,
        "job_id": new_run_id,
        "title": new_meta["title"],
        "mode": new_meta["mode"],
        "duration": new_meta["duration"],
        "aspect_ratio": new_meta["aspect_ratio"],
        "clips_count": new_meta["clips_count"],
        "beats_count": new_meta["beats_count"],
        "provider": new_meta["provider"],
        "model": new_meta["model"],
        "story_meta": story_meta,
        "can_undo": next_idx > 0,
        "can_redo": next_idx < len(history) - 1,
        "preview_url": f"/preview/{new_run_id}",
    }


@app.post("/api/studio/runs/{run_id}/audio")
async def api_attach_audio(run_id: str, file: UploadFile = File(...), _user: dict = Depends(require_verified_access)):
    rdir = safe_run_dir(run_id)
    meta = verify_dir_owner(rdir, "meta.json", _user)
    ext = Path(file.filename or "audio.mp3").suffix.lower()
    if ext not in {".mp3", ".wav", ".m4a", ".aac", ".ogg", ".mp4", ".webm"}:
        raise HTTPException(status_code=400, detail=f"Unsupported audio/video format: {ext}")
    target_name = f"custom_audio{ext}"
    (rdir / target_name).write_bytes(await file.read())
    meta["audio_file"] = target_name
    (rdir / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    return {"ok": True, "audio_url": f"/api/studio/runs/{run_id}/audio-file"}


@app.get("/api/studio/runs/{run_id}/audio-file")
async def api_get_attached_audio(run_id: str, _user: dict = Depends(require_verified_access)):
    rdir = safe_run_dir(run_id)
    meta = verify_dir_owner(rdir, "meta.json", _user)
    audio_name = meta.get("audio_file")
    if not audio_name or not (rdir / audio_name).exists():
        raise HTTPException(status_code=404, detail="No custom audio attached.")
    return FileResponse(str(rdir / audio_name), headers={"Cache-Control": "no-store, private"})


@app.get("/api/studio/runs")
async def api_list_runs(_user: dict = Depends(require_verified_access), response: Response = None):
    if response is not None:
        response.headers["Cache-Control"] = "no-store, private"
    caller = (_user.get("email") or "").strip().lower()
    runs = []
    for p in sorted(PROJECTS_DIR.iterdir(), key=lambda x: x.stat().st_mtime, reverse=True):
        mfile = p / "meta.json"
        if p.is_dir() and mfile.exists() and (p / "runner.js").exists():
            try:
                m = json.loads(mfile.read_text(encoding="utf-8"))
                owner = str(m.get("owner") or "").strip().lower()
                if not owner or owner != caller:
                    continue
                runs.append({
                    "run_id": m["run_id"],
                    "title": m["title"],
                    "duration": m["duration"],
                    "aspect_ratio": m.get("aspect_ratio", "9:16"),
                    "clips_count": m.get("clips_count", 0),
                    "beats_count": m.get("beats_count", 0),
                    "provider": m.get("provider", ""),
                    "model": m.get("model", ""),
                    "prompt": m.get("prompt", ""),
                    "created_at": m.get("created_at", ""),
                    "preview_url": f"/preview/{m['run_id']}",
                })
            except Exception:
                continue
    return {"runs": runs[:20]}


@app.get("/api/studio/runs/{run_id}/blueprint")
async def api_get_run_blueprint(run_id: str, _user: dict = Depends(require_verified_access)):
    """Return ONLY sanitized storyMeta and undo/redo flags (NEVER raw plan or JS source)."""
    rdir = safe_run_dir(run_id)
    meta = verify_dir_owner(rdir, "meta.json", _user)
    job_state = _load_hidden_job_state(rdir)
    history = job_state.get("history") or []
    h_idx = int(job_state.get("history_index") or 0)
    return {
        "run_id": run_id,
        "meta": meta,
        "story_meta": job_state.get("story_meta") or {},
        "can_undo": h_idx > 0,
        "can_redo": bool(history) and h_idx < len(history) - 1,
    }


@app.get("/api/studio/sandbox-module/{run_id}")
async def api_get_sandbox_module(run_id: str, token: str = ""):
    """Deliver comment-stripped STORY_MODULE strictly inside closed IIFE to sandbox='allow-scripts' iframe via short-lived HMAC token."""
    _verify_sandbox_token(token, run_id)
    rdir = safe_run_dir(run_id)
    script_path = rdir / "story_module.js"
    if not script_path.exists():
        raise HTTPException(status_code=404, detail="Sandbox module not found.")
    raw_mod = script_path.read_text(encoding="utf-8")
    wrapped_js = _wrap_story_module_for_sandbox(raw_mod)
    return Response(
        content=wrapped_js,
        media_type="application/javascript; charset=utf-8",
        headers={
            "Cache-Control": "no-store, private",
            "X-Content-Type-Options": "nosniff",
        },
    )


# ---------------------------------------------------------------------------
# Isolated Preview Runner (Executes Video Engine in Right Preview Pane)
# ---------------------------------------------------------------------------
@app.get("/preview/{run_id}", response_class=HTMLResponse)
async def preview_run_html(run_id: str, request: Request):
    user = get_current_user(request)
    if not user:
        return HTMLResponse("<h3>Please sign in with Google on the home page to view this video preview.</h3>", status_code=401)
    if not is_user_access_verified(request, user):
        return HTMLResponse("<h3>Access locked: please verify your Name and Unique ID first.</h3>", status_code=403)
    rdir = safe_run_dir(run_id)
    if not (rdir / "runner.js").exists():
        raise HTTPException(status_code=404, detail="Preview not found.")
    meta = verify_dir_owner(rdir, "meta.json", user)

    audio_script = ""
    if meta.get("audio_file"):
        audio_script = f'window.__AUTO_AUDIO_URL__ = "/api/studio/runs/{run_id}/audio-file";'

    sandbox_token = _mint_sandbox_token(run_id, user.get("email") or "", ttl_sec=300)
    sandbox_url = f"/api/studio/sandbox-module/{run_id}?token={urllib.parse.quote(sandbox_token)}"

    html = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Video Preview</title>
  <style>
    html, body {{ margin: 0; padding: 0; width: 100%; height: 100%; background: #06090f; overflow: hidden; }}
  </style>
</head>
<body oncontextmenu="return false;">
  <script>
    window.__STUDIO_EMBEDDED__ = true;
    window.__STUDIO_RUN_ID__ = {json.dumps(run_id)};
    window.__SANDBOX_MODULE_URL__ = {json.dumps(sandbox_url)};
    {audio_script}
  </script>
  <script src="/preview/{run_id}/engine.js"></script>
</body>
</html>"""
    return HTMLResponse(content=html, headers={"Cache-Control": "no-store, private"})


@app.get("/preview/{run_id}/engine.js")
async def preview_run_engine_js(run_id: str, request: Request):
    user = get_current_user(request)
    if not user:
        raise HTTPException(status_code=401, detail="Unauthorized")
    if not is_user_access_verified(request, user):
        raise HTTPException(status_code=403, detail="Access ID verification required.")
    rdir = safe_run_dir(run_id)
    rfile = rdir / "runner.js"
    if not rfile.exists():
        raise HTTPException(status_code=404, detail="Engine runner not found.")
    verify_dir_owner(rdir, "meta.json", user)
    return FileResponse(
        str(rfile),
        media_type="application/javascript; charset=utf-8",
        headers={"Cache-Control": "no-store, private"},
    )



# ---------------------------------------------------------------------------
# Routes: Header URL Extractor Popup (YouTube / Instagram Reel -> Video, Audio, Story)
# ---------------------------------------------------------------------------
def _find_ytdlp_cmd() -> Optional[list[str]]:
    if shutil.which("yt-dlp"):
        return ["yt-dlp"]
    if importlib.util.find_spec("yt_dlp") is not None:
        return [sys.executable, "-m", "yt_dlp"]
    return None


def _run_subprocess(cmd: list[str], timeout: int = 240) -> subprocess.CompletedProcess:
    return subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
    )


def _format_srt_from_beats(beats: list[dict[str, Any]]) -> str:
    def _ts(sec: float) -> str:
        c = max(0.0, float(sec))
        h = int(c // 3600)
        m = int((c % 3600) // 60)
        s = int(c % 60)
        ms = int(round((c - int(c)) * 1000))
        return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"

    lines = []
    for i, b in enumerate(beats, start=1):
        lines.append(f"{i}\n{_ts(b.get('start', 0))} --> {_ts(b.get('end', 2))}\n{b.get('text', '').strip()}\n")
    return "\n".join(lines)


@app.post("/api/extract/run")
async def api_extract_from_url(
    req: ExtractUrlReq,
    request: Request,
    user: dict = Depends(require_verified_access),
    response: Response = None,
):
    url = req.url.strip()
    if not re.match(r"^https?://", url, re.I):
        raise HTTPException(status_code=400, detail="Please enter a valid http/https YouTube or Instagram Reel URL.")
    parsed_in = urllib.parse.urlparse(url)
    in_host = (parsed_in.netloc or "").lower()
    own_host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc or "").lower()
    if not in_host or in_host in {own_host, "indexing-flow.onrender.com"} or in_host.startswith("localhost") or in_host.startswith("127.0.0.1"):
        raise HTTPException(status_code=400, detail="Please enter a valid YouTube or Instagram Reel video link (not this studio website URL).")

    ytdlp = _find_ytdlp_cmd()
    if not ytdlp:
        raise HTTPException(status_code=500, detail="yt-dlp is not installed on the server.")

    job_id = f"ext_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}"
    jdir = PROJECTS_DIR / job_id
    jdir.mkdir(parents=True, exist_ok=True)
    (jdir / "ext_meta.json").write_text(
        json.dumps({"job_id": job_id, "owner": user["email"], "created_at": datetime.now().isoformat(timespec="seconds")}, indent=2),
        encoding="utf-8",
    )

    # 1. Download video + audio (preferring browser-compatible H.264 + AAC, merging via FFmpeg)
    ffmpeg_bin = _find_ffmpeg_cmd()
    ffprobe_bin = _find_ffprobe_cmd(ffmpeg_bin)
    out_tpl = str(jdir / "video.%(ext)s")
    dl_cmd = [*ytdlp, "--no-playlist", "--no-check-certificates", "--write-info-json"]
    if ffmpeg_bin:
        dl_cmd.extend([
            "--ffmpeg-location", ffmpeg_bin,
            "-f", "bv*[vcodec^=avc]+ba[acodec^=mp4a]/bv*[ext=mp4]+ba[ext=m4a]/bv*+ba/b[ext=mp4]/b",
            "--merge-output-format", "mp4",
        ])
    else:
        dl_cmd.extend(["-f", "b[ext=mp4]/b"])
    dl_cmd.extend(["-o", out_tpl, url])
    res = await asyncio.to_thread(_run_subprocess, dl_cmd, 240)
    if res.returncode != 0:
        shutil.rmtree(jdir, ignore_errors=True)
        err_msg = (res.stderr or res.stdout or "Download failed")[-700:]
        raise HTTPException(status_code=400, detail=f"URL download error: {err_msg}")

    video_file = next(
        (f for f in jdir.iterdir() if f.name.startswith("video.") and f.suffix.lower() in {".mp4", ".mkv", ".webm", ".mov"}),
        None,
    )
    if not video_file:
        shutil.rmtree(jdir, ignore_errors=True)
        raise HTTPException(status_code=500, detail="Downloaded video file not found.")

    title = "Extracted Video"
    duration = 0.0
    source_expects_audio: Optional[bool] = None
    info_file = next((f for f in jdir.iterdir() if f.name.endswith(".info.json")), None)
    if info_file and info_file.exists():
        try:
            info = json.loads(info_file.read_text(encoding="utf-8"))
            title = str(info.get("title") or title)[:80]
            duration = float(info.get("duration") or 0.0)
            req_fmts = info.get("requested_formats") or []
            if req_fmts:
                source_expects_audio = any(str(f.get("acodec") or "none") != "none" for f in req_fmts)
            elif info.get("acodec") is not None:
                source_expects_audio = str(info.get("acodec")) != "none"
            elif info.get("formats"):
                source_expects_audio = any(str(f.get("acodec") or "none") != "none" for f in info["formats"])
        except Exception:
            pass

    probe = await asyncio.to_thread(_inspect_media_streams, video_file, ffmpeg_bin, ffprobe_bin)
    if duration <= 0.0 and probe["duration"] > 0.0:
        duration = probe["duration"]

    # If downloaded video lacks audio, try fetching audio stream separately & merging with FFmpeg
    if not probe["has_audio"] and ffmpeg_bin:
        sep_tpl = str(jdir / "sep_audio.%(ext)s")
        await asyncio.to_thread(
            _run_subprocess,
            [*ytdlp, "--no-playlist", "--no-check-certificates", "-f", "ba[ext=m4a]/ba[acodec!=none]/ba", "-o", sep_tpl, url],
            120,
        )
        sep_aud = next((f for f in jdir.iterdir() if f.name.startswith("sep_audio.") and f.stat().st_size > 100), None)
        if sep_aud:
            merged_p = jdir / "video_merged.mp4"
            v_codec_args = ["-c:v", "copy"] if probe["video_codec"] in {"h264", "avc1", "hevc", "h265"} else ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20"]
            merge_cmd = [
                ffmpeg_bin, "-nostdin", "-y",
                "-i", str(video_file), "-i", str(sep_aud),
                "-map", "0:v:0", "-map", "1:a:0",
                *v_codec_args, "-c:a", "aac", "-b:a", "192k",
                "-shortest", "-movflags", "+faststart", str(merged_p),
            ]
            rm = await asyncio.to_thread(_run_subprocess, merge_cmd, 180)
            if rm.returncode == 0 and merged_p.exists() and merged_p.stat().st_size > 1000:
                m_probe = await asyncio.to_thread(_inspect_media_streams, merged_p, ffmpeg_bin, ffprobe_bin)
                if m_probe["has_video"] and m_probe["has_audio"]:
                    final_mp4 = jdir / "video.mp4"
                    if video_file != final_mp4:
                        video_file.unlink(missing_ok=True)
                    merged_p.replace(final_mp4)
                    video_file = final_mp4
                    probe = m_probe
                    if duration <= 0.0 and probe["duration"] > 0.0:
                        duration = probe["duration"]

    # Ensure container is MP4 and audio codec is universally playable (AAC/MP3)
    if ffmpeg_bin and probe["has_video"] and probe["has_audio"]:
        needs_remux = (
            video_file.suffix.lower() != ".mp4"
            or probe["audio_codec"] not in {"aac", "mp3", "mp4a"}
        )
        if needs_remux:
            compat_p = jdir / "video_compat.mp4"
            v_args = ["-c:v", "copy"] if probe["video_codec"] in {"h264", "avc1"} else ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20"]
            a_args = ["-c:a", "copy"] if probe["audio_codec"] in {"aac", "mp3", "mp4a"} else ["-c:a", "aac", "-b:a", "192k"]
            rc = await asyncio.to_thread(
                _run_subprocess,
                [ffmpeg_bin, "-nostdin", "-y", "-i", str(video_file), *v_args, *a_args, "-movflags", "+faststart", str(compat_p)],
                180,
            )
            if rc.returncode == 0 and compat_p.exists() and compat_p.stat().st_size > 1000:
                c_probe = await asyncio.to_thread(_inspect_media_streams, compat_p, ffmpeg_bin, ffprobe_bin)
                if c_probe["has_video"] and c_probe["has_audio"]:
                    final_mp4 = jdir / "video.mp4"
                    if video_file != final_mp4:
                        video_file.unlink(missing_ok=True)
                    compat_p.replace(final_mp4)
                    video_file = final_mp4
                    probe = c_probe

    # Verify final MP4 contains audio if the source was expected to have audio
    if source_expects_audio is True and not probe["has_audio"]:
        shutil.rmtree(jdir, ignore_errors=True)
        raise HTTPException(
            status_code=500,
            detail="Extracted video is missing an audio stream (FFmpeg merge/verification failed). Verify FFmpeg availability on the server.",
        )

    # 2. Extract standalone audio tracks (unconditional FFmpeg -> PyAV -> pure-Python MP4 AAC -> yt-dlp fallback)
    audio_mp3: Optional[Path] = None
    audio_wav: Optional[Path] = None
    if ffmpeg_bin:
        wav_p = jdir / "audio.wav"
        mp3_p = jdir / "audio.mp3"
        m4a_p = jdir / "audio.m4a"
        r1 = await asyncio.to_thread(_run_subprocess, [ffmpeg_bin, "-nostdin", "-y", "-i", str(video_file), "-vn", "-ac", "1", "-ar", "16000", str(wav_p)], 120)
        if duration <= 0.0:
            duration = _parse_ffmpeg_duration(r1.stderr or "")
        if r1.returncode == 0 and wav_p.exists() and wav_p.stat().st_size > 100:
            audio_wav = wav_p
            probe["has_audio"] = True
        r2 = await asyncio.to_thread(_run_subprocess, [ffmpeg_bin, "-nostdin", "-y", "-i", str(video_file), "-vn", "-b:a", "192k", str(mp3_p)], 120)
        if r2.returncode == 0 and mp3_p.exists() and mp3_p.stat().st_size > 100:
            audio_mp3 = mp3_p
            probe["has_audio"] = True
            probe["audio_codec"] = probe["audio_codec"] or "mp3"
        else:
            r3 = await asyncio.to_thread(_run_subprocess, [ffmpeg_bin, "-nostdin", "-y", "-i", str(video_file), "-vn", "-c:a", "copy", str(m4a_p)], 120)
            if r3.returncode == 0 and m4a_p.exists() and m4a_p.stat().st_size > 100:
                audio_mp3 = m4a_p
                probe["has_audio"] = True
                probe["audio_codec"] = probe["audio_codec"] or "aac"

    if not audio_wav and not audio_mp3:
        wav_pyav = jdir / "audio.wav"
        ok_pyav, pyav_dur = await asyncio.to_thread(_extract_audio_with_pyav, video_file, wav_pyav)
        if duration <= 0.0 and pyav_dur > 0.0:
            duration = pyav_dur
        if ok_pyav:
            audio_wav = wav_pyav
            probe["has_audio"] = True
            probe["audio_codec"] = probe["audio_codec"] or "pcm_s16le"

    if not audio_mp3 and video_file.suffix.lower() in {".mp4", ".m4v", ".mov"}:
        aac_p = jdir / "audio.aac"
        ok_aac, mp4_dur = await asyncio.to_thread(_demux_mp4_aac_and_duration, video_file, aac_p)
        if duration <= 0.0 and mp4_dur > 0.0:
            duration = mp4_dur
        if ok_aac and aac_p.exists() and aac_p.stat().st_size > 100:
            audio_mp3 = aac_p
            probe["has_audio"] = True
            probe["audio_codec"] = probe["audio_codec"] or "aac"

    if not audio_mp3 and not audio_wav:
        aud_tpl = str(jdir / "audio_only.%(ext)s")
        await asyncio.to_thread(_run_subprocess, [*ytdlp, "--no-playlist", "--no-check-certificates", "-f", "ba[ext=m4a]/ba[acodec!=none]/ba", "-o", aud_tpl, url], 120)
        aud_dl = next((f for f in jdir.iterdir() if f.name.startswith("audio_only.")), None)
        if aud_dl and aud_dl.stat().st_size > 100:
            audio_mp3 = aud_dl
            probe["has_audio"] = True

    if probe["has_audio"] and not audio_mp3 and not audio_wav:
        shutil.rmtree(jdir, ignore_errors=True)
        raise HTTPException(
            status_code=500,
            detail="The video contains an audio stream, but standalone audio extraction failed.",
        )

    audio_for_ai = audio_mp3 or audio_wav or video_file
    mime_map = {
        ".mp3": "audio/mpeg",
        ".wav": "audio/wav",
        ".m4a": "audio/mp4",
        ".aac": "audio/aac",
        ".webm": "audio/webm",
        ".mp4": "video/mp4",
        ".ogg": "audio/ogg",
    }
    mime = mime_map.get(audio_for_ai.suffix.lower(), "audio/mpeg")

    # 3. Transcribe Audio -> Story Text + Timed Beats via connected Gemini
    lang_hint = {
        "hi": "Hindi (हिंदी देवनागरी)",
        "en": "English",
        "auto": "the exact spoken language (Hindi/Hinglish/English as spoken)",
    }.get(req.language, "the exact spoken language")

    transcript_text = ""
    beats: list[dict[str, Any]] = []
    transcribe_err = ""

    try:
        audio_bytes = audio_for_ai.read_bytes()
        if len(audio_bytes) > 19 * 1024 * 1024:
            raise HTTPException(status_code=400, detail="Audio file exceeds 19MB; please use a shorter clip, Reel, or Shorts URL.")
        b64 = base64.b64encode(audio_bytes).decode("ascii")
        tr_prompt = (
            f"Listen carefully to this audio/video and transcribe every spoken word accurately in {lang_hint}. "
            "Return ONLY valid JSON with this schema:\n"
            '{"title": "Short title", "full_story": "Complete clean story paragraph/lines", '
            '"beats": [{"start": 0.0, "end": 3.5, "text": "Spoken line"}]}'
        )
        payload = {
            "contents": [{
                "role": "user",
                "parts": [
                    {"text": tr_prompt},
                    {"inline_data": {"mime_type": mime, "data": b64}},
                ],
            }],
            "generationConfig": {"temperature": 0.2, "responseMimeType": "application/json"},
        }
        ai_resp, _ = await _call_gemini_raw(MODEL_CATALOG["gemini"]["models"][0], payload, user)
        raw_txt, _ = _extract_gemini_text(ai_resp)
        parsed = parse_json_from_llm(raw_txt)
        beats = parsed.get("beats") or []
        transcript_text = (parsed.get("full_story") or "\n".join(str(b.get("text", "")).strip() for b in beats)).strip()
        if parsed.get("title") and title == "Extracted Video":
            title = str(parsed["title"])[:80]
    except Exception as exc:
        transcribe_err = str(getattr(exc, "detail", None) or exc)

    story_txt_path = jdir / "story.txt"
    story_txt_path.write_text(transcript_text or "(Transcription failed)", encoding="utf-8")

    srt_text = _format_srt_from_beats(beats) if beats else ""
    srt_path = jdir / "subtitles.srt"
    srt_path.write_text(srt_text or "1\n00:00:00,000 --> 00:00:03,000\n" + (transcript_text or "No speech detected") + "\n", encoding="utf-8")
    maybe_update_oauth_cookie(response, user, request)

    return {
        "job_id": job_id,
        "title": title,
        "duration": round(duration, 1),
        "has_audio": probe["has_audio"],
        "audio_codec": probe["audio_codec"],
        "video_codec": probe["video_codec"],
        "video_url": f"/api/extract/{job_id}/file/{video_file.name}",
        "audio_mp3_url": f"/api/extract/{job_id}/file/{audio_mp3.name}" if audio_mp3 else None,
        "audio_wav_url": f"/api/extract/{job_id}/file/{audio_wav.name}" if audio_wav else None,
        "txt_url": f"/api/extract/{job_id}/file/story.txt",
        "srt_url": f"/api/extract/{job_id}/file/subtitles.srt",
        "transcript_text": transcript_text,
        "transcribe_error": transcribe_err,
    }


@app.get("/api/extract/{job_id}/file/{filename}")
async def api_extract_get_file(job_id: str, filename: str, download: int = 0, _user: dict = Depends(require_verified_access)):
    jdir = safe_run_dir(job_id)
    verify_dir_owner(jdir, "ext_meta.json", _user)
    clean_name = Path(filename).name
    target = (jdir / clean_name).resolve()
    if target.parent != jdir or not target.exists():
        raise HTTPException(status_code=404, detail="Extracted file not found.")
    if download:
        return FileResponse(str(target), filename=clean_name, headers={"Cache-Control": "no-store, private"})
    return FileResponse(str(target), headers={"Cache-Control": "no-store, private"})
