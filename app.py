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
import contextvars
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
from fastapi import Depends, FastAPI, File, Form, HTTPException, Request, Response, UploadFile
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

def _load_local_dotenv() -> None:
    env_path = Path(__file__).resolve().parent / ".env"
    if not env_path.is_file():
        return
    try:
        for raw_line in env_path.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            if line.startswith("export "):
                line = line[7:].strip()
            k, v = line.split("=", 1)
            key = k.strip()
            if not key:
                continue
            val = v.strip()
            if len(val) >= 2 and val[0] == val[-1] and val[0] in ("'", '"'):
                val = val[1:-1]
            os.environ.setdefault(key, val)
    except Exception:
        pass


_load_local_dotenv()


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
CHATS_DIR = DATA_DIR / "chats"
SOCIAL_THUMBS_DIR = DATA_DIR / "social_thumbs"
SECRET_FILE = DATA_DIR / ".studio_secret"
CONFIG_FILE = DATA_DIR / ".studio_config.json"
TOKENS_FILE = DATA_DIR / ".studio_tokens.json"
ACCESS_FILE = DATA_DIR / ".studio_access.json"

STATIC_DIR.mkdir(parents=True, exist_ok=True)
PROJECTS_DIR.mkdir(parents=True, exist_ok=True)
CHATS_DIR.mkdir(parents=True, exist_ok=True)
SOCIAL_THUMBS_DIR.mkdir(parents=True, exist_ok=True)
CHAT_RETENTION_DAYS = 14
CHAT_RETENTION_MS = CHAT_RETENTION_DAYS * 24 * 60 * 60 * 1000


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


_REMOTE_SYNC_LOCK = threading.Lock()
_REMOTE_LATEST_PAYLOADS: dict[str, str] = {}


def _supabase_credentials() -> tuple[str, str, str]:
    url = (os.environ.get("SUPABASE_URL") or "").strip().rstrip("/")
    key = (
        os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
        or os.environ.get("SUPABASE_SECRET_KEY")
        or ""
    ).strip()
    table = (os.environ.get("SUPABASE_STORE_TABLE") or "studio_store").strip() or "studio_store"
    return url, key, table


def _supabase_headers(sb_key: str, extra: Optional[dict[str, str]] = None) -> dict[str, str]:
    """Build PostgREST headers; opaque sb_secret_ keys must NOT be sent as Bearer JWTs."""
    headers: dict[str, str] = {"apikey": sb_key}
    if sb_key and not sb_key.startswith("sb_"):
        headers["Authorization"] = f"Bearer {sb_key}"
    if extra:
        headers.update(extra)
    return headers


def _remote_cloud_provider() -> str:
    sb_url, sb_key, _ = _supabase_credentials()
    if sb_url and sb_key:
        return "supabase"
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
        if prov == "supabase":
            sb_url, sb_key, sb_table = _supabase_credentials()
            r = httpx.get(
                f"{sb_url}/rest/v1/{urllib.parse.quote(sb_table, safe='')}",
                params={"select": "data", "key": f"eq.{key_name}", "limit": "1"},
                headers=_supabase_headers(sb_key, {"Accept": "application/json"}),
                timeout=8.0,
            )
            if r.status_code == 200:
                rows = r.json()
                if isinstance(rows, list) and rows:
                    parsed = rows[0].get("data")
                    return parsed if isinstance(parsed, dict) else None
        elif prov == "upstash":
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
    with _REMOTE_SYNC_LOCK:
        _REMOTE_LATEST_PAYLOADS[key_name] = raw

    def _worker():
        with _REMOTE_SYNC_LOCK:
            latest_raw = _REMOTE_LATEST_PAYLOADS.get(key_name, raw)
        try:
            if prov == "supabase":
                sb_url, sb_key, sb_table = _supabase_credentials()
                latest_obj = json.loads(latest_raw)
                httpx.post(
                    f"{sb_url}/rest/v1/{urllib.parse.quote(sb_table, safe='')}",
                    params={"on_conflict": "key"},
                    headers=_supabase_headers(sb_key, {
                        "Content-Type": "application/json",
                        "Prefer": "resolution=merge-duplicates,return=minimal",
                    }),
                    json=[{
                        "key": key_name,
                        "data": latest_obj,
                        "updated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                    }],
                    timeout=8.0,
                )
            elif prov == "upstash":
                url = os.environ["UPSTASH_REDIS_REST_URL"].rstrip("/")
                tok = os.environ["UPSTASH_REDIS_REST_TOKEN"].strip()
                httpx.post(
                    f"{url}/set/{urllib.parse.quote(key_name)}",
                    headers={"Authorization": f"Bearer {tok}"},
                    content=latest_raw.encode("utf-8"),
                    timeout=8.0,
                )
            elif prov == "gist":
                gid = os.environ["GITHUB_GIST_ID"].strip()
                tok = os.environ["GITHUB_TOKEN"].strip()
                httpx.patch(
                    f"https://api.github.com/gists/{gid}",
                    headers={"Authorization": f"Bearer {tok}", "Accept": "application/vnd.github+json"},
                    json={"files": {key_name: {"content": latest_raw}}},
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
                    data.setdefault("key_pool_meta", {})
                    data.setdefault("admin_links", [])
                    data.setdefault("deleted_admin_links", [])
                    data.setdefault("user_links", {})
                    data.setdefault("creator_showcase", {
                        "badge": "Official Creator Channels",
                        "title": "Follow on Social Media",
                        "subtitle": "Watch our latest AI videos & reels directly from our official channels."
                    })
                    data.setdefault("social_links", [
                        {
                            "id": "soc_youtube_default",
                            "platform": "youtube",
                            "name": "YouTube Channel",
                            "handle": "@zuppo.ai4",
                            "url": "https://www.youtube.com/@zuppo.ai4",
                            "tagline": "Watch 4K AI Story Shorts & Animations"
                        },
                        {
                            "id": "soc_instagram_default",
                            "platform": "instagram",
                            "name": "Instagram Reels",
                            "handle": "@zuppo.ai4",
                            "url": "https://www.instagram.com/zuppo.ai4/",
                            "tagline": "Daily Viral AI Story Reels & Behind-the-Scenes"
                        }
                    ])
                    data.setdefault("deleted_social_links", [])
                    data.setdefault("featured_videos", [])
                    data.setdefault("deleted_featured_videos", [])
                    return data
            except Exception:
                continue
        return {
            "oauth": {},
            "models": {},
            "user_models": {},
            "server_key_pools": {},
            "key_pool_meta": {},
            "admin_links": [],
            "deleted_admin_links": [],
            "user_links": {},
            "creator_showcase": {
                "badge": "Official Creator Channels",
                "title": "Follow on Social Media",
                "subtitle": "Watch our latest AI videos & reels directly from our official channels."
            },
            "social_links": [
                {
                    "id": "soc_youtube_default",
                    "platform": "youtube",
                    "name": "YouTube Channel",
                    "handle": "@zuppo.ai4",
                    "url": "https://www.youtube.com/@zuppo.ai4",
                    "tagline": "Watch 4K AI Story Shorts & Animations"
                },
                {
                    "id": "soc_instagram_default",
                    "platform": "instagram",
                    "name": "Instagram Reels",
                    "handle": "@zuppo.ai4",
                    "url": "https://www.instagram.com/zuppo.ai4/",
                    "tagline": "Daily Viral AI Story Reels & Behind-the-Scenes"
                }
            ],
            "deleted_social_links": [],
            "featured_videos": [],
            "deleted_featured_videos": [],
        }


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
    default = {"passes": {}, "email_to_code": {}, "email_accounts": {}, "verified_sessions": {}, "deleted_codes": [], "premium_codes": {}}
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
                    data.setdefault("email_accounts", {})
                    data.setdefault("verified_sessions", {})
                    data.setdefault("deleted_codes", [])
                    data.setdefault("premium_codes", {})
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
    style_access = ["2d_classic", "classic_2d", "premium"] if plan == "premium" else ["2d_classic", "classic_2d"]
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


def _normalize_provider_id(provider: str) -> str:
    pid = str(provider or "").strip().lower()
    if pid == "arena":
        return "openrouter"
    return pid


MODEL_CATALOG: dict[str, dict[str, Any]] = {
    "gemini": {
        "id": "gemini",
        "name": "Gemini (Free Flash / Multimodal)",
        "badge": "Gemini",
        "env_var": "GEMINI_API_KEY",
        "default_base_url": "https://generativelanguage.googleapis.com/v1beta",
        "models": ["gemini-3.5-flash"],
        "key_placeholder": "AIzaSy... (free at aistudio.google.com)",
        "supports_custom_base_url": False,
        "supports_vision": True,
        "is_free_tier": True,
        "group": "free",
    },
    "groq": {
        "id": "groq",
        "name": "Groq (Active Free Models)",
        "badge": "Groq",
        "env_var": "GROQ_API_KEY",
        "default_base_url": "https://api.groq.com/openai/v1",
        "models": [],  # Strictly populated from live https://api.groq.com/openai/v1/models (no dead hardcoded IDs)
        "key_placeholder": "gsk_... (free at console.groq.com)",
        "supports_custom_base_url": True,
        "supports_vision": False,
        "is_free_tier": True,
        "group": "free",
    },
    "openrouter": {
        "id": "openrouter",
        "name": "OpenRouter (Live :free Models — DeepSeek/Qwen/Llama)",
        "badge": "OpenRouter",
        "env_var": "OPENROUTER_API_KEY",
        "default_base_url": "https://openrouter.ai/api/v1",
        "models": [],  # Strictly filtered live to pricing.prompt === 0 && pricing.completion === 0
        "key_placeholder": "sk-or-v1-... (live :free models at openrouter.ai)",
        "supports_custom_base_url": True,
        "supports_vision": False,
        "is_free_tier": True,
        "group": "free",
    },
    "cerebras": {
        "id": "cerebras",
        "name": "Cerebras (Active Free Tier)",
        "badge": "Cerebras",
        "env_var": "CEREBRAS_API_KEY",
        "default_base_url": "https://api.cerebras.ai/v1",
        "models": [],
        "key_placeholder": "csk-... (free tier at cloud.cerebras.ai)",
        "supports_custom_base_url": True,
        "supports_vision": False,
        "is_free_tier": True,
        "group": "free",
    },
    "mistral": {
        "id": "mistral",
        "name": "Mistral (Active Free Tier)",
        "badge": "Mistral",
        "env_var": "MISTRAL_API_KEY",
        "default_base_url": "https://api.mistral.ai/v1",
        "models": [],
        "key_placeholder": "... (free tier at console.mistral.ai)",
        "supports_custom_base_url": True,
        "supports_vision": False,
        "is_free_tier": True,
        "group": "free",
    },
    "deepseek": {
        "id": "deepseek",
        "name": "DeepSeek Official (Paid API Key Required)",
        "badge": "DeepSeek (Paid)",
        "env_var": "DEEPSEEK_API_KEY",
        "default_base_url": "https://api.deepseek.com",
        "models": ["deepseek-chat", "deepseek-reasoner"],
        "key_placeholder": "sk-... (Paid BYOK at platform.deepseek.com)",
        "supports_custom_base_url": True,
        "supports_vision": False,
        "is_free_tier": False,
        "group": "paid",
    },
    "claude": {
        "id": "claude",
        "name": "Anthropic Claude (Paid API Key Required)",
        "badge": "Claude (Paid)",
        "env_var": "ANTHROPIC_API_KEY",
        "default_base_url": "https://api.anthropic.com",
        "models": ["claude-sonnet-4-20250514", "claude-3-7-sonnet-20250219", "claude-3-5-haiku-20241022"],
        "key_placeholder": "sk-ant-... (Paid BYOK at console.anthropic.com)",
        "supports_custom_base_url": False,
        "supports_vision": True,
        "is_free_tier": False,
        "group": "paid",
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
        "supports_vision": False,
        "is_free_tier": True,
        "group": "local",
    },
}

_POOL_RR_INDEX: dict[str, int] = {}
_KEY_COOLDOWNS: dict[str, float] = {}
_AUTO_REFRESH_LAST: dict[str, float] = {}


def _key_id_for_key(api_key: str) -> str:
    return "k_" + hashlib.sha256((api_key or "").encode("utf-8")).hexdigest()[:12]


def _default_key_meta_entry(kid: str, priority: int, label: str = "") -> dict[str, Any]:
    return {
        "id": kid,
        "label": label or f"Key #{priority}",
        "enabled": True,
        "priority": priority,
        "dailyLimit": 1500,
        "minuteLimit": 15,
        "usedToday": 0,
        "usageDate": datetime.now().strftime("%Y-%m-%d"),
        "usedThisMinute": 0,
        "minuteBucket": int(time.time() // 60),
        "totalUsed": 0,
        "totalErrors429": 0,
        "totalTokensEst": 0,
        "cooldownUntil": 0.0,
        "lastUsedAt": None,
        "lastErrorSummary": "",
        "lastStatus": "active",
    }


def _compute_key_live_status(meta: dict[str, Any], now: Optional[float] = None) -> tuple[str, int]:
    cur_t = time.time() if now is None else now
    if not meta.get("enabled", True):
        return "Disabled", 0
    if meta.get("lastStatus") == "perm_error":
        return "Permission Error (403)", 0
    daily_lim = max(1, int(meta.get("dailyLimit") or 1500))
    used_today = int(meta.get("usedToday") or 0)
    min_lim = max(1, int(meta.get("minuteLimit") or 15))
    used_min = int(meta.get("usedThisMinute") or 0)
    cd = float(meta.get("cooldownUntil") or 0.0)
    if used_today >= daily_lim or (meta.get("lastStatus") == "daily_limit" and cd > cur_t):
        return "Daily Limit Reached", max(0, int(cd - cur_t))
    if cd > cur_t:
        return f"Minute Cooldown ({max(1, int(cd - cur_t))}s)", max(1, int(cd - cur_t))
    if used_min >= min_lim:
        sec_left = max(1, 60 - int(cur_t % 60))
        return f"Minute Cooldown ({sec_left}s)", sec_left
    return "Active", 0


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


def _get_saved_provider_keys(cfg: dict[str, Any], provider: str) -> list[str]:
    pid = _normalize_provider_id(provider)
    pools = cfg.get("server_key_pools") or {}
    saved_keys = _split_api_keys_blob(pools.get(pid))
    if pid == "openrouter" and pools.get("arena"):
        for k in _split_api_keys_blob(pools.get("arena")):
            if k not in saved_keys:
                saved_keys.append(k)
    if pid == "gemini" and cfg.get("server_gemini_key"):
        for k in _split_api_keys_blob(cfg.get("server_gemini_key")):
            if k not in saved_keys:
                saved_keys.append(k)
    return saved_keys


def get_server_key_pool(provider: str) -> list[str]:
    pid = _normalize_provider_id(provider)
    meta = MODEL_CATALOG.get(pid)
    if not meta or not meta["env_var"]:
        return []
    cfg = load_config()
    raw_items = _get_saved_provider_keys(cfg, pid)

    env_single = meta["env_var"]
    for env_name in (f"{env_single}S", env_single):
        if os.environ.get(env_name):
            raw_items.extend(_split_api_keys_blob(os.environ.get(env_name)))
    if pid == "openrouter":
        for env_name in ("OPENROUTER_API_KEYS", "OPENROUTER_API_KEY", "ARENA_API_KEYS", "ARENA_API_KEY"):
            if os.environ.get(env_name):
                raw_items.extend(_split_api_keys_blob(os.environ.get(env_name)))

    seen: set[str] = set()
    unique: list[str] = []
    for k in raw_items:
        if k not in seen:
            seen.add(k)
            unique.append(k)
    return unique


def _sync_and_get_pool_records(provider: str, save_if_changed: bool = False) -> list[dict[str, Any]]:
    with _STORE_LOCK:
        cfg = load_config()
        saved_keys = _get_saved_provider_keys(cfg, provider)
        all_keys = get_server_key_pool(provider)
        meta_root = cfg.setdefault("key_pool_meta", {})
        prov_meta = meta_root.setdefault(provider, {})
        today = datetime.now().strftime("%Y-%m-%d")
        cur_min = int(time.time() // 60)
        now = time.time()
        changed = False
        records: list[dict[str, Any]] = []

        for idx, raw_key in enumerate(all_keys, start=1):
            kid = _key_id_for_key(raw_key)
            rec = prov_meta.get(kid)
            if not isinstance(rec, dict):
                rec = _default_key_meta_entry(kid, idx)
                prov_meta[kid] = rec
                changed = True
            else:
                if not rec.get("id"):
                    rec["id"] = kid
                    changed = True
                if not rec.get("label"):
                    rec["label"] = f"Key #{idx}"
                    changed = True
                if rec.get("priority") != idx and raw_key in saved_keys:
                    rec["priority"] = idx
                    changed = True
                if rec.get("usageDate") != today:
                    rec["usageDate"] = today
                    rec["usedToday"] = 0
                    rec["usedThisMinute"] = 0
                    rec["totalErrors429"] = 0
                    rec["lastStatus"] = "active"
                    rec["cooldownUntil"] = 0.0
                    rec["lastErrorSummary"] = ""
                    _KEY_COOLDOWNS.pop(kid, None)
                    changed = True
                if int(rec.get("minuteBucket") or 0) != cur_min:
                    rec["minuteBucket"] = cur_min
                    rec["usedThisMinute"] = 0
                    changed = True
                cd_mem_chk = float(_KEY_COOLDOWNS.get(kid, 0.0) or 0.0)
                cd_rec_chk = float(rec.get("cooldownUntil") or 0.0)
                if rec.get("lastStatus") not in {None, "", "active"} and cd_rec_chk <= now and cd_mem_chk <= now:
                    if rec.get("lastStatus") != "daily_limit" or int(rec.get("usedToday") or 0) < max(1, int(rec.get("dailyLimit") or 1500)):
                        rec["lastStatus"] = "active"
                        rec["cooldownUntil"] = 0.0
                        rec["lastErrorSummary"] = ""
                        changed = True

            daily_lim = max(1, int(rec.get("dailyLimit") or 1500))
            min_lim = max(1, int(rec.get("minuteLimit") or 15))
            used_today = int(rec.get("usedToday") or 0)
            used_min = int(rec.get("usedThisMinute") or 0)
            cd_mem = float(_KEY_COOLDOWNS.get(kid, 0.0) or 0.0)
            cd_eff = max(float(rec.get("cooldownUntil") or 0.0), cd_mem)
            eff_rec = {**rec, "cooldownUntil": cd_eff}
            status_lbl, cd_sec = _compute_key_live_status(eff_rec, now=now)
            records.append({
                "id": kid,
                "label": str(rec.get("label") or f"Key #{idx}"),
                "maskedKey": mask_key(raw_key),
                "source": "saved" if raw_key in saved_keys else "env",
                "enabled": bool(rec.get("enabled", True)),
                "priority": int(rec.get("priority") or idx),
                "dailyLimit": daily_lim,
                "minuteLimit": min_lim,
                "usedToday": used_today,
                "remainingToday": max(0, daily_lim - used_today),
                "usedThisMinute": used_min,
                "totalUsed": int(rec.get("totalUsed") or 0),
                "totalErrors429": int(rec.get("totalErrors429") or 0),
                "totalTokensEst": int(rec.get("totalTokensEst") or 0),
                "status": status_lbl,
                "cooldownSecLeft": cd_sec,
                "lastUsedAt": rec.get("lastUsedAt"),
                "lastErrorSummary": str(rec.get("lastErrorSummary") or ""),
                "_raw_key": raw_key,
            })

        records.sort(key=lambda r: (0 if r["source"] == "saved" else 1, r["priority"]))
        if changed and save_if_changed:
            save_config(cfg)
        return records


def _record_pool_key_usage(provider: str, api_key: str, tokens_est: int = 0) -> int:
    if not api_key:
        return 0
    kid = _key_id_for_key(api_key)
    today = datetime.now().strftime("%Y-%m-%d")
    cur_min = int(time.time() // 60)
    now_iso = datetime.now().isoformat(timespec="seconds")
    priority_num = 1
    with _STORE_LOCK:
        cfg = load_config()
        saved_keys = get_server_key_pool(provider)
        if api_key in saved_keys:
            priority_num = saved_keys.index(api_key) + 1
        prov_meta = cfg.setdefault("key_pool_meta", {}).setdefault(provider, {})
        rec = prov_meta.get(kid)
        if not isinstance(rec, dict):
            rec = _default_key_meta_entry(kid, priority_num)
            prov_meta[kid] = rec
        if rec.get("usageDate") != today:
            rec["usageDate"] = today
            rec["usedToday"] = 0
        if int(rec.get("minuteBucket") or 0) != cur_min:
            rec["minuteBucket"] = cur_min
            rec["usedThisMinute"] = 0
        rec["usedToday"] = int(rec.get("usedToday") or 0) + 1
        rec["usedThisMinute"] = int(rec.get("usedThisMinute") or 0) + 1
        rec["totalUsed"] = int(rec.get("totalUsed") or 0) + 1
        rec["totalTokensEst"] = int(rec.get("totalTokensEst") or 0) + max(0, int(tokens_est or 0))
        rec["lastUsedAt"] = now_iso
        rec["lastStatus"] = "active"
        rec["lastErrorSummary"] = ""
        rec["cooldownUntil"] = 0.0
        _KEY_COOLDOWNS.pop(kid, None)
        save_config(cfg)
    return priority_num


def _record_pool_key_error(provider: str, api_key: str, status_code: int, err_text: str) -> float:
    if not api_key:
        return 0.0
    kid = _key_id_for_key(api_key)
    today = datetime.now().strftime("%Y-%m-%d")
    now = time.time()
    low = (err_text or "").lower()
    is_daily = any(
        k in low
        for k in (
            "perday",
            "per day",
            "daily",
            "requests_per_day",
            "rpd",
            "plan and billing",
            "limit: 0",
            "limit:0",
            "free_tier_requests",
        )
    )
    is_transient = status_code in {502, 503, 504} or any(
        k in low for k in ("high demand", "overloaded", "unavailable", "try again")
    )
    is_quota = (not is_transient) and (
        status_code == 429
        or any(k in low for k in ("resource_exhausted", "quota", "rate limit", "limit exceeded", "perminute"))
    )
    is_perm = status_code in {401, 403}

    if is_daily:
        # Cool down until midnight (min 1h, max 24h)
        tomorrow = (datetime.now() + timedelta(days=1)).replace(hour=0, minute=1, second=0, microsecond=0)
        cooldown_sec = max(3600.0, min(86400.0, (tomorrow - datetime.now()).total_seconds()))
        next_status = "daily_limit"
    elif is_quota:
        cooldown_sec = 65.0
        next_status = "minute_cooldown"
    elif is_perm:
        cooldown_sec = 300.0
        next_status = "perm_error"
    else:
        cooldown_sec = 20.0
        next_status = "transient_cooldown"

    summary = f"HTTP {status_code}: {(err_text or '')[:140]}"
    _KEY_COOLDOWNS[kid] = now + cooldown_sec
    with _STORE_LOCK:
        cfg = load_config()
        saved_keys = get_server_key_pool(provider)
        prio = (saved_keys.index(api_key) + 1) if api_key in saved_keys else 1
        prov_meta = cfg.setdefault("key_pool_meta", {}).setdefault(provider, {})
        rec = prov_meta.get(kid)
        if not isinstance(rec, dict):
            rec = _default_key_meta_entry(kid, prio)
            prov_meta[kid] = rec
        if rec.get("usageDate") != today:
            rec["usageDate"] = today
            rec["usedToday"] = 0
        if is_quota or is_daily:
            rec["totalErrors429"] = int(rec.get("totalErrors429") or 0) + 1
        rec["cooldownUntil"] = now + cooldown_sec
        rec["lastStatus"] = next_status
        rec["lastErrorSummary"] = summary
        save_config(cfg)
    return cooldown_sec


def _record_user_key_stats(user: Optional[dict[str, Any]], provider: str, ok: bool, err_summary: str = "") -> None:
    email = str((user or {}).get("email") or "").strip().lower()
    if not email:
        return
    today = datetime.now().strftime("%Y-%m-%d")
    with _STORE_LOCK:
        cfg = load_config()
        um = cfg.get("user_models", {}).get(email, {}).get(provider)
        if not isinstance(um, dict):
            return
        if um.get("usageDate") != today:
            um["usageDate"] = today
            um["usedToday"] = 0
        if ok:
            um["usedToday"] = int(um.get("usedToday") or 0) + 1
            um["totalUsed"] = int(um.get("totalUsed") or 0) + 1
            um["lastUsedAt"] = datetime.now().isoformat(timespec="seconds")
            um["lastErrorSummary"] = ""
        else:
            um["lastErrorSummary"] = (err_summary or "")[:140]
        save_config(cfg)


def _record_user_last_key_source(user: Optional[dict[str, Any]], source_label: str) -> None:
    email = str((user or {}).get("email") or "").strip().lower()
    if not email or not source_label:
        return
    with _STORE_LOCK:
        store = load_access_store()
        code_norm = str(store.get("email_to_code", {}).get(email) or "").strip().upper()
        rec = store.get("passes", {}).get(code_norm) if code_norm else None
        if isinstance(rec, dict):
            rec["last_key_source"] = source_label
            rec["last_login_at"] = datetime.now().isoformat(timespec="seconds")
            save_access_store(store)


def _ordered_pool_keys(provider: str) -> list[str]:
    pid = _normalize_provider_id(provider)
    records = _sync_and_get_pool_records(pid, save_if_changed=True)
    if not records:
        return []
    enabled = [r for r in records if r["enabled"]]
    healthy_recs: list[dict[str, Any]] = []
    cooling_recs: list[dict[str, Any]] = []
    for r in enabled:
        over_daily = r["usedToday"] >= r["dailyLimit"]
        over_min = r["usedThisMinute"] >= r["minuteLimit"]
        in_cd = r["cooldownSecLeft"] > 0 or r["status"] in {"Permission Error (403)", "Daily Limit Reached"}
        if not over_daily and not over_min and not in_cd:
            healthy_recs.append(r)
        else:
            cooling_recs.append(r)

    healthy_recs.sort(key=lambda r: (1 if r["lastErrorSummary"] else 0, r["usedThisMinute"], r["usedToday"], r["priority"]))
    if len(healthy_recs) > 1:
        rr = _POOL_RR_INDEX.get(pid, 0) % len(healthy_recs)
        _POOL_RR_INDEX[pid] = (rr + 1) % len(healthy_recs)
        # Rotate only within the best error-free tier so healthy keys share load evenly
        best_err_flag = 1 if healthy_recs[0]["lastErrorSummary"] else 0
        top_tier = [r for r in healthy_recs if (1 if r["lastErrorSummary"] else 0) == best_err_flag]
        rest_tier = [r for r in healthy_recs if (1 if r["lastErrorSummary"] else 0) != best_err_flag]
        if len(top_tier) > 1:
            rot = rr % len(top_tier)
            top_tier = top_tier[rot:] + top_tier[:rot]
        healthy_recs = top_tier + rest_tier

    cooling_recs.sort(key=lambda r: (1 if r["status"] == "Daily Limit Reached" else 0, r["cooldownSecLeft"], r["priority"]))
    return [r["_raw_key"] for r in (healthy_recs + cooling_recs)]


def _mark_key_cooldown(api_key: str, seconds: float = 60.0) -> None:
    if not api_key:
        return
    _KEY_COOLDOWNS[_key_id_for_key(api_key)] = time.time() + seconds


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
    provider = _normalize_provider_id(provider)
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
    um_dict = cfg_user_models.get(user_email, {}) if user_email else {}
    saved = um_dict.get(provider) or (um_dict.get("arena") if provider == "openrouter" else {}) or {}
    user_key = str(saved.get("api_key") or "").strip()
    pool_keys = get_server_key_pool(provider)
    api_key = user_key or (pool_keys[0] if pool_keys else "")
    base_url = (saved.get("base_url") or meta["default_base_url"]).strip()
    selectable = _get_selectable_models_for_provider(provider, cfg)
    fallback_m = selectable[0] if selectable else (meta["models"][0] if meta["models"] else "")
    selected_model = (saved.get("model") or fallback_m).strip()
    if selectable and selected_model not in selectable:
        selected_model = selectable[0]
    if provider == "gemini":
        selected_model = normalize_gemini_model_name(selected_model or "gemini-3.5-flash")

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


class AdminCreatePremiumCodeReq(BaseModel):
    label: str = Field("", max_length=80)
    validity_days: int = Field(30, ge=1, le=3650)
    max_uses: int = Field(1, ge=1, le=500)
    locked_email: str = Field("", max_length=120)
    code: Optional[str] = Field(None, max_length=64)


class RedeemPremiumCodeReq(BaseModel):
    code: str = Field(..., min_length=4, max_length=64)


class AdminUpdatePoolMetaReq(BaseModel):
    provider: str = Field("gemini")
    key_id: str
    label: Optional[str] = Field(None, max_length=60)
    daily_limit: Optional[int] = Field(None, ge=1, le=500000)
    minute_limit: Optional[int] = Field(None, ge=1, le=5000)
    enabled: Optional[bool] = None


class AdminReorderPoolReq(BaseModel):
    provider: str = Field("gemini")
    key_id: str
    direction: str = Field("up", pattern="^(up|down)$")


class AdminResetPoolStatsReq(BaseModel):
    provider: str = Field("gemini")
    key_id: str = "all"


class AdminTestPoolKeyReq(BaseModel):
    provider: str = Field("gemini")
    key_id: str


class AdminRenewPassReq(BaseModel):
    days: int = Field(30, ge=1, le=3650)


class AdminGeminiKeyReq(BaseModel):
    api_key: str = Field("", max_length=4000)


class AdminKeyPoolsReq(BaseModel):
    gemini: str = Field("", max_length=8000)
    groq: str = Field("", max_length=8000)
    openrouter: str = Field("", max_length=8000)
    cerebras: str = Field("", max_length=8000)
    mistral: str = Field("", max_length=8000)
    deepseek: str = Field("", max_length=8000)
    claude: str = Field("", max_length=8000)
    arena: str = Field("", max_length=8000)


class CustomLinkReq(BaseModel):
    title: str = Field(..., min_length=1, max_length=40)
    url: str = Field(..., min_length=3, max_length=600)
    icon: str = Field("", max_length=12)


class SocialLinkReq(BaseModel):
    platform: str = Field("youtube", max_length=32)
    name: str = Field(..., min_length=1, max_length=40)
    handle: str = Field("", max_length=40)
    url: str = Field(..., min_length=3, max_length=600)
    tagline: str = Field("", max_length=90)


class CreatorShowcaseMetaReq(BaseModel):
    badge: str = Field("Official Creator Channels", min_length=1, max_length=50)
    title: str = Field("Watch Our AI Videos & Creations", min_length=1, max_length=80)
    subtitle: str = Field("", max_length=240)


class FeaturedVideoReq(BaseModel):
    platform: str = Field("instagram", max_length=24)
    title: str = Field(..., min_length=1, max_length=60)
    instagram_url: str = Field(..., min_length=3, max_length=600)
    thumb_url: str = Field("", max_length=600)
    preview_video_url: str = Field("", max_length=600)
    duration: str = Field("0:30 • 4K", max_length=30)
    tag: str = Field("Reel", max_length=30)


class AdminRefreshModelsReq(BaseModel):
    provider: Optional[str] = None
    test_models: bool = True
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
    style_tier: str = "2d_classic"
    mode: str = "auto"
    job_id: Optional[str] = None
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


class StudioChatReq(BaseModel):
    message: str = Field(..., min_length=1, max_length=6000)
    provider: str = "gemini"
    model: Optional[str] = None
    lang: str = "english"
    story: str = Field("", max_length=12000)
    prompt: str = Field("", max_length=6000)
    active_run_id: Optional[str] = None
    reference_ids: list[str] = Field(default_factory=list)
    history: list[dict[str, Any]] = Field(default_factory=list)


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


class EmailAuthReq(BaseModel):
    email: str
    password: str


def _hash_password_pbkdf2(password: str, salt_hex: Optional[str] = None) -> tuple[str, str]:
    salt = bytes.fromhex(salt_hex) if salt_hex else secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 200_000).hex()
    return salt.hex(), digest


@app.post("/api/auth/email")
async def api_email_auth(req: EmailAuthReq, request: Request, response: Response):
    email = str(req.email or "").strip().lower()
    pw = str(req.password or "")
    if not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", email):
        raise HTTPException(status_code=400, detail="Please enter a valid email address.")
    if len(pw) < 6:
        raise HTTPException(status_code=400, detail="Password must be at least 6 characters.")

    store = load_access_store()
    accounts = store.setdefault("email_accounts", {})
    existing = accounts.get(email)
    if isinstance(existing, dict) and existing.get("salt") and existing.get("hash"):
        _, check_hash = _hash_password_pbkdf2(pw, str(existing["salt"]))
        if not hmac.compare_digest(check_hash, str(existing["hash"])):
            raise HTTPException(status_code=401, detail="Invalid email or password.")
        display_name = str(existing.get("name") or email.split("@")[0].replace(".", " ").title())
        existing["last_login_at"] = datetime.now().isoformat(timespec="seconds")
    else:
        salt_hex, pw_hash = _hash_password_pbkdf2(pw)
        display_name = email.split("@")[0].replace(".", " ").replace("_", " ").title() or "User"
        accounts[email] = {
            "email": email,
            "name": display_name,
            "salt": salt_hex,
            "hash": pw_hash,
            "created_at": datetime.now().isoformat(timespec="seconds"),
            "last_login_at": datetime.now().isoformat(timespec="seconds"),
        }
    save_access_store(store)

    user = {
        "sid": secrets.token_urlsafe(18),
        "email": email,
        "name": display_name,
        "picture": "",
        "auth_type": "email",
        "iat": int(time.time()),
    }
    set_session_cookie(response, user, secure=is_https_request(request))
    pass_rec = _resolve_user_pass_record(request, user)
    verified = bool(pass_rec and not _is_pass_expired(pass_rec))
    quota = _get_pass_quota_info(pass_rec) if verified else None
    return {
        "ok": True,
        "authenticated": True,
        "access_verified": verified,
        "user": sanitize_public_user(user),
        "quota": quota,
    }


@app.get("/api/auth/status")
async def api_auth_status(request: Request, response: Response = None):
    if response is not None:
        response.headers["Cache-Control"] = "no-store, private"
    user = get_current_user(request)
    needs_google_reauth = False
    user_email = (user.get("email") or "").strip().lower() if user else ""
    cfg_snap = load_config()
    saved_user_gem = str(cfg_snap.get("user_models", {}).get(user_email, {}).get("gemini", {}).get("api_key") or "").strip() if user_email else ""
    saved_admin_gem = _get_saved_provider_keys(cfg_snap, "gemini")
    env_gem_present = any(bool(os.environ.get(en, "").strip()) for en in ("GEMINI_APIS", "GEMINI_API_KEYS", "GEMINI_API_KEY"))
    if saved_user_gem:
        gemini_key_source = "user_key"
    elif saved_admin_gem:
        gemini_key_source = "admin_pool"
    elif env_gem_present:
        gemini_key_source = "env"
    else:
        gemini_key_source = "none"
    gemini_api_key_configured = gemini_key_source != "none"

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
                    elif user.get("_oauth_revoked") and not gemini_api_key_configured:
                        needs_google_reauth = True
                elif not gemini_api_key_configured:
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
        "style_access": quota.get("style_access", ["2d_classic", "classic_2d"]) if quota else ["2d_classic", "classic_2d"],
        "quota": quota,
        "google_oauth_configured": bool(cid and csec),
        "google_project_configured": bool(gcp_proj),
        "needs_google_reauth": needs_google_reauth,
        "gemini_api_key_configured": gemini_api_key_configured,
        "gemini_key_source": gemini_key_source,
        "has_user_gemini_key": bool(saved_user_gem),
        "admin_api_available": bool(saved_admin_gem or env_gem_present),
        "gemini_auth_mode": "api_key",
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
    body { margin:0; min-height:100vh; display:grid; place-items:center; padding:20px; background:#17181b; color:#f4f4f5; }
    .card { width:100%; max-width:400px; background:#1e1f24; border:1px solid rgba(255,255,255,0.1); border-radius:18px; padding:24px; display:flex; flex-direction:column; gap:14px; box-shadow:0 24px 60px rgba(0,0,0,0.65); }
    .hdr { display:flex; align-items:center; gap:10px; }
    .logo { width:36px; height:36px; border-radius:10px; background:#27282d; border:1px solid rgba(255,255,255,0.14); color:#ffffff; display:grid; place-items:center; font-size:18px; }
    h1 { margin:0; font-size:18px; font-weight:700; }
    label { display:block; font-size:11.5px; color:#a1a1aa; font-weight:600; margin-bottom:5px; }
    input { width:100%; background:#131417; border:1px solid rgba(255,255,255,0.14); color:#f4f4f5; border-radius:9px; padding:10px 12px; font-size:13.5px; }
    input:focus { outline:none; border-color:rgba(255,255,255,0.36); }
    .btn { width:100%; background:#2b2d34; border:1px solid rgba(255,255,255,0.16); color:#ffffff; font-size:13.5px; font-weight:600; padding:11px 14px; border-radius:10px; cursor:pointer; transition:background 0.15s ease; }
    .btn:hover { background:#383a42; }
    .err { font-size:12px; padding:9px 11px; border-radius:9px; background:rgba(239,68,68,0.14); border:1px solid rgba(239,68,68,0.45); color:#fca5a5; display:none; }
    a.back { text-align:center; font-size:12px; color:#d4d4d8; text-decoration:none; }
    a.back:hover { color:#ffffff; }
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
    body { margin:0; background:#17181b; color:#f4f4f5; min-height:100vh; }
    header { height:54px; background:#17181b; border-bottom:1px solid rgba(255,255,255,0.09); padding:0 20px; display:flex; align-items:center; justify-content:space-between; }
    .brand { display:flex; align-items:center; gap:10px; font-weight:700; font-size:15px; color:#ffffff; }
    .ver-pill { font-size:10.5px; font-weight:500; color:#d4d4d8; background:#222429; border:1px solid rgba(255,255,255,0.12); padding:2px 8px; border-radius:99px; }
    .logo { width:32px; height:32px; border-radius:9px; background:#24262b; border:1px solid rgba(255,255,255,0.12); color:#ffffff; display:grid; place-items:center; font-size:16px; }
    .wrap { max-width:1440px; margin:0 auto; padding:16px; display:flex; gap:16px; align-items:flex-start; }
    .sidebar { width:228px; flex-shrink:0; background:#17181b; border:1px solid rgba(255,255,255,0.1); border-radius:14px; padding:10px; display:flex; flex-direction:column; gap:4px; position:sticky; top:16px; }
    .nav-btn { width:100%; background:transparent; border:1px solid transparent; color:rgba(255,255,255,0.86); padding:10px 11px; border-radius:10px; font-size:13px; font-weight:500; cursor:pointer; display:flex; align-items:center; justify-content:space-between; gap:8px; text-align:left; transition:background 0.14s ease, border-color 0.14s ease, color 0.14s ease; }
    .nav-lbl-wrap { display:inline-flex; align-items:center; gap:9px; min-width:0; }
    .nav-btn svg, header svg { display:block; flex-shrink:0; color:#ffffff; }
    .nav-btn:hover { background:#27282d; border-color:rgba(255,255,255,0.12); color:#ffffff; }
    .nav-btn.active { background:#2c2e34; border-color:rgba(255,255,255,0.18); color:#ffffff; font-weight:600; }
    .nav-cnt { font-size:10.5px; font-weight:600; background:#222429; color:#e4e4e7; border:1px solid rgba(255,255,255,0.12); padding:1px 7px; border-radius:99px; }
    .main-area { flex:1; min-width:0; display:flex; flex-direction:column; gap:14px; }
    .tab-pane { display:none; flex-direction:column; gap:14px; }
    .tab-pane.active { display:flex; }
    .kpi-grid { display:grid; grid-template-columns:repeat(4,1fr); gap:12px; }
    .kpi-card { background:#1e1f24; border:1px solid rgba(255,255,255,0.1); border-radius:12px; padding:14px; display:flex; flex-direction:column; gap:4px; cursor:pointer; transition:border-color 0.15s ease, background 0.15s ease; }
    .kpi-card:hover { background:#26282e; border-color:rgba(255,255,255,0.22); }
    .kpi-lbl { font-size:11px; color:#a1a1aa; font-weight:600; display:flex; align-items:center; gap:6px; }
    .kpi-val { font-size:15.5px; font-weight:700; color:#ffffff; }
    .kpi-sub { font-size:11px; color:#a1a1aa; }
    .overview-grid { display:grid; grid-template-columns:1fr 1fr; gap:14px; }
    @media (max-width:920px) {
      .wrap { flex-direction:column; }
      .sidebar { width:100%; position:static; flex-direction:row; overflow-x:auto; padding:8px; }
      .nav-btn { width:auto; white-space:nowrap; }
      .kpi-grid { grid-template-columns:repeat(2,1fr); }
      .overview-grid { grid-template-columns:1fr; }
    }
    @media (max-width:560px) { .kpi-grid { grid-template-columns:1fr; } }
    .card { background:#1e1f24; border:1px solid rgba(255,255,255,0.1); border-radius:14px; padding:18px; display:flex; flex-direction:column; gap:12px; min-width:0; }
    .card-hdr { display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; }
    h2 { margin:0; font-size:15px; font-weight:700; color:#ffffff; display:flex; align-items:center; gap:7px; }
    .fld-lbl { font-size:11.5px; color:#a1a1aa; font-weight:600; margin-bottom:4px; display:block; }
    .row { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
    input, select, textarea { background:#131417; border:1px solid rgba(255,255,255,0.14); color:#f4f4f5; border-radius:8px; padding:8px 10px; font-size:12.5px; }
    input { flex:1; min-width:130px; }
    input:focus, select:focus, textarea:focus { outline:none; border-color:rgba(255,255,255,0.34); }
    .btn { background:#2d2f36; border:1px solid rgba(255,255,255,0.14); color:#ffffff; font-size:12px; font-weight:600; padding:8px 13px; border-radius:8px; cursor:pointer; text-decoration:none; display:inline-flex; align-items:center; justify-content:center; gap:6px; white-space:nowrap; transition:background 0.14s ease, border-color 0.14s ease; }
    .btn:hover { background:#3a3d46; border-color:rgba(255,255,255,0.24); }
    .btn.sec { background:#24262b; border:1px solid rgba(255,255,255,0.12); color:#f4f4f5; }
    .btn.sec:hover { background:#303239; border-color:rgba(255,255,255,0.22); }
    .btn.amber { background:linear-gradient(135deg,#f59e0b,#ea580c); border:none; color:#111215; font-weight:700; }
    .btn.amber:hover { filter:brightness(1.08); }
    .btn.green { background:#16a34a; border:none; color:#fff; }
    .btn.green:hover { background:#15803d; }
    .btn.danger { background:#991b1b; border:none; color:#fff; }
    .btn.danger:hover { background:#b91c1c; }
    .btn.sm { padding:5px 9px; font-size:11.5px; border-radius:7px; }
    .msg { font-size:12px; padding:9px 12px; border-radius:9px; background:#141518; border:1px solid rgba(255,255,255,0.12); color:#e4e4e7; }
    .msg.ok { border-color:rgba(34,197,94,0.45); color:#86efac; background:rgba(22,163,74,0.08); }
    .msg.err { border-color:rgba(239,68,68,0.45); color:#fca5a5; background:rgba(239,68,68,0.08); }
    .hidden { display:none !important; }
    .table-wrap { overflow-x:auto; }
    table { width:100%; border-collapse:collapse; font-size:12.5px; }
    th, td { text-align:left; padding:9px 8px; border-bottom:1px solid rgba(255,255,255,0.07); vertical-align:middle; }
    th { color:#a1a1aa; font-size:11px; font-weight:600; white-space:nowrap; text-transform:uppercase; letter-spacing:0.03em; }
    .pill { display:inline-flex; align-items:center; gap:4px; padding:2px 9px; border-radius:99px; font-size:11px; font-weight:600; white-space:nowrap; }
    .pill.unused { background:rgba(255,255,255,0.08); color:#e4e4e7; border:1px solid rgba(255,255,255,0.16); }
    .pill.locked { background:rgba(245,158,11,0.15); color:#fde68a; border:1px solid rgba(245,158,11,0.32); }
    .pill.revoked { background:rgba(239,68,68,0.15); color:#fca5a5; border:1px solid rgba(239,68,68,0.32); }
    .pill.ok { background:rgba(34,197,94,0.15); color:#86efac; border:1px solid rgba(34,197,94,0.35); }
    .pill.prem { background:linear-gradient(135deg,rgba(245,158,11,0.2),rgba(236,72,153,0.18)); color:#fde68a; border:1px solid rgba(245,158,11,0.4); }
    code.id-code { background:#222429; border:1px solid rgba(255,255,255,0.14); padding:3px 7px; border-radius:6px; font-family:ui-monospace,monospace; font-size:11.5px; color:#fbbf24; white-space:nowrap; }
    .menu-wrap { position:relative; display:inline-block; }
    .menu-pop { position:absolute; right:0; top:calc(100% + 5px); z-index:40; min-width:170px; background:#1e1f24; border:1px solid rgba(255,255,255,0.16); border-radius:10px; padding:5px; box-shadow:0 12px 30px rgba(0,0,0,0.65); display:flex; flex-direction:column; gap:3px; }
    .menu-item { width:100%; background:transparent; border:none; color:#f4f4f5; text-align:left; padding:7px 9px; border-radius:7px; font-size:12px; font-weight:500; cursor:pointer; display:flex; align-items:center; gap:7px; }
    .menu-item:hover { background:#2b2d34; }
    .menu-item.danger { color:#fca5a5; }
    .drawer-box { background:#141518; border:1px solid rgba(255,255,255,0.12); border-radius:10px; padding:10px; display:flex; flex-direction:column; gap:8px; }
    .acc-list { display:flex; flex-direction:column; gap:8px; }
    .user-acc-card { background:#141518; border:1px solid rgba(255,255,255,0.12); border-radius:11px; overflow:hidden; }
    .user-acc-hdr { width:100%; background:transparent; border:none; color:#f4f4f5; padding:11px 14px; display:flex; align-items:center; justify-content:space-between; gap:10px; cursor:pointer; text-align:left; }
    .user-acc-hdr:hover { background:#25272d; }
    .user-acc-left { display:flex; align-items:center; gap:8px; flex-wrap:wrap; min-width:0; }
    .user-acc-right { display:flex; align-items:center; gap:10px; flex-shrink:0; font-size:12px; color:#a1a1aa; }
    .user-acc-chev { font-size:12px; color:#a1a1aa; transition:transform 0.15s ease; }
    .user-acc-card.open .user-acc-chev { transform:rotate(180deg); color:#ffffff; }
    .user-acc-body { display:none; padding:14px; border-top:1px solid rgba(255,255,255,0.1); background:#191a1e; flex-direction:column; gap:12px; }
    .user-acc-card.open .user-acc-body { display:flex; }
    .acc-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(240px,1fr)); gap:10px; }
    .acc-field { background:#141518; border:1px solid rgba(255,255,255,0.1); border-radius:8px; padding:8px 10px; display:flex; flex-direction:column; gap:4px; }
    .acc-lbl { font-size:10.5px; font-weight:600; color:#a1a1aa; text-transform:uppercase; letter-spacing:0.03em; }
    .acc-val { font-size:12px; font-weight:500; color:#f4f4f5; word-break:break-word; }
    .key-card-list { width:100%; }
    .key-prog-track { width:56px; height:5px; background:#27282d; border-radius:99px; overflow:hidden; display:inline-block; vertical-align:middle; margin-left:6px; }
    .key-prog-fill { height:100%; background:linear-gradient(90deg,#38bdf8,#4ade80); }
    .key-prog-fill.warn { background:linear-gradient(90deg,#f59e0b,#ef4444); }
    .quick-row { display:flex; align-items:center; justify-content:space-between; font-size:12.5px; color:#cbd5e1; padding:6px 0; border-bottom:1px solid rgba(255,255,255,0.05); }
    .quick-row:last-child { border-bottom:none; }
    .disc-toggle { width:100%; background:transparent; border:none; color:#cbd5e1; font-size:12.5px; font-weight:700; display:flex; align-items:center; justify-content:space-between; cursor:pointer; padding:0; }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <div class="logo">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
      </div>
      <span>Zuppo AI — Admin Panel</span>
      <span class="ver-pill">Auto-Pool Active</span>
    </div>
    <div class="row">
      <a class="btn sec sm" href="/">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>
        <span>Back to Studio</span>
      </a>
      <button class="btn danger sm" id="adminLogoutBtn" type="button">Sign Out</button>
    </div>
  </header>
  <div class="wrap">
    <aside class="sidebar" id="adminSidebar">
      <button class="nav-btn active" type="button" data-tab="overview"><span class="nav-lbl-wrap"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/></svg><span>Overview</span></span></button>
      <button class="nav-btn" type="button" data-tab="keys"><span class="nav-lbl-wrap"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/></svg><span>API Keys</span></span><span class="nav-cnt" id="navKeysCount">0</span></button>
      <button class="nav-btn" type="button" data-tab="add-user"><span class="nav-lbl-wrap"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/><line x1="20" y1="8" x2="20" y2="14"/><line x1="23" y1="11" x2="17" y2="11"/></svg><span>Add User</span></span></button>
      <button class="nav-btn" type="button" data-tab="users"><span class="nav-lbl-wrap"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg><span>Users</span></span><span class="nav-cnt" id="navUsersCount">0</span></button>
      <button class="nav-btn" type="button" data-tab="codes"><span class="nav-lbl-wrap"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg><span>Codes</span></span><span class="nav-cnt" id="navCodesCount">0</span></button>
      <button class="nav-btn" type="button" data-tab="links"><span class="nav-lbl-wrap"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg><span>Sidebar Links</span></span><span class="nav-cnt" id="navLinksCount">0</span></button>
      <button class="nav-btn" type="button" data-tab="socials"><span class="nav-lbl-wrap"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg><span>Social Showcase</span></span><span class="nav-cnt" id="navSocialsCount">0</span></button>
    </aside>

    <main class="main-area">
      <div class="msg hidden" id="createMsg"></div>

      <!-- TAB: OVERVIEW -->
      <div class="tab-pane active" id="tab-overview">
        <section class="kpi-grid">
          <div class="kpi-card" data-jump="users">
            <div class="kpi-lbl">🎫 Total Active Passes</div>
            <div class="kpi-val" id="kpiPassesVal">0 Passes</div>
            <div class="kpi-sub" id="kpiPassesSub">0 Free • 0 Premium</div>
          </div>
          <div class="kpi-card" data-jump="keys">
            <div class="kpi-lbl">🔑 Key Pool Status</div>
            <div class="kpi-val" id="kpiKeysVal">0 Active Keys</div>
            <div class="kpi-sub" id="kpiKeysSub">No keys configured</div>
          </div>
          <div class="kpi-card" data-jump="keys">
            <div class="kpi-lbl">📈 API Usage Today</div>
            <div class="kpi-val" id="kpiUsageVal">0 / 0 requests</div>
            <div class="kpi-sub" id="kpiUsageSub">Auto-reset daily</div>
          </div>
          <div class="kpi-card" data-jump="codes">
            <div class="kpi-lbl">⚡ Active Codes</div>
            <div class="kpi-val" id="kpiCodesVal">0 / 0 Uses</div>
            <div class="kpi-sub" id="kpiCodesSub">0 Active Codes</div>
          </div>
        </section>

        <div class="overview-grid">
          <section class="card">
            <div class="card-hdr">
              <h2>⚙ System Status</h2>
            </div>
            <div class="quick-row">
              <span>⇄ Auto-Shift on 429 / Limit</span>
              <span class="pill ok">ON</span>
            </div>
            <div class="quick-row">
              <span>↻ Daily Auto-Reset &amp; Refresh</span>
              <span class="pill ok">ACTIVE</span>
            </div>
            <div class="quick-row">
              <span>● Provider Health</span>
              <span id="quickHealthVal" style="font-size:12px;font-weight:700;color:#86efac;">Checking...</span>
            </div>
          </section>

          <section class="card">
            <div class="card-hdr">
              <h2>⚡ Quick Actions</h2>
            </div>
            <div class="row">
              <button class="btn green" type="button" data-jump="keys">🔑 Manage API Keys</button>
              <button class="btn amber" type="button" data-jump="add-user">🎫 Add New User</button>
              <button class="btn sec" type="button" data-jump="users">👥 View Users</button>
              <button class="btn sec" type="button" data-jump="codes">💎 Generate Code</button>
            </div>
          </section>
        </div>
      </div>

      <!-- TAB: API KEYS -->
      <div class="tab-pane" id="tab-keys">
        <section class="card">
          <div class="card-hdr">
            <div>
              <h2>🔑 Multi-Provider Key Pool</h2>
              <div id="gemStatusMsg" style="font-size:12px;color:#94a3b8;margin-top:2px;">Checking pool...</div>
            </div>
            <div class="row" style="gap:6px;">
              <button class="btn sec sm" id="resetAllPoolStatsBtn" type="button">↻ Reset Stats</button>
              <div class="menu-wrap">
                <button class="btn sec sm" id="poolMenuBtn" type="button">⋮ Options ▾</button>
                <div class="menu-pop hidden" id="poolMenuPop">
                  <button class="menu-item danger" id="clearPoolKeyBtn" type="button">🗑 Clear Provider Keys</button>
                </div>
              </div>
            </div>
          </div>

          <div class="row">
            <select id="poolProviderSelect" style="flex:1;min-width:220px;">
              <option value="gemini">Google Gemini (Free Flash / Multimodal)</option>
              <option value="groq">Groq — console.groq.com</option>
              <option value="openrouter">OpenRouter — :free Models</option>
              <option value="cerebras">Cerebras (Free Tier)</option>
              <option value="mistral">Mistral (Free Tier)</option>
              <option value="deepseek">DeepSeek (Paid)</option>
              <option value="claude">Anthropic Claude (Paid)</option>
            </select>
            <button class="btn green" id="savePoolKeyBtn" type="button">+ Add Keys</button>
            <label style="font-size:12px;color:#cbd5e1;display:inline-flex;align-items:center;gap:5px;">
              <input type="checkbox" id="testModelsChk" checked style="min-width:auto;flex:0;" /> Test Model
            </label>
            <button class="btn sec" id="refreshModelsBtn" type="button">🔄 Refresh Models</button>
          </div>

          <textarea id="serverPoolInput" rows="2" placeholder="+ Paste API key(s) here (comma/line separated)..." style="width:100%;font-family:ui-monospace,monospace;font-size:12px;"></textarea>

          <div id="savedPoolKeysWrap" class="key-card-list"></div>

          <div id="discoveredModelsWrap" style="padding:10px 12px;background:#141518;border:1px solid rgba(255,255,255,0.1);border-radius:10px;"></div>
        </section>
      </div>

      <!-- TAB: ADD USER -->
      <div class="tab-pane" id="tab-add-user">
        <section class="card" style="max-width:680px;">
          <div class="card-hdr">
            <h2>🎫 Generate User Pass</h2>
          </div>
          <div>
            <span class="fld-lbl">Full Name</span>
            <input type="text" id="newUserName" placeholder="John Doe" style="width:100%;" />
          </div>
          <div>
            <span class="fld-lbl">Unique Pass ID</span>
            <div class="row">
              <input type="text" id="newUserCode" placeholder="Leave blank or click Generate ID" />
              <button class="btn sec" id="genCodeBtn" type="button">🎲 Generate ID</button>
            </div>
          </div>
          <div class="row">
            <div style="flex:1.5;min-width:170px;">
              <span class="fld-lbl">Plan</span>
              <select id="newPlanSelect" style="width:100%;">
                <option value="free" selected>Free (2D Classic • 5/day)</option>
                <option value="premium">Premium (All Styles • 10/day)</option>
              </select>
            </div>
            <div style="flex:0.8;min-width:85px;">
              <span class="fld-lbl">Downloads/Day</span>
              <input type="number" id="newDailyLimit" value="5" min="1" max="500" style="width:100%;min-width:0;" />
            </div>
            <div style="flex:0.8;min-width:85px;">
              <span class="fld-lbl">Validity (Days)</span>
              <input type="number" id="newValidityDays" value="30" min="1" max="3650" style="width:100%;min-width:0;" />
            </div>
          </div>
          <button class="btn amber" id="createPassBtn" type="button" style="padding:10px 16px;">+ Create Pass</button>
        </section>
      </div>

      <!-- TAB: ISSUED USERS -->
      <div class="tab-pane" id="tab-users">
        <section class="card">
          <div class="card-hdr">
            <h2>👥 Issued User Passes (<span id="passCount">0</span>)</h2>
            <div class="row" style="gap:6px;">
              <span class="pill unused" id="storageModePill">Auto-Vault</span>
              <div class="menu-wrap">
                <button class="btn sec sm" id="passesMenuBtn" type="button">⋮ Tools ▾</button>
                <div class="menu-pop hidden" id="passesMenuPop">
                  <button class="menu-item" id="refreshBtn" type="button">↻ Refresh</button>
                  <button class="menu-item" id="exportVaultBtn" type="button">⬇ Backup JSON</button>
                  <button class="menu-item" id="importVaultBtn" type="button">⬆ Restore JSON</button>
                </div>
              </div>
              <input type="file" id="importVaultInput" accept=".json,application/json" style="display:none;" />
            </div>
          </div>
          <input type="text" id="userSearchInput" placeholder="🔍 Search by name, pass ID, or email..." style="width:100%;" />
          <div class="acc-list" id="passesAccordionList"></div>
        </section>
      </div>

      <!-- TAB: PREMIUM CODES -->
      <div class="tab-pane" id="tab-codes">
        <section class="card">
          <div class="card-hdr">
            <h2>💎 Premium Unlock Codes (<span id="premCodeCount">0</span>)</h2>
            <button class="btn sec sm" id="toggleCodeOptsBtn" type="button">⚙ Extra Options ▾</button>
          </div>
          <div class="row">
            <div style="flex:0.8;min-width:85px;max-width:130px;">
              <span class="fld-lbl">Days</span>
              <input type="number" id="premCodeDays" value="30" min="1" max="3650" style="width:100%;min-width:0;" />
            </div>
            <div style="flex:0.8;min-width:85px;max-width:130px;">
              <span class="fld-lbl">Max Uses</span>
              <input type="number" id="premCodeMaxUses" value="1" min="1" max="500" style="width:100%;min-width:0;" />
            </div>
            <div style="align-self:flex-end;">
              <button class="btn amber" id="createPremCodeBtn" type="button">+ Generate Code</button>
            </div>
          </div>
          <div id="premCodeOptsBox" class="drawer-box hidden">
            <div class="row">
              <input type="text" id="premCodeLabel" placeholder="Note (e.g. For John)" />
              <input type="text" id="premCodeLockedEmail" placeholder="Lock email (blank = any Free user)" />
              <input type="text" id="premCodeCustom" placeholder="Custom Code/PIN (blank = auto PRM-...)" />
            </div>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Code / PIN</th>
                  <th>Note</th>
                  <th>Status</th>
                  <th>Uses</th>
                  <th>Redeemed By</th>
                  <th>Validity</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody id="premCodesTbody"></tbody>
            </table>
          </div>
        </section>
      </div>

      <!-- TAB: ADMIN GLOBAL SIDEBAR LINKS -->
      <div class="tab-pane" id="tab-links">
        <section class="card">
          <div class="card-hdr">
            <div>
              <h2>🌐 Global Sidebar Links (Visible to All Users)</h2>
              <div style="font-size:12px;color:#94a3b8;margin-top:2px;">Any URL added by Admin here appears as a quick-access icon in the left sidebar for all users and in their Profile Quick Sites.</div>
            </div>
          </div>
          <div class="row">
            <div style="flex:0.45;min-width:95px;max-width:130px;">
              <span class="fld-lbl">Icon / Emoji</span>
              <input type="text" id="adminLinkIcon" value="🌐" maxlength="8" placeholder="🌐" style="width:100%;min-width:0;text-align:center;" />
            </div>
            <div style="flex:1;min-width:150px;">
              <span class="fld-lbl">Site Name / Title</span>
              <input type="text" id="adminLinkTitle" maxlength="40" placeholder="e.g. YouTube, Canva, ChatGPT" style="width:100%;" />
            </div>
            <div style="flex:1.8;min-width:220px;">
              <span class="fld-lbl">Site URL (https://...)</span>
              <input type="text" id="adminLinkUrl" placeholder="https://www.youtube.com" style="width:100%;" />
            </div>
            <div style="align-self:flex-end;">
              <button class="btn amber" id="addAdminLinkBtn" type="button">+ Add Global Link</button>
            </div>
          </div>
          <div class="row" style="gap:6px;">
            <span style="font-size:11px;color:#94a3b8;">Quick Icons:</span>
            <button type="button" class="btn sec sm adm-emoji-pick" data-emoji="🌐">🌐</button>
            <button type="button" class="btn sec sm adm-emoji-pick" data-emoji="🎬">🎬</button>
            <button type="button" class="btn sec sm adm-emoji-pick" data-emoji="🎵">🎵</button>
            <button type="button" class="btn sec sm adm-emoji-pick" data-emoji="🖼">🖼</button>
            <button type="button" class="btn sec sm adm-emoji-pick" data-emoji="🤖">🤖</button>
            <button type="button" class="btn sec sm adm-emoji-pick" data-emoji="📝">📝</button>
            <button type="button" class="btn sec sm adm-emoji-pick" data-emoji="⚡">⚡</button>
            <button type="button" class="btn sec sm adm-emoji-pick" data-emoji="🔥">🔥</button>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Icon</th>
                  <th>Title</th>
                  <th>URL</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody id="adminLinksTbody"></tbody>
            </table>
          </div>
        </section>
      </div>

      <!-- TAB: CREATOR SOCIAL MEDIA SHOWCASE -->
      <div class="tab-pane" id="tab-socials">
        <section class="card">
          <div class="card-hdr">
            <div>
              <h2>🌟 Creator Social Media Showcase (Public &amp; Studio)</h2>
              <div style="font-size:12px;color:#94a3b8;margin-top:2px;">Add your official YouTube and Instagram channel URLs. Videos from your channels are fetched automatically (or you can add specific Shorts/Reels below).</div>
            </div>
            <button class="btn sec sm" id="syncSocialVideosBtn" type="button">🔄 Sync Channel Videos</button>
          </div>
          <div class="row">
            <div style="flex:1;min-width:160px;">
              <span class="fld-lbl">Showcase Badge</span>
              <input type="text" id="socMetaBadge" maxlength="50" placeholder="Official Creator Channels" style="width:100%;" />
            </div>
            <div style="flex:1.4;min-width:200px;">
              <span class="fld-lbl">Showcase Title</span>
              <input type="text" id="socMetaTitle" maxlength="80" placeholder="Follow on Social Media" style="width:100%;" />
            </div>
          </div>
          <div>
            <span class="fld-lbl">Short Description</span>
            <div class="row">
              <input type="text" id="socMetaSubtitle" maxlength="240" placeholder="Watch our latest AI videos & reels directly from our official channels." style="width:100%;" />
              <button class="btn sec" id="saveSocialMetaBtn" type="button">💾 Save Header</button>
            </div>
          </div>

          <hr style="border:none;border-top:1px solid rgba(255,255,255,0.08);margin:4px 0;" />

          <div class="row">
            <div style="flex:0.9;min-width:140px;">
              <span class="fld-lbl">Platform</span>
              <select id="socPlatformSelect" style="width:100%;">
                <option value="youtube">YouTube</option>
                <option value="instagram">Instagram</option>
                <option value="telegram">Telegram</option>
                <option value="facebook">Facebook</option>
                <option value="x">X (Twitter)</option>
                <option value="tiktok">TikTok</option>
                <option value="website">Website / Portfolio</option>
              </select>
            </div>
            <div style="flex:1;min-width:140px;">
              <span class="fld-lbl">Channel Name</span>
              <input type="text" id="socNameInput" maxlength="40" placeholder="e.g. YouTube Channel" style="width:100%;" />
            </div>
            <div style="flex:0.9;min-width:130px;">
              <span class="fld-lbl">Handle</span>
              <input type="text" id="socHandleInput" maxlength="40" placeholder="e.g. @zuppo.ai4" style="width:100%;" />
            </div>
          </div>
          <div class="row">
            <div style="flex:1.4;min-width:210px;">
              <span class="fld-lbl">Profile / Channel URL</span>
              <input type="text" id="socUrlInput" placeholder="https://www.youtube.com/@yourchannel" style="width:100%;" />
            </div>
            <div style="flex:1.3;min-width:180px;">
              <span class="fld-lbl">Short Video Description</span>
              <input type="text" id="socTaglineInput" maxlength="90" placeholder="Watch 4K AI Story Shorts & Animations" style="width:100%;" />
            </div>
            <div style="align-self:flex-end;">
              <button class="btn amber" id="addSocialLinkBtn" type="button">+ Add Social Channel</button>
            </div>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Platform</th>
                  <th>Channel &amp; Handle</th>
                  <th>URL</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody id="adminSocialsTbody"></tbody>
            </table>
          </div>

          <hr style="border:none;border-top:1px solid rgba(255,255,255,0.08);margin:8px 0;" />

          <div class="card-hdr">
            <div>
              <h2>🎬 Featured Video Previews (YouTube &amp; Instagram 3-Video Loop)</h2>
              <div style="font-size:12px;color:#94a3b8;margin-top:2px;">Add YouTube or Instagram videos shown 3-at-a-time in a loop inside the centered Social Showcase popup. YouTube thumbnails auto-load from YouTube URLs, or paste any sharp Thumbnail Image / MP4 Preview URL.</div>
            </div>
          </div>
          <div class="row">
            <div style="flex:0.7;min-width:130px;">
              <span class="fld-lbl">Platform</span>
              <select id="featVidPlatform" style="width:100%;">
                <option value="youtube">YouTube</option>
                <option value="instagram" selected>Instagram</option>
              </select>
            </div>
            <div style="flex:1.1;min-width:150px;">
              <span class="fld-lbl">Video Title</span>
              <input type="text" id="featVidTitle" maxlength="60" placeholder="e.g. Viral AI Story Reel" style="width:100%;" />
            </div>
            <div style="flex:1.6;min-width:200px;">
              <span class="fld-lbl">Watch URL (YouTube or Instagram)</span>
              <input type="text" id="featVidUrl" placeholder="https://www.youtube.com/shorts/... or https://www.instagram.com/reel/..." style="width:100%;" />
            </div>
          </div>
          <div class="row">
            <div style="flex:1.2;min-width:160px;">
              <span class="fld-lbl">Thumbnail Image URL (auto for YouTube)</span>
              <input type="text" id="featVidThumb" placeholder="https://... (sharp JPG/PNG thumbnail)" style="width:100%;" />
            </div>
            <div style="flex:1.2;min-width:160px;">
              <span class="fld-lbl">Optional Preview MP4 URL</span>
              <input type="text" id="featVidPreviewMp4" placeholder="https://.../sample.mp4 (optional looping clip)" style="width:100%;" />
            </div>
            <div style="flex:0.65;min-width:100px;">
              <span class="fld-lbl">Tag</span>
              <input type="text" id="featVidTag" maxlength="30" value="AI Reel" style="width:100%;" />
            </div>
            <div style="flex:0.65;min-width:100px;">
              <span class="fld-lbl">Duration</span>
              <input type="text" id="featVidDur" maxlength="30" value="0:30 • 4K" style="width:100%;" />
            </div>
            <div style="align-self:flex-end;">
              <button class="btn amber" id="addFeaturedVidBtn" type="button">+ Add Video Preview</button>
            </div>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Platform &amp; Title</th>
                  <th>Watch URL</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody id="adminFeaturedVidsTbody"></tbody>
            </table>
          </div>
        </section>
      </div>
    </main>
  </div>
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

    function switchTab(tabId) {
      document.querySelectorAll('.nav-btn[data-tab]').forEach(b => {
        b.classList.toggle('active', b.dataset.tab === tabId);
      });
      document.querySelectorAll('.tab-pane').forEach(p => {
        p.classList.toggle('active', p.id === `tab-${tabId}`);
      });
      try { localStorage.setItem('zuppo_admin_tab', tabId); } catch {}
    }
    document.querySelectorAll('.nav-btn[data-tab]').forEach(btn => {
      btn.onclick = () => switchTab(btn.dataset.tab);
    });
    document.querySelectorAll('[data-jump]').forEach(el => {
      el.onclick = () => switchTab(el.dataset.jump);
    });
    try {
      const savedTab = localStorage.getItem('zuppo_admin_tab');
      if (savedTab && document.getElementById(`tab-${savedTab}`)) switchTab(savedTab);
    } catch {}

    let msgTimer = null;
    function showMsg(txt, cls) {
      const el = $('createMsg');
      if (!el) return;
      el.textContent = txt;
      el.className = 'msg ' + (cls || '');
      el.classList.remove('hidden');
      if (msgTimer) clearTimeout(msgTimer);
      msgTimer = setTimeout(() => el.classList.add('hidden'), 8000);
    }

    document.addEventListener('click', (e) => {
      if (!e.target.closest('.menu-wrap')) {
        document.querySelectorAll('.menu-pop').forEach(m => m.classList.add('hidden'));
      }
    });
    if ($('passesMenuBtn')) {
      $('passesMenuBtn').onclick = (e) => {
        e.stopPropagation();
        $('poolMenuPop')?.classList.add('hidden');
        $('passesMenuPop')?.classList.toggle('hidden');
      };
    }
    if ($('poolMenuBtn')) {
      $('poolMenuBtn').onclick = (e) => {
        e.stopPropagation();
        $('passesMenuPop')?.classList.add('hidden');
        $('poolMenuPop')?.classList.toggle('hidden');
      };
    }
    if ($('toggleCodeOptsBtn')) {
      $('toggleCodeOptsBtn').onclick = () => {
        $('premCodeOptsBox')?.classList.toggle('hidden');
      };
    }

    let latestPoolsRecords = {};
    let latestDiscoveredModels = {};
    let latestPassesList = [];
    let latestAdminLinks = [];
    let latestSocialLinks = [];
    let modelsExpanded = false;
    const expandedKeyCaps = new Set();

    function renderAdminSocialsTable(links, meta) {
      latestSocialLinks = Array.isArray(links) ? links : [];
      if ($('navSocialsCount')) $('navSocialsCount').textContent = String(latestSocialLinks.length);
      if (meta && typeof meta === 'object') {
        if ($('socMetaBadge') && meta.badge) $('socMetaBadge').value = meta.badge;
        if ($('socMetaTitle') && meta.title) $('socMetaTitle').value = meta.title;
        if ($('socMetaSubtitle') && meta.subtitle !== undefined) $('socMetaSubtitle').value = meta.subtitle;
      }
      const tb = $('adminSocialsTbody');
      if (!tb) return;
      tb.innerHTML = '';
      if (!latestSocialLinks.length) {
        tb.innerHTML = '<tr><td colspan="4" style="color:#94a3b8;text-align:center;padding:16px;">No social media channels added yet.</td></tr>';
        return;
      }
      latestSocialLinks.forEach(item => {
        const tr = document.createElement('tr');
        const tdPlat = document.createElement('td');
        tdPlat.innerHTML = `<span class="pill ok">${String(item.platform || 'social').toUpperCase()}</span>`;
        const tdName = document.createElement('td');
        tdName.innerHTML = `<div style="font-weight:700;"></div><div style="font-size:11px;color:#94a3b8;"></div>`;
        tdName.children[0].textContent = `${item.name || ''} ${item.handle ? '(' + item.handle + ')' : ''}`;
        tdName.children[1].textContent = item.tagline || '';
        const tdUrl = document.createElement('td');
        const a = document.createElement('a');
        a.href = item.url || '#';
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = item.url || '';
        a.style.color = '#7dd3fc';
        a.style.wordBreak = 'break-all';
        tdUrl.appendChild(a);
        const tdAct = document.createElement('td');
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn danger sm';
        delBtn.textContent = '🗑 Delete';
        delBtn.onclick = async () => {
          if (!confirm(`Remove "${item.name}" from Social Showcase?`)) return;
          try {
            await api(`/api/admin/socials/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
            showMsg(`✓ Removed "${item.name}" from Social Showcase.`, 'ok');
            await loadAll();
          } catch (e) {
            showMsg(e.message, 'err');
          }
        };
        tdAct.appendChild(delBtn);
        tr.append(tdPlat, tdName, tdUrl, tdAct);
        tb.appendChild(tr);
      });
    }

    function renderAdminFeaturedVideosTable(vids) {
      const list = Array.isArray(vids) ? vids : [];
      const tb = $('adminFeaturedVidsTbody');
      if (!tb) return;
      tb.innerHTML = '';
      if (!list.length) {
        tb.innerHTML = '<tr><td colspan="3" style="color:#94a3b8;text-align:center;padding:14px;">No featured video previews added yet.</td></tr>';
        return;
      }
      list.forEach(item => {
        const tr = document.createElement('tr');
        const tdT = document.createElement('td');
        tdT.innerHTML = `<div style="font-weight:700;"></div><div style="font-size:11px;color:#94a3b8;"></div>`;
        tdT.children[0].textContent = `[${String(item.platform || 'instagram').toUpperCase()}] ${item.title || ''}`;
        tdT.children[1].textContent = `${item.tag || 'Reel'} • ${item.duration || ''}`;
        const tdU = document.createElement('td');
        const a = document.createElement('a');
        a.href = item.instagram_url || '#';
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = item.instagram_url || '';
        a.style.color = '#7dd3fc';
        a.style.wordBreak = 'break-all';
        tdU.appendChild(a);
        const tdA = document.createElement('td');
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn danger sm';
        delBtn.textContent = '🗑 Delete';
        delBtn.onclick = async () => {
          if (!confirm(`Remove "${item.title}" preview?`)) return;
          try {
            await api(`/api/admin/social-videos/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
            showMsg(`✓ Removed video preview "${item.title}".`, 'ok');
            await loadAll();
          } catch (e) {
            showMsg(e.message, 'err');
          }
        };
        tdA.appendChild(delBtn);
        tr.append(tdT, tdU, tdA);
        tb.appendChild(tr);
      });
    }

    function renderAdminLinksTable(links) {
      latestAdminLinks = Array.isArray(links) ? links : [];
      if ($('navLinksCount')) $('navLinksCount').textContent = String(latestAdminLinks.length);
      const tb = $('adminLinksTbody');
      if (!tb) return;
      tb.innerHTML = '';
      if (!latestAdminLinks.length) {
        tb.innerHTML = '<tr><td colspan="4" style="color:#94a3b8;text-align:center;padding:16px;">No global sidebar links added yet. Add one above so all users see its icon in the left sidebar.</td></tr>';
        return;
      }
      latestAdminLinks.forEach(item => {
        const tr = document.createElement('tr');
        const tdIco = document.createElement('td');
        tdIco.style.fontSize = '18px';
        tdIco.textContent = item.icon || '🌐';
        const tdTitle = document.createElement('td');
        tdTitle.style.fontWeight = '700';
        tdTitle.textContent = item.title || '';
        const tdUrl = document.createElement('td');
        const a = document.createElement('a');
        a.href = item.url || '#';
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = item.url || '';
        a.style.color = '#7dd3fc';
        a.style.wordBreak = 'break-all';
        tdUrl.appendChild(a);
        const tdAct = document.createElement('td');
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn danger sm';
        delBtn.textContent = '🗑 Delete';
        delBtn.onclick = async () => {
          if (!confirm(`Delete global link "${item.title}"?`)) return;
          try {
            await api(`/api/admin/links/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
            showMsg(`✓ Deleted global link "${item.title}".`, 'ok');
            await loadAll();
          } catch (e) {
            showMsg(e.message, 'err');
          }
        };
        tdAct.appendChild(delBtn);
        tr.append(tdIco, tdTitle, tdUrl, tdAct);
        tb.appendChild(tr);
      });
    }

    function renderDiscoveredModelsPanel() {
      const box = $('discoveredModelsWrap');
      if (!box) return;
      const pid = $('poolProviderSelect').value;
      const entry = latestDiscoveredModels[pid] || {};
      const models = entry.models || [];
      box.innerHTML = '';

      const hdrBtn = document.createElement('button');
      hdrBtn.type = 'button';
      hdrBtn.className = 'disc-toggle';
      hdrBtn.innerHTML = `<span>💎 Live Discovered Models (${models.length})</span><span style="font-size:11px;color:#64748b;font-weight:500;">${modelsExpanded ? '▲ Less' : '▾ All'}</span>`;
      hdrBtn.onclick = () => {
        modelsExpanded = !modelsExpanded;
        renderDiscoveredModelsPanel();
      };
      box.appendChild(hdrBtn);

      if (!models.length) {
        const empty = document.createElement('div');
        empty.style.cssText = 'font-size:11px;color:#64748b;margin-top:6px;';
        empty.textContent = 'No models cached yet — click Refresh Models.';
        box.appendChild(empty);
        return;
      }

      const chips = document.createElement('div');
      chips.style.cssText = 'display:flex;flex-wrap:wrap;gap:5px;margin-top:7px;';
      const showCount = modelsExpanded ? models.length : Math.min(4, models.length);
      models.slice(0, showCount).forEach(m => {
        const pill = document.createElement('span');
        const st = m.status || 'Active';
        const cls = (st.includes('Active')) ? 'ok' : (st.includes('Quota') || st.includes('Paid') ? 'locked' : 'revoked');
        pill.className = 'pill ' + cls;
        pill.style.cssText = 'font-size:10.5px;padding:2px 7px;';
        pill.textContent = m.id;
        pill.title = `${m.id} • ${st}${m.error ? ' — ' + m.error : ''}`;
        chips.appendChild(pill);
      });
      if (!modelsExpanded && models.length > 4) {
        const moreBtn = document.createElement('button');
        moreBtn.type = 'button';
        moreBtn.className = 'btn sec sm';
        moreBtn.style.cssText = 'border-radius:99px;padding:2px 8px;font-size:10.5px;';
        moreBtn.textContent = `+${models.length - 4} more`;
        moreBtn.onclick = () => {
          modelsExpanded = true;
          renderDiscoveredModelsPanel();
        };
        chips.appendChild(moreBtn);
      }
      box.appendChild(chips);
    }

    function renderSavedPoolChips() {
      renderDiscoveredModelsPanel();
      const wrap = $('savedPoolKeysWrap');
      if (!wrap) return;
      const pid = $('poolProviderSelect').value;
      const items = latestPoolsRecords[pid] || [];
      wrap.innerHTML = '';
      if (!items.length) {
        wrap.innerHTML = '<div style="font-size:11.5px;color:#64748b;padding:10px 0;">No keys for ' + pid.toUpperCase() + '.</div>';
        return;
      }

      const tblWrap = document.createElement('div');
      tblWrap.className = 'table-wrap';
      const tbl = document.createElement('table');
      tbl.innerHTML = '<thead><tr><th>Key</th><th>Today</th><th>RPM</th><th>Status</th><th>Actions</th></tr></thead>';
      const tbody = document.createElement('tbody');

      items.forEach((item, idx) => {
        const used = Number(item.usedToday || 0);
        const lim = Math.max(1, Number(item.dailyLimit || 1500));
        const pct = Math.min(100, Math.round((used / lim) * 100));

        const tr = document.createElement('tr');
        const tdKey = document.createElement('td');
        tdKey.innerHTML = `<div style="display:flex;align-items:center;gap:5px;"><span style="font-size:11px;color:#94a3b8;font-weight:700;">#${item.priority || (idx + 1)}</span><code class="id-code">${item.maskedKey}${item.source === 'env' ? ' (ENV)' : ''}</code></div>`;

        const tdUse = document.createElement('td');
        tdUse.style.whiteSpace = 'nowrap';
        tdUse.innerHTML = `<span>${used}/${lim}</span><span class="key-prog-track"><span class="key-prog-fill${pct >= 85 ? ' warn' : ''}" style="display:block;width:${pct}%;"></span></span>`;

        const tdRpm = document.createElement('td');
        tdRpm.style.whiteSpace = 'nowrap';
        tdRpm.textContent = `${item.usedThisMinute || 0}/${item.minuteLimit || 15}`;

        const tdSt = document.createElement('td');
        const stPill = document.createElement('span');
        const stLow = (item.status || 'Active').toLowerCase();
        stPill.className = 'pill ' + (stLow === 'active' ? 'ok' : (stLow.includes('cooldown') ? 'locked' : 'revoked'));
        stPill.textContent = item.status || 'Active';
        if (item.lastErrorSummary) stPill.title = item.lastErrorSummary;
        tdSt.appendChild(stPill);

        const tdAct = document.createElement('td');
        const acts = document.createElement('div');
        acts.className = 'row';
        acts.style.gap = '4px';
        acts.style.flexWrap = 'nowrap';

        const testBtn = document.createElement('button');
        testBtn.type = 'button'; testBtn.className = 'btn sec sm'; testBtn.textContent = 'Test';
        testBtn.onclick = async () => {
          testBtn.disabled = true; testBtn.textContent = '...';
          try {
            const trRes = await api('/api/admin/key-pools/test', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ provider: pid, key_id: item.id })
            });
            showMsg('✓ ' + trRes.message, 'ok');
          } catch (e) {
            showMsg('✕ ' + e.message, 'err');
          } finally {
            await loadAll();
          }
        };

        const rstBtn = document.createElement('button');
        rstBtn.type = 'button'; rstBtn.className = 'btn sec sm'; rstBtn.textContent = 'Reset';
        rstBtn.onclick = async () => {
          await api('/api/admin/key-pools/reset-stats', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ provider: pid, key_id: item.id })
          });
          await loadAll();
        };

        const capsBtn = document.createElement('button');
        capsBtn.type = 'button'; capsBtn.className = 'btn sec sm'; capsBtn.textContent = '⚙ Caps';
        capsBtn.onclick = () => {
          if (expandedKeyCaps.has(item.id)) expandedKeyCaps.delete(item.id);
          else expandedKeyCaps.add(item.id);
          renderSavedPoolChips();
        };

        acts.append(testBtn, rstBtn, capsBtn);
        if (item.source !== 'env') {
          const rmBtn = document.createElement('button');
          rmBtn.type = 'button'; rmBtn.className = 'btn danger sm'; rmBtn.textContent = '🗑';
          rmBtn.title = 'Delete key';
          rmBtn.onclick = async () => {
            if (!confirm('Remove key ' + item.maskedKey + '?')) return;
            await api('/api/admin/key-pools/remove', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ provider: pid, index: item.index })
            });
            const lv = readAdminVault();
            if (lv && lv.server_key_pools && Array.isArray(lv.server_key_pools[pid]) && item.index >= 0) {
              lv.server_key_pools[pid].splice(item.index, 1);
              if (!lv.server_key_pools[pid].length) delete lv.server_key_pools[pid];
              writeAdminVault(lv);
            }
            await loadAll();
          };
          acts.appendChild(rmBtn);
        }
        tdAct.appendChild(acts);
        tr.append(tdKey, tdUse, tdRpm, tdSt, tdAct);
        tbody.appendChild(tr);

        if (expandedKeyCaps.has(item.id) || item.lastErrorSummary) {
          if (expandedKeyCaps.has(item.id)) {
            const trExp = document.createElement('tr');
            const tdExp = document.createElement('td');
            tdExp.colSpan = 5;
            const box = document.createElement('div');
            box.className = 'drawer-box';
            const editRow = document.createElement('div');
            editRow.className = 'row';
            editRow.style.gap = '6px';
            const lblInp = document.createElement('input');
            lblInp.type = 'text'; lblInp.value = item.label || `Key #${idx + 1}`; lblInp.placeholder = 'Label';
            lblInp.style.cssText = 'min-width:85px;padding:4px 7px;font-size:11.5px;';
            const rpdInp = document.createElement('input');
            rpdInp.type = 'number'; rpdInp.value = lim; rpdInp.min = 1; rpdInp.title = 'Daily Cap';
            rpdInp.style.cssText = 'width:70px;min-width:70px;padding:4px 7px;font-size:11.5px;';
            const rpmInp = document.createElement('input');
            rpmInp.type = 'number'; rpmInp.value = item.minuteLimit || 15; rpmInp.min = 1; rpmInp.title = 'RPM Cap';
            rpmInp.style.cssText = 'width:58px;min-width:58px;padding:4px 7px;font-size:11.5px;';
            const enChk = document.createElement('input');
            enChk.type = 'checkbox'; enChk.checked = item.enabled !== false;
            enChk.style.cssText = 'width:auto;min-width:auto;flex:0;';
            const enLbl = document.createElement('label');
            enLbl.style.cssText = 'font-size:11px;color:#cbd5e1;display:inline-flex;align-items:center;gap:4px;';
            enLbl.append(enChk, document.createTextNode('On'));
            const saveMetaBtn = document.createElement('button');
            saveMetaBtn.type = 'button'; saveMetaBtn.className = 'btn green sm'; saveMetaBtn.textContent = 'Save';
            saveMetaBtn.onclick = async () => {
              await api('/api/admin/key-pools/meta', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  provider: pid,
                  key_id: item.id,
                  label: lblInp.value,
                  daily_limit: parseInt(rpdInp.value || '1500', 10),
                  minute_limit: parseInt(rpmInp.value || '15', 10),
                  enabled: enChk.checked
                })
              });
              showMsg(`✓ Updated ${item.maskedKey}`, 'ok');
              await loadAll();
            };
            editRow.append(lblInp, rpdInp, rpmInp, enLbl, saveMetaBtn);
            if (item.source !== 'env') {
              const upBtn = document.createElement('button');
              upBtn.type = 'button'; upBtn.className = 'btn sec sm'; upBtn.textContent = '↑';
              upBtn.onclick = async () => {
                await api('/api/admin/key-pools/reorder', {
                  method: 'POST', headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ provider: pid, key_id: item.id, direction: 'up' })
                });
                await loadAll();
              };
              const dnBtn = document.createElement('button');
              dnBtn.type = 'button'; dnBtn.className = 'btn sec sm'; dnBtn.textContent = '↓';
              dnBtn.onclick = async () => {
                await api('/api/admin/key-pools/reorder', {
                  method: 'POST', headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ provider: pid, key_id: item.id, direction: 'down' })
                });
                await loadAll();
              };
              editRow.append(upBtn, dnBtn);
            }
            box.appendChild(editRow);
            const statTxt = document.createElement('div');
            statTxt.style.cssText = 'font-size:10.5px;color:#64748b;';
            statTxt.textContent = `Total: ${item.totalUsed || 0} • 429s: ${item.totalErrors429 || 0} • ~Tok: ${item.totalTokensEst || 0}`;
            box.appendChild(statTxt);
            if (item.lastErrorSummary) {
              const errEl = document.createElement('div');
              errEl.style.cssText = 'font-size:10.5px;color:#fca5a5;';
              errEl.textContent = item.lastErrorSummary;
              box.appendChild(errEl);
            }
            tdExp.appendChild(box);
            trExp.appendChild(tdExp);
            tbody.appendChild(trExp);
          } else if (item.lastErrorSummary) {
            const trErr = document.createElement('tr');
            const tdErr = document.createElement('td');
            tdErr.colSpan = 5;
            tdErr.style.cssText = 'font-size:10.5px;color:#fca5a5;background:rgba(239,68,68,0.06);padding:4px 6px;';
            tdErr.textContent = item.lastErrorSummary;
            trErr.appendChild(tdErr);
            tbody.appendChild(trErr);
          }
        }
      });

      tbl.appendChild(tbody);
      tblWrap.appendChild(tbl);
      wrap.appendChild(tblWrap);
    }
    $('poolProviderSelect').onchange = renderSavedPoolChips;

    const ADMIN_VAULT_KEY = 'zuppo_admin_vault_v1';
    let vaultAutoRestoredOnce = false;
    const expandedUsers = new Set();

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

    function mergeServerPools(prevPools, srvPools) {
      const merged = {};
      const allPids = new Set([
        ...Object.keys(prevPools && typeof prevPools === 'object' ? prevPools : {}),
        ...Object.keys(srvPools && typeof srvPools === 'object' ? srvPools : {})
      ]);
      allPids.forEach(pid => {
        const srvArr = Array.isArray(srvPools && srvPools[pid]) ? srvPools[pid] : [];
        const prevArr = Array.isArray(prevPools && prevPools[pid]) ? prevPools[pid] : [];
        const combined = [...srvArr];
        prevArr.forEach(k => { if (k && !combined.includes(k)) combined.push(k); });
        if (combined.length) merged[pid] = combined;
      });
      return merged;
    }

    function syncVaultFromServer(data) {
      const prev = readAdminVault() || { passes: {}, email_to_code: {}, premium_codes: {}, server_key_pools: {}, key_pool_meta: {} };
      const srvPasses = data.passes || [];
      const nextPasses = {};
      srvPasses.forEach(p => { if (p && p.code) nextPasses[p.code] = p; });
      const nextPcodes = {};
      (data.premium_codes || []).forEach(c => { if (c && c.code) nextPcodes[c.code] = c; });
      const vault = {
        passes: nextPasses,
        email_to_code: data.email_to_code || {},
        premium_codes: nextPcodes,
        server_key_pools: mergeServerPools(prev.server_key_pools, data.raw_pools),
        key_pool_meta: data.key_pool_meta || prev.key_pool_meta || {},
        admin_links: Array.isArray(data.admin_links) ? data.admin_links : (prev.admin_links || []),
        deleted_admin_links: Array.isArray(data.deleted_admin_links) ? data.deleted_admin_links : (prev.deleted_admin_links || []),
        creator_showcase: data.creator_showcase || prev.creator_showcase || {},
        social_links: Array.isArray(data.social_links) ? data.social_links : (prev.social_links || []),
        deleted_social_links: Array.isArray(data.deleted_social_links) ? data.deleted_social_links : (prev.deleted_social_links || []),
        featured_videos: Array.isArray(data.featured_videos) ? data.featured_videos : (prev.featured_videos || []),
        deleted_featured_videos: Array.isArray(data.deleted_featured_videos) ? data.deleted_featured_videos : (prev.deleted_featured_videos || []),
        updated_at: new Date().toISOString()
      };
      writeAdminVault(vault);
      return vault;
    }

    function renderPremiumCodes(codes) {
      const tb = $('premCodesTbody');
      $('premCodeCount').textContent = String((codes || []).length);
      if ($('navCodesCount')) $('navCodesCount').textContent = String((codes || []).length);
      if (!tb) return;
      tb.innerHTML = '';
      if (!codes || !codes.length) {
        tb.innerHTML = '<tr><td colspan="7" style="color:#64748b;text-align:center;padding:18px;">No Premium unlock codes generated yet.</td></tr>';
        return;
      }
      codes.forEach(c => {
        const tr = document.createElement('tr');
        const tdC = document.createElement('td');
        const codeEl = document.createElement('code'); codeEl.className = 'id-code'; codeEl.textContent = c.code;
        tdC.appendChild(codeEl);

        const tdN = document.createElement('td');
        tdN.textContent = c.label || (c.locked_email ? `Locked: ${c.locked_email}` : '—');

        const tdS = document.createElement('td');
        const stPill = document.createElement('span');
        const st = c.status || 'Active';
        stPill.className = 'pill ' + (st === 'Active' ? 'ok' : (st === 'Used' ? 'locked' : 'revoked'));
        stPill.textContent = st;
        tdS.appendChild(stPill);

        const tdU = document.createElement('td');
        tdU.style.whiteSpace = 'nowrap';
        tdU.textContent = `${c.used_count || 0} / ${c.max_uses || 1}`;

        const tdR = document.createElement('td');
        const reds = c.redemptions || [];
        tdR.textContent = reds.length ? reds.map(r => `${r.email} (${(r.redeemed_at || '').slice(0, 16)})`).join(', ') : '—';

        const tdV = document.createElement('td');
        tdV.style.whiteSpace = 'nowrap';
        tdV.textContent = c.expires_at ? `${c.expires_at.slice(0, 10)} (${c.validity_days || 30}d)` : `${c.validity_days || 30}d`;

        const tdA = document.createElement('td');
        const actRow = document.createElement('div');
        actRow.className = 'row';
        actRow.style.gap = '5px';
        actRow.style.flexWrap = 'nowrap';
        const cp = document.createElement('button');
        cp.type = 'button'; cp.className = 'btn sec sm'; cp.textContent = '📋 Copy';
        cp.onclick = async () => {
          await navigator.clipboard.writeText(c.code);
          showMsg(`Copied: ${c.code}`, 'ok');
        };
        const rv = document.createElement('button');
        rv.type = 'button'; rv.className = 'btn sm ' + (c.revoked ? 'green' : 'sec');
        rv.textContent = c.revoked ? 'Activate' : 'Revoke';
        rv.onclick = async () => {
          await api(`/api/admin/premium-codes/${encodeURIComponent(c.code)}/revoke`, { method: 'POST' });
          await loadAll();
        };
        const dl = document.createElement('button');
        dl.type = 'button'; dl.className = 'btn danger sm'; dl.textContent = '🗑'; dl.title = 'Delete Code';
        dl.onclick = async () => {
          if (!confirm(`Delete ${c.code}?`)) return;
          await api(`/api/admin/premium-codes/${encodeURIComponent(c.code)}`, { method: 'DELETE' });
          await loadAll();
        };
        actRow.append(cp, rv, dl);
        tdA.appendChild(actRow);
        tr.append(tdC, tdN, tdS, tdU, tdR, tdV, tdA);
        tb.appendChild(tr);
      });
    }

    function renderUsersAccordion(passes) {
      const list = $('passesAccordionList');
      if (!list) return;
      const q = ($('userSearchInput')?.value || '').trim().toLowerCase();
      const filtered = q
        ? (passes || []).filter(p => `${p.name || ''} ${p.code || ''} ${p.bound_email || ''}`.toLowerCase().includes(q))
        : (passes || []);
      list.innerHTML = '';
      if (!filtered.length) {
        list.innerHTML = '<div style="color:#64748b;text-align:center;padding:16px;font-size:12px;">No matching user passes.</div>';
        return;
      }
      filtered.forEach(p => {
        const card = document.createElement('div');
        card.className = 'user-acc-card' + (expandedUsers.has(p.code) ? ' open' : '');

        const hdr = document.createElement('button');
        hdr.type = 'button';
        hdr.className = 'user-acc-hdr';
        const stCls = p.revoked ? 'revoked' : (p.expired ? 'revoked' : (p.bound_email ? 'ok' : 'unused'));
        const stTxt = p.revoked ? 'BLOCKED' : (p.expired ? 'EXPIRED' : (p.bound_email ? 'ACTIVE' : 'UNUSED'));
        const isPrem = (p.plan || 'free') === 'premium';

        const left = document.createElement('div');
        left.className = 'user-acc-left';
        const nameEl = document.createElement('strong'); nameEl.textContent = p.name; nameEl.style.fontSize = '13.5px';
        const stEl = document.createElement('span'); stEl.className = 'pill ' + stCls; stEl.textContent = stTxt;
        const planEl = document.createElement('span');
        planEl.className = 'pill ' + (isPrem ? 'prem' : 'unused');
        planEl.textContent = isPrem ? `PREMIUM • ${p.daily_limit || 10}/day` : `FREE • ${p.daily_limit || 5}/day`;
        left.append(nameEl, stEl, planEl);

        const right = document.createElement('div');
        right.className = 'user-acc-right';
        const qSpan = document.createElement('span');
        qSpan.textContent = `Today: ${p.daily_used || 0}/${p.daily_limit || 5}`;
        const chev = document.createElement('span'); chev.className = 'user-acc-chev'; chev.textContent = '▾';
        right.append(qSpan, chev);
        hdr.append(left, right);
        hdr.onclick = () => {
          const isOpen = card.classList.toggle('open');
          if (isOpen) expandedUsers.add(p.code);
          else expandedUsers.delete(p.code);
        };

        const body = document.createElement('div');
        body.className = 'user-acc-body';

        const grid = document.createElement('div');
        grid.className = 'acc-grid';

        const mkField = (lbl, valNode) => {
          const f = document.createElement('div'); f.className = 'acc-field';
          const l = document.createElement('div'); l.className = 'acc-lbl'; l.textContent = lbl;
          const v = document.createElement('div'); v.className = 'acc-val';
          if (typeof valNode === 'string') v.textContent = valNode;
          else v.appendChild(valNode);
          f.append(l, v);
          return f;
        };

        // Pass ID + Copy
        const idWrap = document.createElement('div'); idWrap.className = 'row'; idWrap.style.gap = '6px';
        const codeTag = document.createElement('code'); codeTag.className = 'id-code'; codeTag.textContent = p.code;
        const cpBtn = document.createElement('button'); cpBtn.type = 'button'; cpBtn.className = 'btn sec sm'; cpBtn.textContent = '📋 Copy ID';
        cpBtn.onclick = async () => {
          await navigator.clipboard.writeText(`Name: ${p.name}\\nUnique ID: ${p.code}`);
          showMsg(`Copied credentials for ${p.name} (${p.code})`, 'ok');
        };
        idWrap.append(codeTag, cpBtn);

        // Plan & Limit controls inside expanded dropdown
        const planWrap = document.createElement('div'); planWrap.className = 'row'; planWrap.style.gap = '6px';
        const planSel = document.createElement('select');
        planSel.style.cssText = 'background:#17181b;color:#f4f4f5;border:1px solid rgba(255,255,255,0.16);border-radius:7px;padding:5px 8px;font-size:12px;';
        planSel.innerHTML = '<option value="free">Free (2D Classic • 5/day)</option><option value="premium">Premium (All Styles • 10/day)</option>';
        planSel.value = isPrem ? 'premium' : 'free';
        const limInp = document.createElement('input');
        limInp.type = 'number'; limInp.min = 1; limInp.max = 500; limInp.value = p.daily_limit || (isPrem ? 10 : 5);
        limInp.style.cssText = 'width:68px;min-width:68px;padding:5px 7px;font-size:12px;';
        planSel.onchange = () => {
          limInp.value = planSel.value === 'premium' ? '10' : '5';
        };
        planWrap.append(planSel, limInp);

        const expText = p.expires_at ? `${p.expires_at.slice(0, 10)} (${p.days_left}d left)` : `${p.validity_days || 30}d on first login`;

        grid.append(
          mkField('Full Name & Unique Pass ID', idWrap),
          mkField('Locked Google Email & Auth', `${p.bound_email || '— (Available for first user)'} (${p.revoked ? 'Blocked' : (p.bound_email ? 'Locked & Verified' : 'Unused')})`),
          mkField('Account Plan & Downloads/Day', planWrap),
          mkField('Download Quota (Today / Remaining / Total)', `${p.daily_used || 0} used / ${p.remaining_today ?? Math.max(0, (p.daily_limit || 5) - (p.daily_used || 0))} left / ${p.total_used || 0} total`),
          mkField('Valid Until / Days Left', expText),
          mkField("User's Own API Key & Last Source", `${p.has_user_key ? 'Configured' : 'Not Set'} • Last Source: ${p.last_key_source || 'none'}`),
          mkField('Created & Last Active', `Created: ${(p.created_at || '—').slice(0, 16)} • Last Active: ${(p.last_login_at || 'Never').slice(0, 16)}`),
          mkField('Premium Unlock Code Used', p.premium_code_used || 'None')
        );

        const actRow = document.createElement('div');
        actRow.className = 'row';
        actRow.style.justifyContent = 'flex-end';

        const saveBtn = document.createElement('button');
        saveBtn.type = 'button'; saveBtn.className = 'btn green sm'; saveBtn.textContent = '💾 Save Changes';
        saveBtn.onclick = async () => {
          await api(`/api/admin/passes/${encodeURIComponent(p.code)}/plan`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ plan: planSel.value, daily_limit: parseInt(limInp.value || '5', 10) })
          });
          showMsg(`✓ Saved ${p.name}: ${planSel.value.toUpperCase()} (${limInp.value}/day).`, 'ok');
          await loadAll();
        };

        const rnBtn = document.createElement('button');
        rnBtn.type = 'button'; rnBtn.className = 'btn amber sm'; rnBtn.textContent = '↻ +30d';
        rnBtn.onclick = async () => {
          await api(`/api/admin/passes/${encodeURIComponent(p.code)}/renew`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ days: 30 })
          });
          showMsg(`Renewed ${p.name} for +30 days.`, 'ok');
          await loadAll();
        };

        const rstQBtn = document.createElement('button');
        rstQBtn.type = 'button'; rstQBtn.className = 'btn sec sm'; rstQBtn.textContent = 'Reset Today Quota';
        rstQBtn.onclick = async () => {
          await api(`/api/admin/passes/${encodeURIComponent(p.code)}/reset-quota`, { method: 'POST' });
          showMsg(`Reset today's quota for ${p.name}.`, 'ok');
          await loadAll();
        };

        const rvBtn = document.createElement('button');
        rvBtn.type = 'button'; rvBtn.className = 'btn sm ' + (p.revoked ? 'green' : 'danger');
        rvBtn.textContent = p.revoked ? 'Unblock' : 'Block';
        rvBtn.onclick = async () => {
          await api(`/api/admin/passes/${encodeURIComponent(p.code)}/revoke`, { method: 'POST' });
          await loadAll();
        };

        const delBtn = document.createElement('button');
        delBtn.type = 'button'; delBtn.className = 'btn sec sm'; delBtn.textContent = '🗑 Delete User';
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
          await loadAll();
        };

        actRow.append(saveBtn, rnBtn, rstQBtn, rvBtn, delBtn);
        body.append(grid, actRow);
        card.append(hdr, body);
        list.appendChild(card);
      });
    }

    async function loadAll() {
      let data = await api('/api/admin/passes');
      if (!data) return;

      const localVault = readAdminVault();
      const srvPassCount = (data.passes || []).length;
      const srvPoolCount = Object.values(data.pool_counts || {}).reduce((a, b) => a + Number(b || 0), 0);
      const srvLinksCount = (data.admin_links || []).length;
      const srvVidsCount = (data.featured_videos || []).length;
      const srvSocCount = (data.social_links || []).length;

      const localPassCount = localVault && localVault.passes ? Object.keys(localVault.passes).length : 0;
      const srvRawPools = data.raw_pools || {};
      const hasMissingLocalPool = Boolean(
        localVault && localVault.server_key_pools &&
        Object.entries(localVault.server_key_pools).some(([pid, arr]) => {
          const localArr = Array.isArray(arr) ? arr : [];
          const srvArr = Array.isArray(srvRawPools[pid]) ? srvRawPools[pid] : [];
          return localArr.some(k => k && !srvArr.includes(k));
        })
      );
      const localLinksCount = localVault && Array.isArray(localVault.admin_links) ? localVault.admin_links.length : 0;
      const localVidsCount = localVault && Array.isArray(localVault.featured_videos) ? localVault.featured_videos.length : 0;
      const localSocIds = new Set((localVault && Array.isArray(localVault.social_links) ? localVault.social_links : []).map(x => x && x.id).filter(Boolean));
      const srvSocIds = new Set((data.social_links || []).map(x => x && x.id).filter(Boolean));
      const hasMissingLocalSocial = Array.from(localSocIds).some(id => !srvSocIds.has(id));
      const hasPendingDeletedSocial = Boolean(
        localVault && Array.isArray(localVault.deleted_social_links) && localVault.deleted_social_links.some(id => srvSocIds.has(id))
      );

      if (!vaultAutoRestoredOnce && localVault && (
        (srvPassCount === 0 && localPassCount > 0) ||
        hasMissingLocalPool ||
        (srvLinksCount === 0 && localLinksCount > 0) ||
        (srvVidsCount === 0 && localVidsCount > 0) ||
        hasMissingLocalSocial ||
        hasPendingDeletedSocial ||
        (srvSocCount === 0 && localSocIds.size > 0)
      )) {
        vaultAutoRestoredOnce = true;
        try {
          const restored = await api('/api/admin/restore-vault', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(localVault)
          });
          if (restored && (restored.restored_passes > 0 || restored.restored_keys > 0 || restored.restored_links > 0 || restored.restored_videos > 0 || restored.restored_socials > 0)) {
            showMsg(`♻ Auto-restored ${restored.restored_passes} pass(es), ${restored.restored_keys} API key(s), ${restored.restored_links || 0} link(s), and ${restored.restored_videos || 0} video(s).`, 'ok');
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
      latestPassesList = data.passes || [];
      $('passCount').textContent = latestPassesList.length;
      const pc = data.pool_counts || {};
      latestPoolsRecords = data.pool_key_records || data.pool_keys_masked || {};
      latestDiscoveredModels = data.discovered_models || {};
      renderSavedPoolChips();
      const poolSummary = Object.entries(pc).filter(([,v]) => v > 0).map(([k,v]) => `${k.toUpperCase()}: ${v}`).join(' • ');
      $('gemStatusMsg').textContent = poolSummary
        ? `Active Pool: ${poolSummary}`
        : 'No Server API Keys configured';
      $('gemStatusMsg').style.color = poolSummary ? '#86efac' : '#fca5a5';

      // Update Top KPI Strip & Quick Status
      const freeCnt = latestPassesList.filter(p => (p.plan || 'free') !== 'premium').length;
      const premCnt = latestPassesList.filter(p => (p.plan || 'free') === 'premium').length;
      if ($('kpiPassesVal')) $('kpiPassesVal').textContent = `${latestPassesList.length} Passes`;
      if ($('kpiPassesSub')) $('kpiPassesSub').textContent = `${freeCnt} Free • ${premCnt} Premium`;

      let totalKeys = 0, activeKeys = 0, usedTodaySum = 0, capTodaySum = 0, errKeys = 0;
      Object.values(latestPoolsRecords).forEach(arr => {
        (arr || []).forEach(r => {
          totalKeys++;
          if ((r.status || '').toLowerCase() === 'active') activeKeys++;
          else errKeys++;
          usedTodaySum += Number(r.usedToday || 0);
          capTodaySum += Number(r.dailyLimit || 1500);
        });
      });
      if ($('kpiKeysVal')) $('kpiKeysVal').textContent = `${activeKeys} Active Keys`;
      if ($('kpiKeysSub')) $('kpiKeysSub').textContent = poolSummary || `${totalKeys} total`;
      if ($('navKeysCount')) $('navKeysCount').textContent = String(totalKeys);
      if ($('navUsersCount')) $('navUsersCount').textContent = String(latestPassesList.length);
      if ($('kpiUsageVal')) $('kpiUsageVal').textContent = `${usedTodaySum} / ${capTodaySum} reqs`;
      if ($('kpiUsageSub')) $('kpiUsageSub').textContent = `${errKeys} cooling/limited`;

      const pCodes = data.premium_codes || [];
      const actCodes = pCodes.filter(c => c.status === 'Active');
      const usedUses = pCodes.reduce((a, c) => a + Number(c.used_count || 0), 0);
      const maxUses = pCodes.reduce((a, c) => a + Number(c.max_uses || 1), 0);
      if ($('kpiCodesVal')) $('kpiCodesVal').textContent = `${usedUses} / ${maxUses} Uses`;
      if ($('kpiCodesSub')) $('kpiCodesSub').textContent = `${actCodes.length} Active Code(s)`;

      if ($('quickHealthVal')) {
        if (!totalKeys) {
          $('quickHealthVal').textContent = 'No Keys';
          $('quickHealthVal').style.color = '#fde68a';
        } else if (activeKeys > 0) {
          $('quickHealthVal').textContent = `${activeKeys}/${totalKeys} Keys Online`;
          $('quickHealthVal').style.color = '#86efac';
        } else {
          $('quickHealthVal').textContent = 'All Keys Cooling';
          $('quickHealthVal').style.color = '#fca5a5';
        }
      }

      renderPremiumCodes(pCodes);
      renderUsersAccordion(latestPassesList);
      renderAdminLinksTable(data.admin_links || []);
      renderAdminSocialsTable(data.social_links || [], data.creator_showcase || {});
      renderAdminFeaturedVideosTable(data.featured_videos || []);
    }

    if ($('userSearchInput')) {
      $('userSearchInput').oninput = () => renderUsersAccordion(latestPassesList);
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

    $('createPremCodeBtn').onclick = async () => {
      try {
        const res = await api('/api/admin/premium-codes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            label: $('premCodeLabel').value.trim(),
            locked_email: $('premCodeLockedEmail').value.trim(),
            code: $('premCodeCustom').value.trim() || null,
            validity_days: parseInt($('premCodeDays').value || '30', 10),
            max_uses: parseInt($('premCodeMaxUses').value || '1', 10)
          })
        });
        $('premCodeLabel').value = '';
        $('premCodeLockedEmail').value = '';
        $('premCodeCustom').value = '';
        showMsg(`✓ Generated Premium Code: ${res.code.code} (${res.code.validity_days}d)`, 'ok');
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
        const res = await api('/api/admin/key-pools', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ [pid]: keys })
        });
        $('serverPoolInput').value = '';
        const cnt = (res.discovered && res.discovered.active_count != null) ? ` (${res.discovered.active_count} active model(s))` : '';
        showMsg(`✓ Saved ${pid.toUpperCase()} server key pool${cnt}.`, 'ok');
        await loadAll();
      } catch (e) {
        alert(e.message);
      }
    };

    if ($('refreshModelsBtn')) {
      $('refreshModelsBtn').onclick = async () => {
        const pid = $('poolProviderSelect').value;
        const testModels = Boolean($('testModelsChk') && $('testModelsChk').checked);
        $('refreshModelsBtn').disabled = true;
        $('refreshModelsBtn').textContent = 'Refreshing...';
        try {
          const r = await api('/api/admin/refresh-models', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ provider: pid, test_models: testModels })
          });
          const res = (r.results && r.results[pid]) || {};
          showMsg(`✓ Refreshed ${pid.toUpperCase()}: ${res.active_count || 0} active, ${res.quota_count || 0} quota/paid, ${res.unavailable_count || 0} unavailable.`, 'ok');
          await loadAll();
        } catch (e) {
          showMsg('✕ Refresh failed: ' + e.message, 'err');
        } finally {
          $('refreshModelsBtn').disabled = false;
          $('refreshModelsBtn').textContent = '🔄 Refresh Models';
        }
      };
    }

    $('resetAllPoolStatsBtn').onclick = async () => {
      const pid = $('poolProviderSelect').value;
      await api('/api/admin/key-pools/reset-stats', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: pid, key_id: 'all' })
      });
      showMsg(`↻ Reset stats & cooldowns for ${pid.toUpperCase()}.`, 'ok');
      await loadAll();
    };

    $('clearPoolKeyBtn').onclick = async () => {
      const pid = $('poolProviderSelect').value;
      if (!confirm(`Manually remove ALL saved ${pid.toUpperCase()} server keys?`)) return;
      await api('/api/admin/key-pools', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [pid]: '__CLEAR__' })
      });
      const lv = readAdminVault();
      if (lv && lv.server_key_pools && lv.server_key_pools[pid]) {
        delete lv.server_key_pools[pid];
        writeAdminVault(lv);
      }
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
        premium_codes: Object.fromEntries((data.premium_codes || []).map(c => [c.code, c])),
        server_key_pools: data.raw_pools || {},
        key_pool_meta: data.key_pool_meta || {},
        admin_links: data.admin_links || [],
        deleted_admin_links: data.deleted_admin_links || [],
        creator_showcase: data.creator_showcase || {},
        social_links: data.social_links || [],
        deleted_social_links: data.deleted_social_links || [],
        featured_videos: data.featured_videos || [],
        deleted_featured_videos: data.deleted_featured_videos || []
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
        showMsg(`✓ Restored ${res.restored_passes} pass(es), ${res.restored_codes || 0} code(s) & ${res.restored_keys} API key(s).`, 'ok');
        await loadAll();
      } catch (err) {
        showMsg('Restore error: ' + err.message, 'err');
      }
      e.target.value = '';
    };

    document.querySelectorAll('.adm-emoji-pick').forEach(btn => {
      btn.onclick = () => {
        if ($('adminLinkIcon')) $('adminLinkIcon').value = btn.dataset.emoji || '🌐';
      };
    });
    if ($('addAdminLinkBtn')) {
      $('addAdminLinkBtn').onclick = async () => {
        const title = ($('adminLinkTitle')?.value || '').trim();
        const url = ($('adminLinkUrl')?.value || '').trim();
        const icon = ($('adminLinkIcon')?.value || '🌐').trim();
        if (!title || !url) return showMsg('Please enter both Site Name and Site URL.', 'err');
        try {
          const res = await api('/api/admin/links', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title, url, icon })
          });
          if ($('adminLinkTitle')) $('adminLinkTitle').value = '';
          if ($('adminLinkUrl')) $('adminLinkUrl').value = '';
          showMsg(`✓ Added global sidebar link: ${res.link.icon} ${res.link.title}`, 'ok');
          await loadAll();
        } catch (e) {
          showMsg(e.message, 'err');
        }
      };
    }

    if ($('syncSocialVideosBtn')) {
      $('syncSocialVideosBtn').onclick = async () => {
        $('syncSocialVideosBtn').disabled = true;
        $('syncSocialVideosBtn').textContent = 'Syncing...';
        try {
          const r = await api('/api/admin/socials/sync', { method: 'POST' });
          showMsg(`✓ Synced ${r.synced_count || 0} live video(s) from your YouTube & Instagram channels.`, 'ok');
          await loadAll();
        } catch (e) {
          showMsg(e.message, 'err');
        } finally {
          $('syncSocialVideosBtn').disabled = false;
          $('syncSocialVideosBtn').textContent = '🔄 Sync Channel Videos';
        }
      };
    }

    if ($('saveSocialMetaBtn')) {
      $('saveSocialMetaBtn').onclick = async () => {
        try {
          await api('/api/admin/socials/meta', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              badge: ($('socMetaBadge')?.value || 'Official Creator Channels').trim(),
              title: ($('socMetaTitle')?.value || 'Follow on Social Media').trim(),
              subtitle: ($('socMetaSubtitle')?.value || '').trim()
            })
          });
          showMsg('✓ Updated Social Showcase header.', 'ok');
          await loadAll();
        } catch (e) {
          showMsg(e.message, 'err');
        }
      };
    }
    if ($('addSocialLinkBtn')) {
      $('addSocialLinkBtn').onclick = async () => {
        const platform = ($('socPlatformSelect')?.value || 'youtube').trim();
        const name = ($('socNameInput')?.value || '').trim();
        const handle = ($('socHandleInput')?.value || '').trim();
        const url = ($('socUrlInput')?.value || '').trim();
        const tagline = ($('socTaglineInput')?.value || '').trim();
        if (!name || !url) return showMsg('Please enter Channel Name and URL.', 'err');
        try {
          await api('/api/admin/socials', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ platform, name, handle, url, tagline })
          });
          if ($('socNameInput')) $('socNameInput').value = '';
          if ($('socHandleInput')) $('socHandleInput').value = '';
          if ($('socUrlInput')) $('socUrlInput').value = '';
          if ($('socTaglineInput')) $('socTaglineInput').value = '';
          showMsg(`✓ Added "${name}" to Creator Social Showcase.`, 'ok');
          await loadAll();
        } catch (e) {
          showMsg(e.message, 'err');
        }
      };
    }

    if ($('addFeaturedVidBtn')) {
      $('addFeaturedVidBtn').onclick = async () => {
        const platform = ($('featVidPlatform')?.value || 'instagram').trim();
        const title = ($('featVidTitle')?.value || '').trim();
        const instagram_url = ($('featVidUrl')?.value || '').trim();
        const thumb_url = ($('featVidThumb')?.value || '').trim();
        const preview_video_url = ($('featVidPreviewMp4')?.value || '').trim();
        const tag = ($('featVidTag')?.value || 'AI Reel').trim();
        const duration = ($('featVidDur')?.value || '0:30 • 4K').trim();
        if (!title || !instagram_url) return showMsg('Please enter Video Title and Watch URL.', 'err');
        try {
          await api('/api/admin/social-videos', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ platform, title, instagram_url, thumb_url, preview_video_url, tag, duration })
          });
          if ($('featVidTitle')) $('featVidTitle').value = '';
          if ($('featVidUrl')) $('featVidUrl').value = '';
          if ($('featVidThumb')) $('featVidThumb').value = '';
          if ($('featVidPreviewMp4')) $('featVidPreviewMp4').value = '';
          showMsg(`✓ Added ${platform.toUpperCase()} video preview "${title}".`, 'ok');
          await loadAll();
        } catch (e) {
          showMsg(e.message, 'err');
        }
      };
    }

    $('refreshBtn').onclick = loadAll;
    loadAll();
  </script>
</body>
</html>"""
    return HTMLResponse(html, headers={"Cache-Control": "no-store, private"})


def _compute_premium_code_status(c_rec: Optional[dict[str, Any]]) -> str:
    if not isinstance(c_rec, dict):
        return "Invalid"
    if c_rec.get("revoked"):
        return "Revoked"
    exp = str(c_rec.get("expires_at") or "").strip()
    if exp:
        try:
            if datetime.now() > datetime.fromisoformat(exp):
                return "Expired"
        except Exception:
            pass
    max_uses = max(1, int(c_rec.get("max_uses") or 1))
    used_cnt = int(c_rec.get("used_count") or 0)
    if used_cnt >= max_uses:
        return "Used"
    return "Active"


def _generate_premium_unlock_code(existing: dict[str, Any]) -> str:
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    for _ in range(30):
        part1 = "".join(secrets.choice("23456789") for _ in range(4))
        part2 = "".join(secrets.choice(alphabet) for _ in range(4))
        code = f"PRM-{part1}-{part2}"
        if code not in existing:
            return code
    return f"PRM-{secrets.token_hex(4).upper()}"


@app.post("/api/plan/redeem-premium-code")
async def api_redeem_premium_code(
    req: RedeemPremiumCodeReq,
    user: dict = Depends(require_verified_access),
):
    code_norm = _normalize_access_code(req.code)
    email = str(user.get("email") or "").strip().lower()
    if len(code_norm) < 4 or not email:
        raise HTTPException(status_code=400, detail="Invalid or expired Premium code. Please contact Admin.")

    with _STORE_LOCK:
        store = load_access_store()
        p_codes = store.setdefault("premium_codes", {})
        c_rec = p_codes.get(code_norm)
        if not isinstance(c_rec, dict):
            raise HTTPException(status_code=400, detail="Invalid or expired Premium code. Please contact Admin.")

        st = _compute_premium_code_status(c_rec)
        if st != "Active":
            raise HTTPException(
                status_code=400,
                detail=f"Invalid or expired Premium code ({st}). Please contact Admin.",
            )

        locked_email = str(c_rec.get("locked_email") or "").strip().lower()
        if locked_email and locked_email != email:
            raise HTTPException(
                status_code=403,
                detail="This Premium code is locked to a different Google account.",
            )

        pass_code = str(store.get("email_to_code", {}).get(email) or "").strip().upper()
        pass_rec = store.get("passes", {}).get(pass_code) if pass_code else None
        if not isinstance(pass_rec, dict):
            raise HTTPException(status_code=403, detail="Access pass not found for this account.")

        now_dt = datetime.now()
        now_iso = now_dt.isoformat(timespec="seconds")
        v_days = max(1, int(c_rec.get("validity_days") or 30))
        code_exp = (now_dt + timedelta(days=v_days)).isoformat(timespec="seconds")
        old_exp = str(pass_rec.get("expires_at") or "").strip()
        if old_exp:
            try:
                if datetime.fromisoformat(old_exp) > datetime.fromisoformat(code_exp):
                    code_exp = old_exp
            except Exception:
                pass

        pass_rec["plan"] = "premium"
        pass_rec["daily_limit"] = max(10, int(pass_rec.get("daily_limit") or 10))
        pass_rec["expires_at"] = code_exp
        pass_rec["premium_code_used"] = code_norm
        pass_rec["upgraded_at"] = now_iso

        c_rec["used_count"] = int(c_rec.get("used_count") or 0) + 1
        redemptions = list(c_rec.get("redemptions") or [])
        redemptions.append({
            "email": email,
            "pass_code": pass_code,
            "redeemed_at": now_iso,
        })
        c_rec["redemptions"] = redemptions[-50:]
        save_access_store(store)
        quota = _get_pass_quota_info(pass_rec)

    return {
        "ok": True,
        "plan": "premium",
        "style_access": quota["style_access"],
        "quota": quota,
        "message": "Premium unlocked! All styles & 10 downloads/day are now active.",
    }


@app.get("/api/admin/passes")
async def api_admin_list_passes(_admin: dict = Depends(require_admin), response: Response = None):
    if response is not None:
        response.headers["Cache-Control"] = "no-store, private"
    store = load_access_store()
    cfg = load_config()
    user_models = cfg.get("user_models") or {}

    raw_passes = sorted(
        store.get("passes", {}).values(),
        key=lambda x: str(x.get("created_at") or ""),
        reverse=True,
    )
    passes = []
    for p in raw_passes:
        q = _get_pass_quota_info(p)
        b_email = str(p.get("bound_email") or "").strip().lower()
        um_gem = (user_models.get(b_email, {}) if b_email else {}).get("gemini") or {}
        has_user_key = bool(str(um_gem.get("api_key") or "").strip())
        passes.append({
            **p,
            "plan": q["plan"],
            "style_access": q["style_access"],
            "daily_used": q["daily_used"],
            "daily_limit": q["daily_limit"],
            "remaining_today": q["remaining_today"],
            "days_left": q["days_left"],
            "expired": q["expired"],
            "has_user_key": has_user_key,
            "last_key_source": str(p.get("last_key_source") or ""),
            "premium_code_used": str(p.get("premium_code_used") or ""),
        })

    # Structured Premium Codes list
    raw_codes = sorted(
        (store.get("premium_codes") or {}).values(),
        key=lambda x: str(x.get("created_at") or ""),
        reverse=True,
    )
    premium_codes = []
    for c in raw_codes:
        max_u = max(1, int(c.get("max_uses") or 1))
        used_u = int(c.get("used_count") or 0)
        premium_codes.append({
            **c,
            "status": _compute_premium_code_status(c),
            "remaining_uses": max(0, max_u - used_u),
        })

    # Structured Per-Key Pool Stats (masked only — raw keys NEVER returned in pool_key_records!)
    pool_counts: dict[str, int] = {}
    pool_keys_masked: dict[str, list[dict[str, Any]]] = {}
    pool_key_records: dict[str, list[dict[str, Any]]] = {}
    for pid in ("gemini", "groq", "openrouter", "cerebras", "mistral", "deepseek", "claude"):
        recs = _sync_and_get_pool_records(pid, save_if_changed=True)
        pool_counts[pid] = len(recs)
        clean_recs = [{k: v for k, v in r.items() if k != "_raw_key"} for r in recs]
        pool_key_records[pid] = clean_recs
        saved_idx = 0
        entries = []
        for r in clean_recs:
            entries.append({
                **r,
                "index": saved_idx if r["source"] == "saved" else -1,
                "mask": r["maskedKey"],
            })
            if r["source"] == "saved":
                saved_idx += 1
        pool_keys_masked[pid] = entries

    raw_pools = {}
    for pid in ("gemini", "groq", "openrouter", "cerebras", "mistral", "deepseek", "claude"):
        saved_keys = _get_saved_provider_keys(cfg, pid)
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
        "premium_codes": premium_codes,
        "pool_counts": pool_counts,
        "pool_keys_masked": pool_keys_masked,
        "pool_key_records": pool_key_records,
        "key_pool_meta": cfg.get("key_pool_meta") or {},
        "discovered_models": cfg.get("discovered_models") or {},
        "raw_pools": raw_pools,
        "storage_mode": storage_mode,
        "gemini_env_configured": bool(os.environ.get("GEMINI_API_KEY", "").strip() or os.environ.get("GEMINI_API_KEYS", "").strip()),
        "gemini_admin_configured": pool_counts.get("gemini", 0) > 0,
        "admin_links": cfg.get("admin_links") or [],
        "deleted_admin_links": cfg.get("deleted_admin_links") or [],
        "creator_showcase": cfg.get("creator_showcase") or {},
        "social_links": cfg.get("social_links") or [],
        "deleted_social_links": cfg.get("deleted_social_links") or [],
        "featured_videos": cfg.get("featured_videos") or [],
        "deleted_featured_videos": cfg.get("deleted_featured_videos") or [],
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
    in_pcodes = body.get("premium_codes") or {}
    if isinstance(in_pcodes, list):
        in_pcodes = {c.get("code"): c for c in in_pcodes if isinstance(c, dict) and c.get("code")}
    restored_pcodes = 0
    if isinstance(in_pcodes, dict):
        pc_store = store.setdefault("premium_codes", {})
        for c_raw, c_rec in in_pcodes.items():
            cn = _normalize_access_code(c_raw)
            if cn and isinstance(c_rec, dict) and cn not in pc_store:
                pc_store[cn] = c_rec
                restored_pcodes += 1
    if restored_passes or restored_pcodes:
        save_access_store(store)

    restored_keys = 0
    cfg = load_config()
    cfg_changed = False
    in_pools = body.get("server_key_pools") or {}
    if isinstance(in_pools, dict) and in_pools:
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
                cfg_changed = True
    in_kmeta = body.get("key_pool_meta") or {}
    if isinstance(in_kmeta, dict) and in_kmeta:
        kmeta = cfg.setdefault("key_pool_meta", {})
        for pid, m_dict in in_kmeta.items():
            if isinstance(m_dict, dict):
                dst = kmeta.setdefault(pid, {})
                for kid, m_rec in m_dict.items():
                    if isinstance(m_rec, dict) and kid not in dst:
                        dst[kid] = m_rec
                        cfg_changed = True
    if restored_keys or cfg_changed:
        save_config(cfg)

    restored_links = 0
    restored_socials = 0
    restored_videos = 0

    in_del_links = {str(x) for x in (body.get("deleted_admin_links") or []) if x}
    if in_del_links:
        cur_del_l = set(str(x) for x in (cfg.get("deleted_admin_links") or []))
        if not in_del_links.issubset(cur_del_l):
            cfg["deleted_admin_links"] = list(cur_del_l | in_del_links)
            cfg_changed = True
    del_links_set = set(str(x) for x in (cfg.get("deleted_admin_links") or []))
    in_links = body.get("admin_links") or []
    if isinstance(in_links, list) and in_links:
        dst_links = cfg.setdefault("admin_links", [])
        have_l_ids = {str(x.get("id") or "") for x in dst_links if isinstance(x, dict)}
        for item in in_links:
            if not isinstance(item, dict):
                continue
            lid = str(item.get("id") or "")
            if not lid or lid in del_links_set or lid in have_l_ids:
                continue
            dst_links.append(item)
            have_l_ids.add(lid)
            restored_links += 1
            cfg_changed = True

    in_meta = body.get("creator_showcase")
    if isinstance(in_meta, dict) and in_meta.get("title"):
        cfg["creator_showcase"] = in_meta
        cfg_changed = True

    in_del_soc = {str(x) for x in (body.get("deleted_social_links") or []) if x}
    if in_del_soc:
        cur_del_s = set(str(x) for x in (cfg.get("deleted_social_links") or []))
        if not in_del_soc.issubset(cur_del_s):
            cfg["deleted_social_links"] = list(cur_del_s | in_del_soc)
            cfg_changed = True
    del_soc_set = set(str(x) for x in (cfg.get("deleted_social_links") or []))
    if del_soc_set:
        cur_soc = cfg.get("social_links") or []
        filtered_soc = [x for x in cur_soc if str(x.get("id") or "") not in del_soc_set]
        if len(filtered_soc) != len(cur_soc):
            cfg["social_links"] = filtered_soc
            cfg_changed = True
    in_socials = body.get("social_links") or []
    if isinstance(in_socials, list) and in_socials:
        dst_soc = cfg.setdefault("social_links", [])
        have_s_ids = {str(x.get("id") or "") for x in dst_soc if isinstance(x, dict)}
        for item in in_socials:
            if not isinstance(item, dict):
                continue
            sid = str(item.get("id") or "")
            if not sid or sid in del_soc_set or sid in have_s_ids:
                continue
            dst_soc.append(item)
            have_s_ids.add(sid)
            restored_socials += 1
            cfg_changed = True

    in_del_vid = {str(x) for x in (body.get("deleted_featured_videos") or []) if x}
    if in_del_vid:
        cur_del_v = set(str(x) for x in (cfg.get("deleted_featured_videos") or []))
        if not in_del_vid.issubset(cur_del_v):
            cfg["deleted_featured_videos"] = list(cur_del_v | in_del_vid)
            cfg_changed = True
    del_vid_set = set(str(x) for x in (cfg.get("deleted_featured_videos") or []))
    in_videos = body.get("featured_videos") or []
    if isinstance(in_videos, list) and in_videos:
        dst_vids = cfg.setdefault("featured_videos", [])
        have_v_ids = {str(x.get("id") or "") for x in dst_vids if isinstance(x, dict)}
        for item in in_videos:
            if not isinstance(item, dict):
                continue
            vid = str(item.get("id") or "")
            if not vid or vid in del_vid_set or vid in have_v_ids:
                continue
            dst_vids.append(item)
            have_v_ids.add(vid)
            restored_videos += 1
            cfg_changed = True

    if cfg_changed or restored_links or restored_socials or restored_videos:
        save_config(cfg)
        _invalidate_social_video_cache()

    return {
        "ok": True,
        "restored_passes": restored_passes,
        "restored_codes": restored_pcodes,
        "restored_keys": restored_keys,
        "restored_links": restored_links,
        "restored_socials": restored_socials,
        "restored_videos": restored_videos,
    }


@app.post("/api/admin/premium-codes")
async def api_admin_create_premium_code(req: AdminCreatePremiumCodeReq, admin: dict = Depends(require_admin)):
    store = load_access_store()
    pcodes = store.setdefault("premium_codes", {})
    code = _normalize_access_code(req.code or "") or _generate_premium_unlock_code(pcodes)
    if len(code) < 4:
        raise HTTPException(status_code=400, detail="Premium code must be at least 4 characters.")
    if code in pcodes:
        raise HTTPException(status_code=409, detail=f"Premium code '{code}' already exists.")
    now_dt = datetime.now()
    v_days = max(1, int(req.validity_days or 30))
    rec = {
        "code": code,
        "label": " ".join((req.label or "").strip().split()),
        "validity_days": v_days,
        "max_uses": max(1, int(req.max_uses or 1)),
        "used_count": 0,
        "locked_email": (req.locked_email or "").strip().lower(),
        "revoked": False,
        "created_at": now_dt.isoformat(timespec="seconds"),
        "expires_at": (now_dt + timedelta(days=v_days)).isoformat(timespec="seconds"),
        "created_by": admin["admin_id"],
        "redemptions": [],
    }
    pcodes[code] = rec
    save_access_store(store)
    return {"ok": True, "code": {**rec, "status": _compute_premium_code_status(rec)}}


@app.post("/api/admin/premium-codes/{code}/revoke")
async def api_admin_toggle_premium_code_revoke(code: str, _admin: dict = Depends(require_admin)):
    cn = _normalize_access_code(code)
    store = load_access_store()
    rec = (store.get("premium_codes") or {}).get(cn)
    if not rec:
        raise HTTPException(status_code=404, detail="Premium code not found.")
    rec["revoked"] = not bool(rec.get("revoked"))
    save_access_store(store)
    return {"ok": True, "revoked": rec["revoked"], "status": _compute_premium_code_status(rec)}


@app.delete("/api/admin/premium-codes/{code}")
async def api_admin_delete_premium_code(code: str, _admin: dict = Depends(require_admin)):
    cn = _normalize_access_code(code)
    store = load_access_store()
    if cn not in (store.get("premium_codes") or {}):
        raise HTTPException(status_code=404, detail="Premium code not found.")
    store["premium_codes"].pop(cn, None)
    save_access_store(store)
    return {"ok": True}


@app.post("/api/admin/passes/{code}/reset-quota")
async def api_admin_reset_pass_quota(code: str, _admin: dict = Depends(require_admin)):
    cn = _normalize_access_code(code)
    store = load_access_store()
    rec = store.get("passes", {}).get(cn)
    if not rec:
        raise HTTPException(status_code=404, detail="Pass not found.")
    rec["daily_used"] = 0
    rec["downloaded_exports"] = []
    rec["usage_date"] = datetime.now().strftime("%Y-%m-%d")
    save_access_store(store)
    return {"ok": True, "daily_used": 0}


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
    updated_pids: list[str] = []
    for raw_pid, raw_val in payload.items():
        pid = _normalize_provider_id(raw_pid)
        if pid not in MODEL_CATALOG:
            continue
        val = str(raw_val or "").strip()
        if not val:
            continue
        if val == "__CLEAR__":
            pools.pop(pid, None)
            if raw_pid == "arena" or pid == "openrouter":
                pools.pop("arena", None)
            if pid == "gemini":
                cfg.pop("server_gemini_key", None)
        else:
            new_keys = _split_api_keys_blob(val)
            if not new_keys:
                raise HTTPException(status_code=400, detail=f"No valid keys provided for {pid}.")
            # Merge with existing saved keys so previously added admin keys are NEVER wiped automatically
            existing_keys = _get_saved_provider_keys(cfg, pid)
            merged = list(existing_keys)
            for k in new_keys:
                if k not in merged:
                    merged.append(k)
            pools[pid] = merged
            if pid == "openrouter":
                pools.pop("arena", None)
            if pid == "gemini":
                cfg["server_gemini_key"] = merged[0]
            updated_pids.append(pid)
    save_config(cfg)
    discovered_summary = None
    for pid in updated_pids:
        k_list = _ordered_pool_keys(pid) or get_server_key_pool(pid)
        if k_list:
            try:
                discovered_summary = await discover_provider_models(pid, k_list[0], api_keys=k_list, test_models=True)
            except Exception:
                pass
    return {
        "ok": True,
        "discovered": discovered_summary,
        "pool_counts": {p: len(get_server_key_pool(p)) for p in ("gemini", "groq", "openrouter", "cerebras", "mistral", "deepseek", "claude")},
    }


@app.post("/api/admin/refresh-models")
async def api_admin_refresh_models(req: AdminRefreshModelsReq, _admin: dict = Depends(require_admin)):
    """Fetch live /models from configured provider(s), optionally run 1-token health tests, and persist active models."""
    targets = (
        [_normalize_provider_id(req.provider)]
        if req.provider
        else ["gemini", "groq", "openrouter", "cerebras", "mistral", "deepseek", "claude"]
    )
    results: dict[str, Any] = {}
    for pid in targets:
        if pid not in MODEL_CATALOG or pid == "zuppo_local":
            continue
        keys = _ordered_pool_keys(pid) or get_server_key_pool(pid)
        api_key = keys[0] if keys else ""
        if not api_key and pid != "openrouter":
            continue
        results[pid] = await discover_provider_models(pid, api_key, api_keys=keys, test_models=bool(req.test_models))
    return {"ok": True, "results": results}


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


@app.post("/api/admin/key-pools/meta")
async def api_admin_update_pool_key_meta(req: AdminUpdatePoolMetaReq, _admin: dict = Depends(require_admin)):
    pid = req.provider.strip().lower()
    if pid not in MODEL_CATALOG:
        raise HTTPException(status_code=400, detail="Unsupported provider.")
    with _STORE_LOCK:
        cfg = load_config()
        prov_meta = cfg.setdefault("key_pool_meta", {}).setdefault(pid, {})
        rec = prov_meta.get(req.key_id)
        if not isinstance(rec, dict):
            recs = _sync_and_get_pool_records(pid, save_if_changed=True)
            if not any(r["id"] == req.key_id for r in recs):
                raise HTTPException(status_code=404, detail="Key record not found.")
            cfg = load_config()
            rec = cfg.setdefault("key_pool_meta", {}).setdefault(pid, {}).setdefault(req.key_id, _default_key_meta_entry(req.key_id, 1))
        if req.label is not None:
            rec["label"] = " ".join(req.label.strip().split())[:60] or rec.get("label") or "Key"
        if req.daily_limit is not None:
            rec["dailyLimit"] = max(1, int(req.daily_limit))
        if req.minute_limit is not None:
            rec["minuteLimit"] = max(1, int(req.minute_limit))
        if req.enabled is not None:
            rec["enabled"] = bool(req.enabled)
        save_config(cfg)
    return {"ok": True, "meta": rec}


@app.post("/api/admin/key-pools/reorder")
async def api_admin_reorder_pool_key(req: AdminReorderPoolReq, _admin: dict = Depends(require_admin)):
    pid = req.provider.strip().lower()
    if pid not in MODEL_CATALOG:
        raise HTTPException(status_code=400, detail="Unsupported provider.")
    with _STORE_LOCK:
        cfg = load_config()
        pools = cfg.setdefault("server_key_pools", {})
        saved = _get_saved_provider_keys(cfg, pid)
        ids = [_key_id_for_key(k) for k in saved]
        if req.key_id not in ids:
            raise HTTPException(status_code=404, detail="Saved key not found.")
        idx = ids.index(req.key_id)
        swap_idx = idx - 1 if req.direction == "up" else idx + 1
        if 0 <= swap_idx < len(saved):
            saved[idx], saved[swap_idx] = saved[swap_idx], saved[idx]
            pools[pid] = saved
            if pid == "gemini":
                cfg["server_gemini_key"] = saved[0]
            prov_meta = cfg.setdefault("key_pool_meta", {}).setdefault(pid, {})
            for p_i, k in enumerate(saved, start=1):
                kid = _key_id_for_key(k)
                if kid in prov_meta:
                    prov_meta[kid]["priority"] = p_i
            save_config(cfg)
    return {"ok": True}


@app.post("/api/admin/key-pools/reset-stats")
async def api_admin_reset_pool_stats(req: AdminResetPoolStatsReq, _admin: dict = Depends(require_admin)):
    pid = req.provider.strip().lower()
    if pid not in MODEL_CATALOG:
        raise HTTPException(status_code=400, detail="Unsupported provider.")
    today = datetime.now().strftime("%Y-%m-%d")
    with _STORE_LOCK:
        cfg = load_config()
        prov_meta = cfg.setdefault("key_pool_meta", {}).setdefault(pid, {})
        targets = list(prov_meta.keys()) if req.key_id == "all" else [req.key_id]
        for kid in targets:
            rec = prov_meta.get(kid)
            if isinstance(rec, dict):
                rec["usedToday"] = 0
                rec["usageDate"] = today
                rec["usedThisMinute"] = 0
                rec["totalErrors429"] = 0
                rec["cooldownUntil"] = 0.0
                rec["lastStatus"] = "active"
                rec["lastErrorSummary"] = ""
            _KEY_COOLDOWNS.pop(kid, None)
        save_config(cfg)
    return {"ok": True}


@app.post("/api/admin/key-pools/test")
async def api_admin_test_pool_key(req: AdminTestPoolKeyReq, _admin: dict = Depends(require_admin)):
    pid = req.provider.strip().lower()
    if pid not in MODEL_CATALOG:
        raise HTTPException(status_code=400, detail="Unsupported provider.")
    recs = _sync_and_get_pool_records(pid, save_if_changed=True)
    match = next((r for r in recs if r["id"] == req.key_id), None)
    if not match:
        raise HTTPException(status_code=404, detail="Key not found.")
    raw_key = match["_raw_key"]
    if pid != "gemini":
        cands = _get_selectable_models_for_provider(pid)
        if not cands:
            try:
                disc = await discover_provider_models(pid, raw_key, api_keys=[raw_key], test_models=True)
                cands = [m["id"] for m in (disc.get("models") or []) if str(m.get("status", "")).startswith("Active")]
            except Exception:
                cands = []
        test_m = cands[0] if cands else (MODEL_CATALOG[pid]["models"][0] if MODEL_CATALOG[pid]["models"] else "")
        try:
            msg = await verify_provider_connection(pid, raw_key, test_m, MODEL_CATALOG[pid]["default_base_url"])
            _record_pool_key_usage(pid, raw_key, tokens_est=4)
            return {"ok": True, "message": msg}
        except HTTPException as exc:
            _record_pool_key_error(pid, raw_key, exc.status_code, str(exc.detail or ""))
            raise

    # Live tiny generateContent test across active candidate models (handles 404/429/503 on single preview model cleanly)
    async with httpx.AsyncClient(timeout=20.0) as client:
        avail = await _list_available_gemini_models(client, raw_key, {}, force_refresh=True)
        selectable = _get_selectable_models_for_provider("gemini")
        candidates: list[str] = []
        for m in (selectable + MODEL_CATALOG["gemini"]["models"] + avail):
            nm = normalize_gemini_model_name(m)
            if nm and nm not in candidates:
                candidates.append(nm)

        last_resp = None
        for idx_c, test_model in enumerate(candidates[:4]):
            ep = f"https://generativelanguage.googleapis.com/v1beta/models/{test_model}:generateContent"
            resp = await _gemini_http_request(
                client,
                "POST",
                ep,
                api_key=raw_key,
                json_body={"contents": [{"role": "user", "parts": [{"text": "Reply OK"}]}], "generationConfig": {"maxOutputTokens": 8}},
                timeout=15.0,
            )
            last_resp = resp
            if resp.status_code == 200:
                _record_pool_key_usage("gemini", raw_key, tokens_est=8)
                suffix = f" ({len(avail)} models available)" if idx_c > 0 and avail else ""
                return {"ok": True, "status": 200, "message": f"Key verified on {test_model} (HTTP 200 OK){suffix}."}
            if resp.status_code in {401, 403}:
                break
        if last_resp is not None:
            _record_pool_key_error("gemini", raw_key, last_resp.status_code, last_resp.text)
            raise HTTPException(status_code=last_resp.status_code, detail=f"Key test failed: {_format_gemini_error(last_resp.status_code, last_resp.text)}")
        raise HTTPException(status_code=502, detail="Key test failed: no Gemini models available.")


def _sanitize_custom_link(title: str, url: str, icon: str = "🌐") -> dict[str, str]:
    clean_title = re.sub(r"\s+", " ", (title or "").strip())[:40]
    if len(clean_title) < 1:
        raise HTTPException(status_code=400, detail="Please enter a site name.")
    raw_url = (url or "").strip()
    if not raw_url:
        raise HTTPException(status_code=400, detail="Please enter a site URL.")
    if not re.match(r"^https?://", raw_url, flags=re.IGNORECASE):
        if "://" in raw_url:
            raise HTTPException(status_code=400, detail="Only http:// or https:// URLs are allowed.")
        raw_url = "https://" + raw_url
    parsed = urllib.parse.urlparse(raw_url)
    if parsed.scheme.lower() not in {"http", "https"} or not parsed.netloc or "." not in parsed.netloc and "localhost" not in parsed.netloc.lower():
        raise HTTPException(status_code=400, detail="Please enter a valid website URL (e.g. https://example.com).")
    clean_icon = (icon or "").strip()[:8] or "🌐"
    return {
        "title": clean_title,
        "url": raw_url[:600],
        "icon": clean_icon,
    }


@app.get("/api/links")
async def api_get_quick_links(user: dict = Depends(require_verified_access)):
    cfg = load_config()
    email = str(user.get("email") or "").strip().lower()
    admin_links = cfg.get("admin_links") or []
    user_links = (cfg.get("user_links") or {}).get(email, [])
    return {
        "admin_links": admin_links if isinstance(admin_links, list) else [],
        "user_links": user_links if isinstance(user_links, list) else [],
    }


@app.post("/api/links/user")
async def api_add_user_quick_link(req: CustomLinkReq, user: dict = Depends(require_verified_access)):
    email = str(user.get("email") or "").strip().lower()
    if not email:
        raise HTTPException(status_code=401, detail="User session invalid.")
    sanitized = _sanitize_custom_link(req.title, req.url, req.icon or "🔗")
    cfg = load_config()
    u_map = cfg.setdefault("user_links", {})
    u_list = u_map.setdefault(email, [])
    if len(u_list) >= 30:
        raise HTTPException(status_code=400, detail="Maximum 30 personal site links allowed. Please delete one first.")
    item = {
        "id": f"usr_{uuid.uuid4().hex[:10]}",
        **sanitized,
        "created_at": datetime.now().isoformat(timespec="seconds"),
    }
    u_list.append(item)
    save_config(cfg)
    return {"ok": True, "link": item, "user_links": u_list}


@app.delete("/api/links/user/{link_id}")
async def api_delete_user_quick_link(link_id: str, user: dict = Depends(require_verified_access)):
    email = str(user.get("email") or "").strip().lower()
    cfg = load_config()
    u_map = cfg.setdefault("user_links", {})
    u_list = u_map.get(email, [])
    new_list = [x for x in u_list if str(x.get("id") or "") != link_id]
    if len(new_list) == len(u_list):
        raise HTTPException(status_code=404, detail="Link not found.")
    u_map[email] = new_list
    save_config(cfg)
    return {"ok": True, "user_links": new_list}


@app.get("/api/admin/links")
async def api_admin_list_links(_admin: dict = Depends(require_admin)):
    cfg = load_config()
    return {"admin_links": cfg.get("admin_links") or []}


@app.post("/api/admin/links")
async def api_admin_add_link(req: CustomLinkReq, _admin: dict = Depends(require_admin)):
    sanitized = _sanitize_custom_link(req.title, req.url, req.icon or "🌐")
    cfg = load_config()
    a_list = cfg.setdefault("admin_links", [])
    if len(a_list) >= 20:
        raise HTTPException(status_code=400, detail="Maximum 20 global sidebar links allowed.")
    item = {
        "id": f"adm_{uuid.uuid4().hex[:10]}",
        **sanitized,
        "created_at": datetime.now().isoformat(timespec="seconds"),
    }
    a_list.append(item)
    save_config(cfg)
    return {"ok": True, "link": item, "admin_links": a_list}


@app.delete("/api/admin/links/{link_id}")
async def api_admin_delete_link(link_id: str, _admin: dict = Depends(require_admin)):
    cfg = load_config()
    a_list = cfg.get("admin_links") or []
    new_list = [x for x in a_list if str(x.get("id") or "") != link_id]
    if len(new_list) == len(a_list):
        raise HTTPException(status_code=404, detail="Global link not found.")
    cfg["admin_links"] = new_list
    del_l = cfg.setdefault("deleted_admin_links", [])
    if link_id not in del_l:
        del_l.append(link_id)
    save_config(cfg)
    return {"ok": True, "admin_links": new_list}


_SOCIAL_VIDEO_CACHE: dict[str, Any] = {"ts": 0.0, "sig": "", "videos": []}
_SOCIAL_CACHE_TTL_SEC = 600.0


def _invalidate_social_video_cache() -> None:
    _SOCIAL_VIDEO_CACHE["ts"] = 0.0
    _SOCIAL_VIDEO_CACHE["sig"] = ""
    _SOCIAL_VIDEO_CACHE["videos"] = []


def _extract_yt_channel_videos_from_html(html_text: str) -> tuple[str, list[dict[str, str]]]:
    """Extract channelId and Shorts/video items directly from YouTube channel HTML."""
    cid_m = re.search(r'"channelId"\s*:\s*"(UC[a-zA-Z0-9_-]{18,})"', html_text or "")
    channel_id = cid_m.group(1) if cid_m else ""
    videos: list[dict[str, str]] = []
    seen_ids: set[str] = set()

    # 1. ShortsLockupViewModel / reelWatchEndpoint / videoRenderer patterns inside ytInitialData
    for m in re.finditer(r'"videoId"\s*:\s*"([a-zA-Z0-9_-]{11})"', html_text or ""):
        vid = m.group(1)
        if vid in seen_ids:
            continue
        window = html_text[max(0, m.start() - 400):min(len(html_text), m.end() + 900)]
        title_m = (
            re.search(r'"accessibilityText"\s*:\s*"([^"]{2,120})"', window)
            or re.search(r'"headline"\s*:\s*\{\s*"simpleText"\s*:\s*"([^"]{2,120})"', window)
            or re.search(r'"title"\s*:\s*\{\s*"runs"\s*:\s*\[\s*\{\s*"text"\s*:\s*"([^"]{2,120})"', window)
            or re.search(r'"simpleText"\s*:\s*"([^"]{2,120})"', window)
        )
        title = title_m.group(1) if title_m else "YouTube Video"
        try:
            title = json.loads(f'"{title}"')
        except Exception:
            pass
        title = re.sub(r"\s*-\s*play Short$", "", title, flags=re.IGNORECASE).strip()[:70] or "YouTube Video"
        is_short = "/shorts/" in window or "reelWatchEndpoint" in window or "Shorts" in window
        thumb_m = re.search(r'"url"\s*:\s*"(https://i\.ytimg\.com/vi/[^"]+)"', window)
        thumb = thumb_m.group(1).replace("\\u0026", "&") if thumb_m else f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg"
        seen_ids.add(vid)
        videos.append({
            "id": f"yt_live_{vid}",
            "platform": "youtube",
            "title": title,
            "instagram_url": f"https://www.youtube.com/shorts/{vid}" if is_short else f"https://www.youtube.com/watch?v={vid}",
            "thumb_url": thumb,
            "preview_video_url": "",
            "duration": "Short" if is_short else "Video",
            "tag": "YouTube Short" if is_short else "YouTube",
        })
        if len(videos) >= 12:
            break
    return channel_id, videos


async def _fetch_youtube_channel_videos(channel_url: str) -> list[dict[str, str]]:
    """Fetch real videos/shorts from the creator's configured YouTube channel."""
    base = (channel_url or "").strip().rstrip("/")
    if not base:
        return []
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        "Accept-Language": "en-US,en;q=0.9",
    }
    videos: list[dict[str, str]] = []
    channel_id = ""
    try:
        async with httpx.AsyncClient(timeout=8.0, follow_redirects=True, headers=headers) as client:
            for suffix in ("/shorts", "/videos", ""):
                target = base if (base.endswith("/shorts") or base.endswith("/videos")) and suffix else f"{base}{suffix}"
                try:
                    resp = await client.get(target)
                    if resp.status_code == 200 and resp.text:
                        cid, found = _extract_yt_channel_videos_from_html(resp.text)
                        if cid and not channel_id:
                            channel_id = cid
                        if found:
                            videos = found
                            break
                except Exception:
                    continue

            if not videos and channel_id:
                try:
                    rss = await client.get(f"https://www.youtube.com/feeds/videos.xml?channel_id={channel_id}")
                    if rss.status_code == 200 and rss.text:
                        for entry in re.finditer(r"<entry>([\s\S]*?)</entry>", rss.text):
                            blk = entry.group(1)
                            vid_m = re.search(r"<yt:videoId>([^<]+)</yt:videoId>", blk)
                            tit_m = re.search(r"<title>([^<]+)</title>", blk)
                            lnk_m = re.search(r'<link[^>]+href="([^"]+)"', blk)
                            if vid_m:
                                vid = vid_m.group(1).strip()
                                videos.append({
                                    "id": f"yt_rss_{vid}",
                                    "platform": "youtube",
                                    "title": (tit_m.group(1).strip() if tit_m else "YouTube Video")[:70],
                                    "instagram_url": lnk_m.group(1).strip() if lnk_m else f"https://www.youtube.com/watch?v={vid}",
                                    "thumb_url": f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
                                    "preview_video_url": "",
                                    "duration": "YouTube",
                                    "tag": "YouTube",
                                })
                                if len(videos) >= 12:
                                    break
                except Exception:
                    pass
    except Exception:
        pass

    if not videos:
        ytdlp = _find_ytdlp_cmd()
        if ytdlp:
            try:
                res = await asyncio.to_thread(
                    _run_subprocess,
                    [*ytdlp, "--flat-playlist", "--dump-single-json", "--playlist-end", "12", base],
                    15,
                )
                if res.returncode == 0 and res.stdout:
                    parsed = json.loads(res.stdout)
                    for e in (parsed.get("entries") or [])[:12]:
                        vid = str(e.get("id") or "").strip()
                        if not vid:
                            continue
                        u = str(e.get("url") or e.get("webpage_url") or f"https://www.youtube.com/watch?v={vid}")
                        if not u.startswith("http"):
                            u = f"https://www.youtube.com/watch?v={vid}"
                        videos.append({
                            "id": f"yt_dlp_{vid}",
                            "platform": "youtube",
                            "title": str(e.get("title") or "YouTube Video")[:70],
                            "instagram_url": u,
                            "thumb_url": f"https://i.ytimg.com/vi/{vid}/hqdefault.jpg",
                            "preview_video_url": "",
                            "duration": "YouTube",
                            "tag": "YouTube",
                        })
            except Exception:
                pass
    return videos


async def _fetch_instagram_channel_videos(profile_url: str) -> list[dict[str, str]]:
    """Fetch real public reels/videos from the creator's configured Instagram profile."""
    raw = (profile_url or "").strip()
    if not raw:
        return []
    parsed = urllib.parse.urlparse(raw)
    parts = [p for p in parsed.path.split("/") if p]
    username = parts[0].lstrip("@") if parts else ""
    videos: list[dict[str, str]] = []
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        "x-ig-app-id": "936619743392459",
        "Accept": "application/json,text/html,*/*",
    }
    if username and username not in {"reel", "reels", "p", "tv"}:
        try:
            async with httpx.AsyncClient(timeout=8.0, follow_redirects=True, headers=headers) as client:
                r = await client.get(f"https://www.instagram.com/api/v1/users/web_profile_info/?username={urllib.parse.quote(username)}")
                if r.status_code == 200:
                    data = r.json()
                    edges = (
                        data.get("data", {})
                        .get("user", {})
                        .get("edge_owner_to_timeline_media", {})
                        .get("edges", [])
                    )
                    for edge in edges:
                        node = edge.get("node") or {}
                        sc = str(node.get("shortcode") or "").strip()
                        if not sc:
                            continue
                        is_vid = bool(node.get("is_video"))
                        thumb = str(node.get("display_url") or node.get("thumbnail_src") or "").strip()
                        cap_edges = (node.get("edge_media_to_caption") or {}).get("edges") or []
                        cap = str((cap_edges[0].get("node") or {}).get("text") or "").strip() if cap_edges else ""
                        first_line = cap.splitlines()[0].strip() if cap else ""
                        videos.append({
                            "id": f"ig_live_{sc}",
                            "platform": "instagram",
                            "title": (first_line or f"@{username} Reel")[:70],
                            "instagram_url": f"https://www.instagram.com/{'reel' if is_vid else 'p'}/{sc}/",
                            "thumb_url": thumb,
                            "preview_video_url": str(node.get("video_url") or "").strip() if is_vid else "",
                            "duration": "Reel" if is_vid else "Post",
                            "tag": "Instagram Reel" if is_vid else "Instagram",
                        })
                        if len(videos) >= 12:
                            break
        except Exception:
            pass

    if not videos:
        ytdlp = _find_ytdlp_cmd()
        if ytdlp:
            try:
                res = await asyncio.to_thread(
                    _run_subprocess,
                    [*ytdlp, "--flat-playlist", "--dump-single-json", "--playlist-end", "12", raw],
                    15,
                )
                if res.returncode == 0 and res.stdout:
                    parsed_j = json.loads(res.stdout)
                    for e in (parsed_j.get("entries") or [])[:12]:
                        vid = str(e.get("id") or "").strip()
                        u = str(e.get("webpage_url") or e.get("url") or "").strip()
                        if not u.startswith("http"):
                            continue
                        videos.append({
                            "id": f"ig_dlp_{vid or uuid.uuid4().hex[:6]}",
                            "platform": "instagram",
                            "title": str(e.get("title") or "Instagram Reel")[:70],
                            "instagram_url": u,
                            "thumb_url": str(e.get("thumbnail") or "").strip(),
                            "preview_video_url": "",
                            "duration": "Reel",
                            "tag": "Instagram Reel",
                        })
            except Exception:
                pass
    return videos


_SOCIAL_BG_REFRESH_RUNNING = False


def _social_thumb_file(vid_id: str) -> Optional[Path]:
    clean_id = re.sub(r"[^a-zA-Z0-9_-]", "", str(vid_id or ""))
    if not clean_id:
        return None
    for ext in ("jpg", "jpeg", "png", "webp"):
        p = SOCIAL_THUMBS_DIR / f"{clean_id}.{ext}"
        if p.exists() and p.stat().st_size > 200:
            return p
    return None


async def _download_and_save_social_thumb(vid_id: str, img_url: str, client: httpx.AsyncClient) -> str:
    clean_id = re.sub(r"[^a-zA-Z0-9_-]", "", str(vid_id or ""))
    if not clean_id or not img_url:
        return ""
    try:
        r = await client.get(img_url)
        ctype = str(r.headers.get("content-type") or "").lower()
        if r.status_code == 200 and r.content and len(r.content) > 500 and ("image/" in ctype or img_url.lower().endswith((".jpg", ".jpeg", ".png", ".webp"))):
            ext = "png" if "png" in ctype else ("webp" if "webp" in ctype else "jpg")
            out_p = SOCIAL_THUMBS_DIR / f"{clean_id}.{ext}"
            out_p.write_bytes(r.content)
            return f"/api/public/social-thumb/{clean_id}"
    except Exception:
        pass
    return ""


async def _fetch_og_image_for_url(url: str, vid_id: str = "") -> str:
    """Fetch & locally cache crisp thumbnail for an Instagram Reel or YouTube URL."""
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        "Accept-Language": "en-US,en;q=0.9",
    }
    ig_m = re.search(r"instagram\.com/(?:reel|reels|p|tv)/([A-Za-z0-9_-]+)", str(url or ""), flags=re.IGNORECASE)
    ig_code = ig_m.group(1) if ig_m else ""
    try:
        async with httpx.AsyncClient(timeout=8.0, follow_redirects=True, headers=headers) as client:
            if ig_code:
                # 1. Try Instagram /media/?size=l endpoint
                saved = await _download_and_save_social_thumb(vid_id, f"https://www.instagram.com/p/{ig_code}/media/?size=l", client)
                if saved:
                    return saved
                # 2. Try Instagram /embed/captioned/ and /embed/ HTML
                for emb_path in (f"https://www.instagram.com/reel/{ig_code}/embed/captioned/", f"https://www.instagram.com/reel/{ig_code}/embed/"):
                    try:
                        r = await client.get(emb_path)
                        if r.status_code == 200 and r.text:
                            m = (
                                re.search(r'<img[^>]+class="[^"]*EmbeddedMediaImage[^"]*"[^>]+src="([^"]+)"', r.text, flags=re.IGNORECASE)
                                or re.search(r'<img[^>]+src="([^"]+)"[^>]+class="[^"]*EmbeddedMediaImage[^"]*"', r.text, flags=re.IGNORECASE)
                                or re.search(r'"thumbnail_url"\s*:\s*"([^"]+)"', r.text)
                                or re.search(r'"display_url"\s*:\s*"([^"]+)"', r.text)
                            )
                            if m:
                                cand = m.group(1).replace("\\u0026", "&").replace("\\/", "/").replace("&amp;", "&").strip()
                                if vid_id:
                                    saved = await _download_and_save_social_thumb(vid_id, cand, client)
                                    if saved:
                                        return saved
                                return cand
                    except Exception:
                        continue
            # 3. Direct page og:image fallback
            r = await client.get(url)
            if r.status_code == 200 and r.text:
                m = (
                    re.search(r'<meta[^>]+property=["\']og:image["\'][^>]+content=["\']([^"\']+)["\']', r.text, flags=re.IGNORECASE)
                    or re.search(r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+property=["\']og:image["\']', r.text, flags=re.IGNORECASE)
                )
                if m:
                    cand = m.group(1).replace("&amp;", "&").strip()
                    if vid_id:
                        saved = await _download_and_save_social_thumb(vid_id, cand, client)
                        if saved:
                            return saved
                    return cand
    except Exception:
        pass

    # 4. yt-dlp metadata thumbnail fallback
    ytdlp = _find_ytdlp_cmd()
    if ytdlp:
        try:
            res = await asyncio.to_thread(_run_subprocess, [*ytdlp, "--skip-download", "--dump-single-json", url], 12)
            if res.returncode == 0 and res.stdout:
                info = json.loads(res.stdout)
                cand = str(info.get("thumbnail") or "").strip()
                if cand:
                    if vid_id:
                        async with httpx.AsyncClient(timeout=8.0, follow_redirects=True, headers=headers) as client:
                            saved = await _download_and_save_social_thumb(vid_id, cand, client)
                            if saved:
                                return saved
                    return cand
        except Exception:
            pass
    return ""


async def _bg_refresh_social_videos_and_thumbs() -> None:
    global _SOCIAL_BG_REFRESH_RUNNING
    if _SOCIAL_BG_REFRESH_RUNNING:
        return
    _SOCIAL_BG_REFRESH_RUNNING = True
    try:
        cfg = load_config()
        await _get_live_channel_videos_cached(cfg, force_refresh=True)
        # Also populate missing thumbnails for Admin-added Instagram videos
        v_list = cfg.get("featured_videos") or []
        changed = False
        for item in v_list:
            if not isinstance(item, dict):
                continue
            vid_id = str(item.get("id") or "")
            u = str(item.get("instagram_url") or "")
            if vid_id and u and not _social_thumb_file(vid_id):
                if str(item.get("thumb_url") or "").strip() and str(item.get("thumb_url")).startswith("http"):
                    async with httpx.AsyncClient(timeout=8.0, follow_redirects=True) as client:
                        loc = await _download_and_save_social_thumb(vid_id, str(item["thumb_url"]), client)
                        if loc:
                            item["thumb_url"] = loc
                            changed = True
                elif str(item.get("platform") or "").lower() == "instagram":
                    loc = await _fetch_og_image_for_url(u, vid_id=vid_id)
                    if loc:
                        item["thumb_url"] = loc
                        changed = True
        if changed:
            save_config(cfg)
    except Exception:
        pass
    finally:
        _SOCIAL_BG_REFRESH_RUNNING = False


def _merge_social_videos_fast(cfg: dict[str, Any]) -> list[dict[str, Any]]:
    manual_videos = [dict(v) for v in (cfg.get("featured_videos") or []) if isinstance(v, dict)]
    live_list = [dict(v) for v in (_SOCIAL_VIDEO_CACHE.get("videos") or []) if isinstance(v, dict)]
    merged: list[dict[str, Any]] = []
    seen_urls: set[str] = set()
    for item in [*manual_videos, *live_list]:
        u = str(item.get("instagram_url") or "").strip()
        if not u or u in seen_urls:
            continue
        vid_id = str(item.get("id") or "")
        if vid_id and _social_thumb_file(vid_id):
            item["thumb_url"] = f"/api/public/social-thumb/{vid_id}"
        seen_urls.add(u)
        merged.append(item)
    return merged


async def _get_live_channel_videos_cached(cfg: dict[str, Any], force_refresh: bool = False) -> list[dict[str, Any]]:
    social_links = cfg.get("social_links") or []
    sig = json.dumps(
        [{"p": s.get("platform"), "u": s.get("url")} for s in social_links if isinstance(s, dict)],
        sort_keys=True,
    )
    now = time.time()
    if (
        force_refresh
        or _SOCIAL_VIDEO_CACHE["sig"] != sig
        or (now - float(_SOCIAL_VIDEO_CACHE["ts"] or 0.0)) >= _SOCIAL_CACHE_TTL_SEC
    ):
        tasks = []
        for s in social_links:
            if not isinstance(s, dict):
                continue
            plat = str(s.get("platform") or "").lower()
            url = str(s.get("url") or "").strip()
            if plat == "youtube" and url:
                tasks.append(_fetch_youtube_channel_videos(url))
            elif plat == "instagram" and url:
                tasks.append(_fetch_instagram_channel_videos(url))
        fetched_groups = await asyncio.gather(*tasks, return_exceptions=True) if tasks else []
        live_list = []
        for grp in fetched_groups:
            if isinstance(grp, list):
                live_list.extend(grp)
        _SOCIAL_VIDEO_CACHE["sig"] = sig
        _SOCIAL_VIDEO_CACHE["ts"] = now
        _SOCIAL_VIDEO_CACHE["videos"] = live_list
    return _merge_social_videos_fast(cfg)


@app.get("/api/public/social-thumb/{vid_id}")
async def api_public_social_thumb(vid_id: str):
    p = _social_thumb_file(vid_id)
    if not p:
        raise HTTPException(status_code=404, detail="Thumbnail not found.")
    media_type = "image/png" if p.suffix.lower() == ".png" else ("image/webp" if p.suffix.lower() == ".webp" else "image/jpeg")
    return FileResponse(str(p), media_type=media_type, headers={"Cache-Control": "public, max-age=86400"})


@app.get("/api/public/socials")
async def api_public_socials():
    cfg = load_config()
    social_links = cfg.get("social_links") or []
    sig = json.dumps(
        [{"p": s.get("platform"), "u": s.get("url")} for s in social_links if isinstance(s, dict)],
        sort_keys=True,
    )
    stale = (
        _SOCIAL_VIDEO_CACHE["sig"] != sig
        or (time.time() - float(_SOCIAL_VIDEO_CACHE["ts"] or 0.0)) >= _SOCIAL_CACHE_TTL_SEC
    )
    needs_thumb = any(
        isinstance(v, dict)
        and str(v.get("platform") or "").lower() == "instagram"
        and not _social_thumb_file(str(v.get("id") or ""))
        for v in (cfg.get("featured_videos") or [])
    )
    if (stale or needs_thumb) and not _SOCIAL_BG_REFRESH_RUNNING:
        asyncio.create_task(_bg_refresh_social_videos_and_thumbs())

    merged_videos = _merge_social_videos_fast(cfg)
    return {
        "creator_showcase": cfg.get("creator_showcase") or {
            "badge": "Official Creator Channels",
            "title": "Follow on Social Media",
            "subtitle": "Watch our latest AI videos & reels directly from our official channels.",
        },
        "social_links": social_links,
        "featured_videos": merged_videos,
    }


@app.post("/api/admin/socials/sync")
async def api_admin_sync_social_videos(_admin: dict = Depends(require_admin)):
    cfg = load_config()
    await _bg_refresh_social_videos_and_thumbs()
    cfg = load_config()
    merged = _merge_social_videos_fast(cfg)
    return {"ok": True, "synced_count": len(merged), "featured_videos": merged}


@app.get("/api/admin/socials")
async def api_admin_get_socials(_admin: dict = Depends(require_admin)):
    cfg = load_config()
    return {
        "creator_showcase": cfg.get("creator_showcase") or {},
        "social_links": cfg.get("social_links") or [],
        "featured_videos": cfg.get("featured_videos") or [],
    }


@app.post("/api/admin/socials/meta")
async def api_admin_update_socials_meta(req: CreatorShowcaseMetaReq, _admin: dict = Depends(require_admin)):
    cfg = load_config()
    cfg["creator_showcase"] = {
        "badge": req.badge.strip(),
        "title": req.title.strip(),
        "subtitle": req.subtitle.strip(),
    }
    save_config(cfg)
    return {"ok": True, "creator_showcase": cfg["creator_showcase"]}


@app.post("/api/admin/socials")
async def api_admin_add_social(req: SocialLinkReq, _admin: dict = Depends(require_admin)):
    sanitized = _sanitize_custom_link(req.name, req.url, "🌟")
    plat = re.sub(r"[^a-z0-9_-]", "", (req.platform or "website").strip().lower()) or "website"
    cfg = load_config()
    s_list = cfg.setdefault("social_links", [])
    if len(s_list) >= 12:
        raise HTTPException(status_code=400, detail="Maximum 12 social channels allowed.")
    item = {
        "id": f"soc_{uuid.uuid4().hex[:10]}",
        "platform": plat,
        "name": sanitized["title"],
        "handle": re.sub(r"\s+", " ", (req.handle or "").strip())[:40],
        "url": sanitized["url"],
        "tagline": re.sub(r"\s+", " ", (req.tagline or "").strip())[:90],
        "created_at": datetime.now().isoformat(timespec="seconds"),
    }
    s_list.append(item)
    save_config(cfg)
    _invalidate_social_video_cache()
    return {"ok": True, "social": item, "social_links": s_list}


@app.delete("/api/admin/socials/{social_id}")
async def api_admin_delete_social(social_id: str, _admin: dict = Depends(require_admin)):
    cfg = load_config()
    s_list = cfg.get("social_links") or []
    new_list = [x for x in s_list if str(x.get("id") or "") != social_id]
    if len(new_list) == len(s_list):
        raise HTTPException(status_code=404, detail="Social channel not found.")
    cfg["social_links"] = new_list
    del_s = cfg.setdefault("deleted_social_links", [])
    if social_id not in del_s:
        del_s.append(social_id)
    save_config(cfg)
    _invalidate_social_video_cache()
    return {"ok": True, "social_links": new_list}


@app.post("/api/admin/social-videos")
async def api_admin_add_social_video(req: FeaturedVideoReq, _admin: dict = Depends(require_admin)):
    plat = "youtube" if str(req.platform or "").strip().lower() == "youtube" else "instagram"
    sanitized = _sanitize_custom_link(req.title, req.instagram_url, "🎬")
    vid_id = f"vid_{uuid.uuid4().hex[:10]}"
    thumb = ""
    if (req.thumb_url or "").strip():
        cand = _sanitize_custom_link("thumb", req.thumb_url, "🖼")["url"]
        async with httpx.AsyncClient(timeout=8.0, follow_redirects=True) as client:
            thumb = await _download_and_save_social_thumb(vid_id, cand, client) or cand
    elif plat == "instagram":
        thumb = await _fetch_og_image_for_url(sanitized["url"], vid_id=vid_id)
    prev_mp4 = ""
    if (req.preview_video_url or "").strip():
        prev_mp4 = _sanitize_custom_link("preview", req.preview_video_url, "🎬")["url"]
    cfg = load_config()
    v_list = cfg.setdefault("featured_videos", [])
    if len(v_list) >= 18:
        raise HTTPException(status_code=400, detail="Maximum 18 featured video previews allowed.")
    item = {
        "id": vid_id,
        "platform": plat,
        "title": sanitized["title"],
        "instagram_url": sanitized["url"],
        "thumb_url": thumb,
        "preview_video_url": prev_mp4,
        "duration": re.sub(r"\s+", " ", (req.duration or "0:30 • 4K").strip())[:30],
        "tag": re.sub(r"\s+", " ", (req.tag or "AI Reel").strip())[:30],
        "created_at": datetime.now().isoformat(timespec="seconds"),
    }
    v_list.append(item)
    save_config(cfg)
    _invalidate_social_video_cache()
    return {"ok": True, "video": item, "featured_videos": v_list}


@app.delete("/api/admin/social-videos/{video_id}")
async def api_admin_delete_social_video(video_id: str, _admin: dict = Depends(require_admin)):
    cfg = load_config()
    v_list = cfg.get("featured_videos") or []
    new_list = [x for x in v_list if str(x.get("id") or "") != video_id]
    if len(new_list) == len(v_list):
        raise HTTPException(status_code=404, detail="Featured video not found.")
    cfg["featured_videos"] = new_list
    del_v = cfg.setdefault("deleted_featured_videos", [])
    if video_id not in del_v:
        del_v.append(video_id)
    save_config(cfg)
    _invalidate_social_video_cache()
    return {"ok": True, "featured_videos": new_list}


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
    try:
        pool_k = _ordered_pool_keys("gemini") or merged
        await discover_provider_models("gemini", pool_k[0], api_keys=pool_k, test_models=True)
    except Exception:
        pass
    return {"ok": True, "configured": True, "count": len(merged)}


_AUDIO_OR_GUARD_KW = ("whisper", "tts", "guard", "safeguard", "prompt-guard", "playai", "orpheus", "embed", "ocr", "moderation", "voxtral", "transcribe", "imagen", "veo", "aqa", "robotics", "computer-use")


def _is_model_not_found_error(status_code: int, err_text: str) -> bool:
    if status_code == 404:
        return True
    low = (err_text or "").lower()
    return any(
        k in low
        for k in (
            "model_not_found",
            "model does not exist",
            "not found",
            "unknown model",
            "invalid model",
            "is not supported",
            "does not have access to",
            "decommissioned",
            "no longer available",
        )
    )


def _mark_model_status(provider: str, model_id: str, status: str, error_msg: str = "") -> None:
    pid = _normalize_provider_id(provider)
    if not pid or not model_id:
        return
    with _STORE_LOCK:
        cfg = load_config()
        dm = cfg.setdefault("discovered_models", {}).setdefault(pid, {"updated_at": datetime.now().isoformat(timespec="seconds"), "models": []})
        models_list = list(dm.get("models") or [])
        found = False
        for entry in models_list:
            if isinstance(entry, dict) and entry.get("id") == model_id:
                entry["status"] = status
                entry["health_checked"] = True
                entry["error"] = error_msg[:200]
                found = True
                break
        if not found:
            models_list.append({"id": model_id, "status": status, "health_checked": True, "error": error_msg[:200]})
        dm["models"] = models_list
        dm["updated_at"] = datetime.now().isoformat(timespec="seconds")
        save_config(cfg)


def _get_selectable_models_for_provider(provider: str, cfg: Optional[dict[str, Any]] = None) -> list[str]:
    pid = _normalize_provider_id(provider)
    meta = MODEL_CATALOG.get(pid) or {}
    cfg_obj = cfg if cfg is not None else load_config()
    disc = (cfg_obj.get("discovered_models") or {}).get(pid) or {}
    disc_entries = disc.get("models") or []
    verified_ids: list[str] = []
    other_active_ids: list[str] = []
    fallback_quota_ids: list[str] = []
    if disc_entries:
        for e in disc_entries:
            if not isinstance(e, dict) or not e.get("id"):
                continue
            mid_str = str(e["id"])
            st = str(e.get("status") or "")
            if pid == "groq" and mid_str.strip().lower() == "llama-3.1-8b-instant":
                if not e.get("health_checked") and not st.startswith("Active"):
                    continue
            if st == "Unavailable":
                continue
            if st == "Quota/Paid Required":
                fallback_quota_ids.append(mid_str)
                continue
            if st == "Active (Free OK)":
                verified_ids.append(mid_str)
            else:
                other_active_ids.append(mid_str)
        combined = verified_ids + other_active_ids
        if combined:
            return combined
        if fallback_quota_ids:
            return fallback_quota_ids
    return list(meta.get("models") or [])


async def discover_provider_models(
    provider: str,
    api_key: str = "",
    *,
    api_keys: Optional[list[str]] = None,
    base_url: str = "",
    test_models: bool = True,
) -> dict[str, Any]:
    """Fetch live /models from provider API, rotate pool keys on 429/503, and store active list cleanly."""
    pid = _normalize_provider_id(provider)
    if pid not in MODEL_CATALOG or pid == "zuppo_local":
        return {"provider": pid, "models": [], "active_count": 0, "quota_count": 0, "unavailable_count": 0}
    meta = MODEL_CATALOG[pid]
    eff_base = (base_url or meta["default_base_url"]).rstrip("/")
    discovered: list[dict[str, Any]] = []
    key_pool: list[str] = []
    for k in ([api_key] if api_key else []) + list(api_keys or []) + _ordered_pool_keys(pid):
        ks = str(k or "").strip()
        if ks and ks not in key_pool:
            key_pool.append(ks)
    primary_key = key_pool[0] if key_pool else ""

    async with httpx.AsyncClient(timeout=25.0) as client:
        if pid == "gemini":
            raw_ids: list[str] = []
            for gk in key_pool:
                raw_ids = await _list_available_gemini_models(client, gk, {}, force_refresh=True)
                if raw_ids:
                    break
            if not raw_ids:
                raw_ids = list(meta["models"])
            for idx_m, mid in enumerate(raw_ids[:16]):
                st = "Active"
                err_txt = ""
                checked = False
                if test_models and key_pool and idx_m < 10:
                    checked = True
                    ep = f"https://generativelanguage.googleapis.com/v1beta/models/{mid}:generateContent"
                    for gk in key_pool[:3]:
                        try:
                            pr = await _gemini_http_request(
                                client,
                                "POST",
                                ep,
                                api_key=gk,
                                json_body={"contents": [{"role": "user", "parts": [{"text": "OK"}]}], "generationConfig": {"maxOutputTokens": 4}},
                                timeout=8.0,
                            )
                            if pr.status_code == 200:
                                st = "Active (Free OK)"
                                err_txt = ""
                                break
                            low_txt = (pr.text or "").lower()
                            if pr.status_code in {502, 503, 504} or any(k in low_txt for k in ("high demand", "overloaded")):
                                st = "Active"
                                err_txt = _format_gemini_error(pr.status_code, pr.text)[:140]
                                continue
                            if _is_model_not_found_error(pr.status_code, pr.text):
                                st = "Unavailable"
                                err_txt = _format_gemini_error(pr.status_code, pr.text)[:180]
                                break
                            if _is_quota_limit_error(pr.status_code, pr.text) or pr.status_code in {402, 403}:
                                st = "Quota/Paid Required"
                                err_txt = _format_gemini_error(pr.status_code, pr.text)[:180]
                                continue
                        except Exception as exc:
                            st = "Active"
                            err_txt = str(exc)[:120]
                            continue
                elif "pro" in mid.lower() and not key_pool:
                    st = "Quota/Paid Required"
                discovered.append({"id": mid, "status": st, "health_checked": checked, "error": err_txt})

        elif pid in {"groq", "openrouter", "cerebras", "mistral"}:
            candidate_rows: list[str] = []
            list_hdrs: dict[str, str] = {}
            for ok in (key_pool or [""]):
                hdrs: dict[str, str] = {}
                if ok:
                    hdrs["Authorization"] = f"Bearer {ok}"
                if pid == "openrouter":
                    hdrs["HTTP-Referer"] = "https://zuppo.studio"
                    hdrs["X-Title"] = "Zuppo AI Studio"
                try:
                    mr = await client.get(f"{eff_base}/models", headers=hdrs, timeout=15.0)
                    if mr.status_code == 200:
                        list_hdrs = hdrs
                        data_arr = (mr.json() or {}).get("data") or []
                        if pid == "openrouter":
                            free_ids: list[str] = []
                            for item in data_arr:
                                if not isinstance(item, dict) or not item.get("id"):
                                    continue
                                pricing = item.get("pricing") or {}
                                try:
                                    p_in = float(pricing.get("prompt", 1))
                                    p_out = float(pricing.get("completion", 1))
                                except Exception:
                                    continue
                                if p_in == 0.0 and p_out == 0.0:
                                    mid_str = str(item["id"]).strip()
                                    if not any(bad in mid_str.lower() for bad in _AUDIO_OR_GUARD_KW):
                                        free_ids.append(mid_str)
                            pref_or = ("deepseek", "qwen", "llama", "gemma", "mistral")
                            candidate_rows = sorted(
                                free_ids,
                                key=lambda x: (0 if any(p in x.lower() for p in pref_or) else 1, x.lower()),
                            )[:24]
                        else:
                            raw_oai = [
                                str(item["id"]).strip()
                                for item in data_arr
                                if isinstance(item, dict) and item.get("id")
                                and not any(bad in str(item["id"]).lower() for bad in _AUDIO_OR_GUARD_KW)
                            ]
                            pref_groq = ("llama-3.3-70b-versatile", "meta-llama/llama-4-scout-17b-16e-instruct", "qwen/qwen3-32b")
                            candidate_rows = [m for m in pref_groq if m in raw_oai] + [m for m in raw_oai if m not in pref_groq]
                            candidate_rows = candidate_rows[:20]
                        if candidate_rows:
                            break
                except Exception:
                    continue

            for idx_m, mid in enumerate(candidate_rows):
                st = "Active"
                err_txt = ""
                checked = False
                if test_models and key_pool and idx_m < 6:
                    checked = True
                    for ok in key_pool[:2]:
                        hdrs_t = {**list_hdrs, "Authorization": f"Bearer {ok}", "Content-Type": "application/json"}
                        try:
                            cr = await client.post(
                                f"{eff_base}/chat/completions",
                                headers=hdrs_t,
                                json={"model": mid, "max_tokens": 5, "messages": [{"role": "user", "content": "OK"}]},
                                timeout=10.0,
                            )
                            if cr.status_code == 200:
                                st = "Active (Free OK)"
                                err_txt = ""
                                break
                            if _is_model_not_found_error(cr.status_code, cr.text):
                                st = "Unavailable"
                                err_txt = cr.text[:160]
                                break
                            if cr.status_code in {402, 403} or _is_quota_limit_error(cr.status_code, cr.text):
                                st = "Quota/Paid Required"
                                err_txt = cr.text[:160]
                                continue
                            if cr.status_code in {502, 503, 504}:
                                st = "Active"
                                err_txt = cr.text[:140]
                                continue
                        except Exception as exc:
                            st = "Active"
                            err_txt = str(exc)[:100]
                            continue
                discovered.append({"id": mid, "status": st, "health_checked": checked, "error": err_txt})
        else:
            for mid in meta["models"]:
                discovered.append({"id": mid, "status": "Active (Paid BYOK)", "health_checked": False, "error": ""})

    if pid == "gemini" and not discovered:
        discovered = [{"id": "gemini-3.5-flash", "status": "Active", "health_checked": False, "error": ""}]

    with _STORE_LOCK:
        cfg = load_config()
        dm = cfg.setdefault("discovered_models", {})
        # Never wipe an existing working model list with an empty transient failure
        if discovered or not (dm.get(pid) or {}).get("models"):
            dm[pid] = {
                "updated_at": datetime.now().isoformat(timespec="seconds"),
                "models": discovered,
            }
            save_config(cfg)

    return {
        "provider": pid,
        "models": discovered,
        "active_count": sum(1 for m in discovered if str(m.get("status", "")).startswith("Active")),
        "quota_count": sum(1 for m in discovered if "Quota" in str(m.get("status", "")) or "Paid" in str(m.get("status", ""))),
        "unavailable_count": sum(1 for m in discovered if m.get("status") == "Unavailable"),
    }


def _needs_model_auto_refresh(cfg: dict[str, Any], pid: str) -> tuple[bool, bool]:
    """Return (needs_sync_fetch, needs_bg_refresh) for a connected provider."""
    dm_entry = (cfg.get("discovered_models") or {}).get(pid) or {}
    models_list = dm_entry.get("models") or []
    if not models_list:
        return True, False
    upd_raw = str(dm_entry.get("updated_at") or "").strip()
    if not upd_raw:
        return False, True
    try:
        upd_dt = datetime.fromisoformat(upd_raw)
        if upd_dt.strftime("%Y-%m-%d") != datetime.now().strftime("%Y-%m-%d"):
            return False, True
        if (datetime.now() - upd_dt).total_seconds() > 6 * 3600:
            return False, True
    except Exception:
        return False, True
    return False, False


async def _bg_refresh_provider_models(pid: str, keys: list[str]) -> None:
    try:
        await discover_provider_models(pid, keys[0] if keys else "", api_keys=keys, test_models=True)
    except Exception:
        pass


# ---------------------------------------------------------------------------
# Routes: Unified Model Catalog & Optional Key Connections
# ---------------------------------------------------------------------------
@app.get("/api/models/catalog")
async def api_models_catalog(user: dict = Depends(require_verified_access), response: Response = None):
    if response is not None:
        response.headers["Cache-Control"] = "no-store, private"
    cfg = load_config()
    now_t = time.time()
    # Auto-discover/refresh connected providers whose model list is missing or stale (>6h / previous day)
    for pid, meta in MODEL_CATALOG.items():
        if pid == "zuppo_local":
            continue
        conn_pre = get_provider_connection(pid, user)
        if not conn_pre["connected"]:
            continue
        sync_fetch, bg_fetch = _needs_model_auto_refresh(cfg, pid)
        last_try = _AUTO_REFRESH_LAST.get(pid, 0.0)
        if (sync_fetch or bg_fetch) and (now_t - last_try) > 120.0:
            _AUTO_REFRESH_LAST[pid] = now_t
            keys_avail: list[str] = []
            if conn_pre.get("user_api_key"):
                keys_avail.append(str(conn_pre["user_api_key"]))
            for pk in (_ordered_pool_keys(pid) or conn_pre.get("pool_keys") or []):
                if pk and pk not in keys_avail:
                    keys_avail.append(pk)
            if keys_avail or pid == "openrouter":
                if sync_fetch:
                    try:
                        await discover_provider_models(
                            pid,
                            keys_avail[0] if keys_avail else "",
                            api_keys=keys_avail,
                            base_url=conn_pre.get("base_url") or "",
                            test_models=False,
                        )
                        cfg = load_config()
                    except Exception:
                        pass
                else:
                    asyncio.create_task(_bg_refresh_provider_models(pid, keys_avail))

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
        live_models = meta["models"] if pid == "zuppo_local" else _get_selectable_models_for_provider(pid, cfg)
        items.append({
            "id": pid,
            "name": meta["name"],
            "badge": meta["badge"],
            "models": live_models,
            "is_free_tier": bool(meta.get("is_free_tier", True)),
            "supports_vision": bool(meta.get("supports_vision", False)),
            "group": str(meta.get("group") or ("free" if meta.get("is_free_tier", True) else "paid")),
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
    provider = _normalize_provider_id(provider)
    async with httpx.AsyncClient(timeout=20.0) as client:
        if provider == "gemini":
            resp = await _gemini_http_request(
                client,
                "GET",
                "https://generativelanguage.googleapis.com/v1beta/models",
                api_key=api_key,
                timeout=20.0,
            )
            if resp.status_code != 200:
                raise HTTPException(status_code=400, detail=f"Gemini connection failed: {_format_gemini_error(resp.status_code, resp.text)}")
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
        if provider == "openrouter":
            headers["HTTP-Referer"] = "https://zuppo.studio"
            headers["X-Title"] = "Zuppo AI Studio"
        resp = await client.get(url, headers=headers)
        if resp.status_code in (401, 403):
            raise HTTPException(status_code=400, detail=f"{MODEL_CATALOG[provider]['name']} auth failed ({resp.status_code}): {resp.text[:250]}")
        if resp.status_code >= 400 and model:
            comp = await client.post(
                f"{base_url.rstrip('/')}/chat/completions",
                headers=headers,
                json={"model": model, "max_tokens": 5, "messages": [{"role": "user", "content": "hi"}]},
            )
            if comp.status_code >= 400:
                raise HTTPException(status_code=400, detail=f"{MODEL_CATALOG[provider]['name']} error ({comp.status_code}): {comp.text[:250]}")
        return f"Connected to {MODEL_CATALOG[provider]['name']}" + (f" ({model})" if model else "")


@app.post("/api/models/connect")
async def api_connect_model(req: ConnectModelReq, user: dict = Depends(require_verified_access)):
    pid = _normalize_provider_id(req.provider)
    if pid not in MODEL_CATALOG:
        raise HTTPException(status_code=400, detail="Invalid model provider.")
    meta = MODEL_CATALOG[pid]
    existing = get_provider_connection(pid, user)
    saved_key = existing["api_key"] if existing["source"] == "saved" else ""
    api_key = (req.api_key or "").strip() or saved_key
    if not api_key:
        raise HTTPException(status_code=400, detail=f"Please enter an API key for {meta['name']}.")

    model = (req.model or existing["model"] or (meta["models"][0] if meta["models"] else "")).strip()
    if pid == "gemini":
        model = normalize_gemini_model_name(model)
    base_url = (req.base_url or existing["base_url"] or meta["default_base_url"]).strip()

    msg = await verify_provider_connection(pid, api_key, model, base_url)
    try:
        disc = await discover_provider_models(pid, api_key, base_url=base_url, test_models=True)
        active_m = [m["id"] for m in (disc.get("models") or []) if str(m.get("status", "")).startswith("Active")]
        if active_m and model not in active_m:
            model = active_m[0]
    except Exception:
        pass

    cfg = load_config()
    user_email = (user.get("email") or "").strip().lower()
    if not user_email:
        raise HTTPException(status_code=401, detail="User session invalid.")
    user_models = cfg.setdefault("user_models", {}).setdefault(user_email, {})
    user_models[pid] = {
        "api_key": api_key,
        "model": model,
        "base_url": base_url,
    }
    save_config(cfg)

    return {
        "ok": True,
        "provider": pid,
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


def _redact_secrets(text: str) -> str:
    s = str(text or "")
    s = re.sub(r"AIza[0-9A-Za-z_-]{16,}", "AIza[REDACTED]", s)
    s = re.sub(r"(Bearer\s+)[A-Za-z0-9._-]+", r"\1[REDACTED]", s, flags=re.I)
    s = re.sub(r"([?&]key=)[^&\s]+", r"\1[REDACTED]", s, flags=re.I)
    return s


def _format_gemini_error(status_code: int, raw_text: str) -> str:
    """Return full sanitized message, reason, and metadata from Gemini errors without arbitrary slicing."""
    clean_raw = _redact_secrets(raw_text or "")
    try:
        parsed = json.loads(clean_raw)
        err_obj = parsed.get("error") if isinstance(parsed, dict) else None
        if isinstance(err_obj, dict):
            msg = _redact_secrets(str(err_obj.get("message") or "").strip())
            status_lbl = str(err_obj.get("status") or "").strip()
            reasons: list[str] = []
            meta_parts: list[str] = []
            for d in (err_obj.get("details") or []):
                if not isinstance(d, dict):
                    continue
                if d.get("reason"):
                    reasons.append(str(d["reason"]))
                if d.get("metadata"):
                    meta_parts.append(_redact_secrets(json.dumps(d["metadata"], ensure_ascii=False)))
            pieces = [f"HTTP {status_code}" + (f" ({status_lbl})" if status_lbl else "")]
            if msg:
                pieces.append(msg)
            if reasons:
                pieces.append(f"reason={','.join(reasons)}")
            if meta_parts:
                pieces.append(f"metadata={'; '.join(meta_parts)}")
            return ": ".join(pieces[:2]) + (" | " + " | ".join(pieces[2:]) if len(pieces) > 2 else "")
    except Exception:
        pass
    return f"HTTP {status_code}: {clean_raw}" if clean_raw else f"HTTP {status_code}"


async def _gemini_http_request(
    client: httpx.AsyncClient,
    method: str,
    url: str,
    *,
    api_key: str = "",
    oauth_headers: Optional[dict[str, str]] = None,
    json_body: Any = None,
    content: Any = None,
    extra_headers: Optional[dict[str, str]] = None,
    timeout: Optional[float] = None,
) -> httpx.Response:
    """Centralized auth helper for EVERY generativelanguage.googleapis.com call.

    When an API key is supplied, attaches ONLY `x-goog-api-key` + `Content-Type`
    (strictly strips `Authorization` and `x-goog-user-project` to prevent HTTP 403 clashes).
    """
    hdrs: dict[str, str] = {}
    if api_key:
        hdrs["x-goog-api-key"] = api_key
        hdrs["Content-Type"] = "application/json"
    else:
        for k, v in (oauth_headers or {}).items():
            hdrs[k] = v
        hdrs.setdefault("Content-Type", "application/json")
    for k, v in (extra_headers or {}).items():
        if api_key and k.lower() in {"authorization", "x-goog-user-project"}:
            continue
        hdrs[k] = v

    req_kw: dict[str, Any] = {"headers": hdrs}
    if json_body is not None:
        req_kw["json"] = json_body
    if content is not None:
        req_kw["content"] = content
    if timeout is not None:
        req_kw["timeout"] = timeout
    m_up = method.upper()
    if m_up == "GET":
        return await client.get(url, **req_kw)
    if m_up == "POST":
        return await client.post(url, **req_kw)
    return await client.request(m_up, url, **req_kw)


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
        r = await _gemini_http_request(
            client,
            "GET",
            "https://generativelanguage.googleapis.com/v1beta/models",
            api_key=api_key,
            oauth_headers=headers,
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
    if "safety" in low or "harm" in low:
        clone.pop("safetySettings", None)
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


def _is_quota_limit_error(status_code: int, err_text: str) -> bool:
    if status_code == 429:
        return True
    low = (err_text or "").lower()
    return any(
        k in low
        for k in ("resource_exhausted", "quota exceeded", "rate limit", "limit exceeded", "perday", "perminute", "exceeded your current quota")
    )


async def _emit_admin_api_switch_notice(user: Optional[dict[str, Any]]) -> None:
    if user is None:
        return
    msg = "Your API limit has ended. Continuing seamlessly with Admin API."
    user["_switched_to_admin_api"] = True
    user["_switch_message"] = msg
    cb = user.get("_progress_cb")
    if callable(cb) and not user.get("_switch_emitted"):
        user["_switch_emitted"] = True
        try:
            await cb({
                "pct": int(user.get("_last_pct") or 38),
                "stage": "switch_api",
                "message": "Switched to Admin API — continuing video...",
                "switchedToAdminApi": True,
                "switchMessage": msg,
            })
        except Exception:
            pass


_JOBS_LOCK = threading.Lock()
_ACTIVE_JOBS: dict[str, dict[str, Any]] = {}
_ACTIVE_JOB_VAR: contextvars.ContextVar[str] = contextvars.ContextVar("active_job_id", default="")


class JobCancelledError(Exception):
    """Raised immediately when an active generation job is stopped by the user."""


def _sanitize_job_id(raw: Optional[str]) -> str:
    clean = re.sub(r"[^a-zA-Z0-9_-]", "", str(raw or "").strip())[:64]
    return clean


def _register_active_job(job_id: str, owner_email: str, *, task: Optional[asyncio.Task] = None) -> dict[str, Any]:
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        loop = None
    rec: dict[str, Any] = {
        "job_id": job_id,
        "owner": (owner_email or "").strip().lower(),
        "cancelled": False,
        "status": "running",
        "cancel_event": threading.Event(),
        "procs": set(),
        "clients": set(),
        "temp_dirs": [],
        "task": task,
        "loop": loop,
        "created_at": time.time(),
    }
    with _JOBS_LOCK:
        _ACTIVE_JOBS[job_id] = rec
    return rec


def _unregister_active_job(job_id: str) -> None:
    with _JOBS_LOCK:
        _ACTIVE_JOBS.pop(job_id, None)


def _register_job_temp_dir(path: Optional[Path]) -> None:
    jid = _ACTIVE_JOB_VAR.get("")
    if not jid or path is None:
        return
    with _JOBS_LOCK:
        rec = _ACTIVE_JOBS.get(jid)
        if rec is not None and path not in rec["temp_dirs"]:
            rec["temp_dirs"].append(path)


def _register_job_client(client: Optional[httpx.AsyncClient], *, register: bool) -> None:
    jid = _ACTIVE_JOB_VAR.get("")
    if not jid or client is None:
        return
    with _JOBS_LOCK:
        rec = _ACTIVE_JOBS.get(jid)
        if rec is None:
            return
        if register:
            rec["clients"].add(client)
        else:
            rec["clients"].discard(client)


def _check_job_not_cancelled(job_id: str = "") -> None:
    jid = job_id or _ACTIVE_JOB_VAR.get("")
    if not jid:
        return
    with _JOBS_LOCK:
        rec = _ACTIVE_JOBS.get(jid)
        if rec and (rec.get("cancelled") or rec["cancel_event"].is_set()):
            raise JobCancelledError("Generation stopped.")


def _cleanup_job_temp_frames(dirs: list[Path]) -> None:
    for d in dirs:
        try:
            for p in d.glob("kf_*.jpg"):
                p.unlink(missing_ok=True)
        except Exception:
            pass


def _cancel_active_job(job_id: str, requester_email: str = "", *, is_admin: bool = False) -> dict[str, Any]:
    clean_id = _sanitize_job_id(job_id)
    if not clean_id:
        return {"ok": True, "status": "not_found", "job_id": ""}
    with _JOBS_LOCK:
        rec = _ACTIVE_JOBS.get(clean_id)
        if not rec:
            return {"ok": True, "status": "not_active", "job_id": clean_id}
        owner = str(rec.get("owner") or "")
        req_low = (requester_email or "").strip().lower()
        if not is_admin and owner and req_low and owner != req_low:
            raise HTTPException(status_code=403, detail="You cannot stop another user's generation job.")
        rec["cancelled"] = True
        rec["status"] = "cancelled"
        rec["cancel_event"].set()
        procs = list(rec.get("procs") or [])
        clients = list(rec.get("clients") or [])
        temp_dirs = list(rec.get("temp_dirs") or [])
        task = rec.get("task")
        loop = rec.get("loop")

    for proc in procs:
        try:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=0.5)
                except Exception:
                    proc.kill()
        except Exception:
            pass

    for cl in clients:
        try:
            if loop and loop.is_running():
                loop.call_soon_threadsafe(lambda c=cl: asyncio.create_task(c.aclose()))
        except Exception:
            pass

    if task is not None and loop and loop.is_running():
        try:
            loop.call_soon_threadsafe(task.cancel)
        except Exception:
            pass

    _cleanup_job_temp_frames(temp_dirs)
    return {"ok": True, "status": "cancelled", "job_id": clean_id}


async def _call_gemini_raw(
    use_model: str,
    payload: dict[str, Any],
    user: dict[str, Any],
    override_keys: Optional[list[str]] = None,
    has_remaining_fallback_keys: bool = False,
    timeout_sec: float = 90.0,
    is_chat: bool = False,
    allow_model_fallback: bool = True,
) -> tuple[dict[str, Any], str]:
    conn = get_provider_connection("gemini", user)
    user_own_key = str(conn.get("user_api_key") or "").strip()
    admin_pool_keys = _ordered_pool_keys("gemini")
    if override_keys is not None:
        keys_to_try = [k for k in override_keys if k]
    else:
        keys_to_try = []
        if user_own_key and _KEY_COOLDOWNS.get(_key_id_for_key(user_own_key), 0) <= time.time():
            keys_to_try.append(user_own_key)
        for pk in admin_pool_keys:
            if pk not in keys_to_try:
                keys_to_try.append(pk)
        if not keys_to_try and user_own_key:
            keys_to_try.append(user_own_key)

    oauth_token = conn.get("google_oauth_token", "")
    if not keys_to_try and not oauth_token:
        raise HTTPException(
            status_code=400,
            detail="Gemini is not configured on the server yet. Contact the administrator or add your Gemini API key.",
        )

    requested_model = normalize_gemini_model_name(use_model)

    async with httpx.AsyncClient(timeout=httpx.Timeout(timeout_sec, connect=10.0)) as client:
        _register_job_client(client, register=True)
        try:
            last_resp: Optional[httpx.Response] = None
            last_exc: Optional[Exception] = None
            last_live_models: list[str] = []
            transient_exhausted = False
            try:
                payload_chars = len(json.dumps(payload, ensure_ascii=False))
            except Exception:
                payload_chars = 4000

            async def _post_with_retries(target_model: str, *, api_key: str = "", headers: Optional[dict[str, str]] = None, max_attempts: int = 3) -> Optional[httpx.Response]:
                nonlocal last_resp, last_exc, transient_exhausted
                ep = f"https://generativelanguage.googleapis.com/v1beta/models/{target_model}:generateContent"

                for att in range(max_attempts):
                    _check_job_not_cancelled()
                    try:
                        resp = await _gemini_http_request(
                            client,
                            "POST",
                            ep,
                            api_key=api_key,
                            oauth_headers=headers,
                            json_body=payload,
                        )
                        last_resp = resp
                    except (JobCancelledError, asyncio.CancelledError):
                        raise
                    except (httpx.TimeoutException, httpx.TransportError) as exc:
                        _check_job_not_cancelled()
                        last_exc = exc
                        transient_exhausted = True
                        if att + 1 < max_attempts:
                            await asyncio.sleep(_retry_after_delay(None, att))
                            continue
                        return None

                    _check_job_not_cancelled()
                    if resp.status_code == 200:
                        return resp

                    err_low = (resp.text or "").lower()
                    if resp.status_code == 400 and any(k in err_low for k in ("responsemimetype", "maxoutputtokens", "systeminstruction", "developer instruction", "thinking", "thinkingbudget", "includethoughts", "safety", "harm")):
                        adapted = _adapt_gemini_payload_for_retry(payload, resp.text)
                        try:
                            resp2 = await _gemini_http_request(
                                client,
                                "POST",
                                ep,
                                api_key=api_key,
                                oauth_headers=headers,
                                json_body=adapted,
                            )
                            last_resp = resp2
                            if resp2.status_code == 200:
                                return resp2
                            resp = resp2
                        except (JobCancelledError, asyncio.CancelledError):
                            raise
                        except (httpx.TimeoutException, httpx.TransportError) as exc:
                            _check_job_not_cancelled()
                            last_exc = exc
                            transient_exhausted = True
                            return None

                    # Fail fast on 429 quota/rate exhaustion when rotating across pool keys!
                    if _is_quota_limit_error(resp.status_code, resp.text):
                        transient_exhausted = True
                        return resp

                    if _is_transient_gemini_error(resp.status_code, resp.text):
                        transient_exhausted = True
                        if att + 1 < max_attempts:
                            wait_s = 0.5 if is_chat else _retry_after_delay(resp, att)
                            await asyncio.sleep(wait_s)
                            continue
                        return resp
                    return resp
                return last_resp

            # 1. Try Primary Model across API keys (User Key FIRST -> Admin Key Pool #1, #2, ...)
            user_key_failed_quota = False
            effective_keys = keys_to_try[:3] if is_chat else keys_to_try
            for k_idx, api_key in enumerate(effective_keys):
                _check_job_not_cancelled()
                is_user_key = bool(user_own_key and api_key == user_own_key)
                has_next_key = (k_idx + 1 < len(effective_keys)) or has_remaining_fallback_keys
                if not is_user_key and (user_key_failed_quota or user.get("_user_key_exhausted")):
                    await _emit_admin_api_switch_notice(user)

                attempts_for_key = (1 if is_chat else 2) if has_next_key else (2 if is_chat else len(_GEMINI_RETRY_DELAYS))
                resp = await _post_with_retries(requested_model, api_key=api_key, max_attempts=attempts_for_key)
                if resp is not None and resp.status_code == 200:
                    tok_est = max(1, (payload_chars + len(resp.text or "")) // 4)
                    if is_user_key:
                        _record_user_key_stats(user, "gemini", True)
                        _record_user_last_key_source(user, "user_key")
                    else:
                        prio = _record_pool_key_usage("gemini", api_key, tokens_est=tok_est)
                        src_tag = "admin_fallback" if (user_key_failed_quota or user.get("_switched_to_admin_api")) else f"admin_pool #{prio or 1}"
                        _record_user_last_key_source(user, src_tag)
                    return resp.json(), requested_model

                if resp is not None:
                    err_low = (resp.text or "").lower()
                    if resp.status_code == 404 or (resp.status_code == 400 and any(k in err_low for k in ("not found", "is not supported", "unknown model", "invalid model"))):
                        _mark_model_status("gemini", requested_model, "Unavailable", resp.text)
                        last_live_models = await _list_available_gemini_models(client, api_key, {})
                        models_note = f" | Active ListModels on key: {', '.join(last_live_models[:12])}" if last_live_models else ""
                        raise HTTPException(
                            status_code=resp.status_code,
                            detail=f"Gemini API ({requested_model}) {_format_gemini_error(resp.status_code, resp.text)}{models_note}",
                        )
                    if _is_quota_limit_error(resp.status_code, resp.text) or resp.status_code in {401, 403}:
                        if "limit: 0" in err_low or "limit:0" in err_low:
                            _mark_model_status("gemini", requested_model, "Quota/Paid Required", resp.text)
                        if is_user_key:
                            user_key_failed_quota = True
                            user["_user_key_exhausted"] = True
                            _mark_key_cooldown(api_key, 120.0)
                            _record_user_key_stats(user, "gemini", False, _format_gemini_error(resp.status_code, resp.text))
                        else:
                            _record_pool_key_error("gemini", api_key, resp.status_code, resp.text)
                        continue
                    if _is_transient_gemini_error(resp.status_code, resp.text):
                        if is_user_key:
                            _mark_key_cooldown(api_key, 45.0)
                        else:
                            _record_pool_key_error("gemini", api_key, resp.status_code, resp.text)
                        continue

            # 2. Try Google OAuth Bearer ONLY when no API key is attached in this pass
            oauth_headers: Optional[dict[str, str]] = None
            if oauth_token and not has_remaining_fallback_keys:
                _check_job_not_cancelled()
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
                        _record_user_last_key_source(user, "google_oauth")
                        return resp.json(), requested_model
                    if resp is not None:
                        err_low = (resp.text or "").lower()
                        if resp.status_code == 404 or (resp.status_code == 400 and any(k in err_low for k in ("not found", "is not supported", "unknown model", "invalid model"))):
                            last_live_models = await _list_available_gemini_models(client, "", oauth_headers)
                            models_note = f" | Active ListModels on OAuth: {', '.join(last_live_models[:12])}" if last_live_models else ""
                            raise HTTPException(
                                status_code=resp.status_code,
                                detail=f"Gemini API ({requested_model}) {_format_gemini_error(resp.status_code, resp.text)}{models_note}",
                            )

            # 3. Healthy backup model failover ONLY when allowed and no external fallback keys remain
            if allow_model_fallback and transient_exhausted and not has_remaining_fallback_keys and (keys_to_try or oauth_headers):
                _check_job_not_cancelled()
                first_key = keys_to_try[0] if keys_to_try else ""
                if not last_live_models:
                    last_live_models = await _list_available_gemini_models(client, first_key, oauth_headers or {})
                default_backups = ["gemini-3.5-flash-lite", "gemini-3.5-pro", "gemini-3-flash-preview", "gemini-2.5-flash"]
                backup_queue: list[str] = []
                for m in (last_live_models + default_backups):
                    if m and m != requested_model and m not in backup_queue:
                        backup_queue.append(m)
                for backup_model in backup_queue[:4]:
                    _check_job_not_cancelled()
                    if keys_to_try:
                        for api_key in keys_to_try:
                            _check_job_not_cancelled()
                            b_resp = await _post_with_retries(backup_model, api_key=api_key, max_attempts=2)
                            if b_resp is not None and b_resp.status_code == 200:
                                is_uk = bool(user_own_key and api_key == user_own_key)
                                if not is_uk:
                                    _record_pool_key_usage("gemini", api_key, tokens_est=max(1, payload_chars // 4))
                                if user is not None:
                                    user["_backup_notice"] = f"Primary model ({requested_model}) busy — completed with backup model ({backup_model})"
                                return b_resp.json(), backup_model
                    elif oauth_headers:
                        b_resp = await _post_with_retries(backup_model, headers=oauth_headers, max_attempts=1)
                        if b_resp is not None and b_resp.status_code == 200:
                            if user is not None:
                                user["_backup_notice"] = f"Primary model ({requested_model}) busy — completed with backup model ({backup_model})"
                            return b_resp.json(), backup_model

            _check_job_not_cancelled()
            err_txt = _format_gemini_error(last_resp.status_code, last_resp.text) if last_resp is not None else (_redact_secrets(str(last_exc)) or "No active Gemini key")
            err_code = last_resp.status_code if last_resp is not None else 503
            models_note = f" | Active ListModels: {', '.join(last_live_models[:12])}" if last_live_models else ""
            raise HTTPException(status_code=err_code, detail=f"Gemini API ({requested_model}) {err_txt}{models_note}")
        finally:
            _register_job_client(client, register=False)


execute_gemini_with_pool = _call_gemini_raw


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


def _probe_video_duration_fast(video_path: Path, ffmpeg_bin: Optional[str], ffprobe_bin: Optional[str]) -> float:
    """Probe video duration once with lightweight ffprobe/MP4 box inspection."""
    if ffprobe_bin:
        try:
            res = _run_subprocess(
                [
                    ffprobe_bin, "-v", "error",
                    "-show_entries", "format=duration",
                    "-of", "default=noprint_wrappers=1:nokey=1",
                    str(video_path),
                ],
                timeout=12,
            )
            if res.returncode == 0 and (res.stdout or "").strip():
                val = float((res.stdout or "").strip().splitlines()[0])
                if val > 0:
                    return val
        except Exception:
            pass
    try:
        info = _inspect_media_streams(video_path, ffmpeg_bin, ffprobe_bin)
        return float(info.get("duration") or 0.0)
    except Exception:
        return 0.0


def _extract_video_keyframes(
    video_path: Path,
    out_dir: Path,
    max_frames: int = 10,
    duration_sec: float = 0.0,
) -> list[tuple[Path, float]]:
    """Extract lightweight JPEG keyframes using fast input-seeking (-ss before -i), with -skip_frame fallback."""
    _check_job_not_cancelled()
    _register_job_temp_dir(out_dir)
    ffmpeg_bin = _find_ffmpeg_cmd()
    fp_bin = _find_ffprobe_cmd(ffmpeg_bin)
    if not ffmpeg_bin:
        return []
    if duration_sec <= 0.1:
        duration_sec = _probe_video_duration_fast(video_path, ffmpeg_bin, fp_bin)
    target_n = max(4, min(int(max_frames or 10), 12))
    eff_dur = max(2.0, min(120.0, float(duration_sec or 24.0)))
    # Build evenly spaced timestamps safely inside (0.15, eff_dur - 0.15)
    start_ts = min(0.25, eff_dur * 0.05)
    end_ts = max(start_ts + 0.2, eff_dur - min(0.25, eff_dur * 0.05))
    step = (end_ts - start_ts) / max(1, target_n - 1)
    timestamps = [round(start_ts + i * step, 2) for i in range(target_n)]

    extracted: list[tuple[Path, float]] = []
    budget_deadline = time.time() + 120.0

    # Strategy 1: Fast input-seeking before -i -> single lightweight JPEG frame per timestamp
    for idx, ts in enumerate(timestamps):
        _check_job_not_cancelled()
        if time.time() >= budget_deadline:
            break
        out_jpg = out_dir / f"kf_{idx:02d}.jpg"
        cmd = [
            ffmpeg_bin, "-nostdin", "-y",
            "-ss", f"{ts:.2f}",
            "-i", str(video_path),
            "-an", "-sn", "-dn",
            "-threads", "1",
            "-frames:v", "1",
            "-vf", "scale='min(420,iw)':-2",
            "-q:v", "6",
            str(out_jpg),
        ]
        try:
            res = _run_subprocess(cmd, timeout=15)
            if res.returncode == 0 and out_jpg.exists() and out_jpg.stat().st_size > 200:
                extracted.append((out_jpg, ts))
        except JobCancelledError:
            raise
        except subprocess.TimeoutExpired:
            try:
                out_jpg.unlink(missing_ok=True)
            except Exception:
                pass
            continue
        except Exception:
            continue

    if len(extracted) >= 3:
        return extracted

    # Strategy 2: Fast keyframe-only fallback (-skip_frame nokey) when seek fails
    _check_job_not_cancelled()
    if time.time() < budget_deadline:
        fb_tpl = str(out_dir / "kf_fb_%02d.jpg")
        fb_cmd = [
            ffmpeg_bin, "-nostdin", "-y",
            "-skip_frame", "nokey",
            "-i", str(video_path),
            "-an", "-sn", "-dn",
            "-threads", "1",
            "-vsync", "vfr",
            "-vf", "scale='min(384,iw)':-2",
            "-q:v", "7",
            "-frames:v", "12",
            fb_tpl,
        ]
        try:
            res_fb = _run_subprocess(fb_cmd, timeout=30)
            if res_fb.returncode == 0:
                fb_files = sorted(out_dir.glob("kf_fb_*.jpg"))
                if fb_files:
                    fb_step = eff_dur / max(1, len(fb_files))
                    return [(f, round(i * fb_step, 2)) for i, f in enumerate(fb_files) if f.stat().st_size > 200]
        except JobCancelledError:
            raise
        except Exception:
            pass

    return extracted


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
        async with httpx.AsyncClient(timeout=httpx.Timeout(timeout_sec, connect=10.0)) as client:
            _register_job_client(client, register=True)
            try:
                _check_job_not_cancelled()
                up = await _gemini_http_request(
                    client,
                    "POST",
                    "https://generativelanguage.googleapis.com/upload/v1beta/files",
                    api_key=api_key,
                    extra_headers={
                        "X-Goog-Upload-Command": "start, upload, finalize",
                        "X-Goog-Upload-Header-Content-Length": str(len(raw)),
                        "X-Goog-Upload-Header-Content-Type": mime,
                        "Content-Type": mime,
                    },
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
                    _check_job_not_cancelled()
                    await asyncio.sleep(1.5)
                    _check_job_not_cancelled()
                    chk = await _gemini_http_request(
                        client,
                        "GET",
                        f"https://generativelanguage.googleapis.com/v1beta/{file_name}",
                        api_key=api_key,
                        timeout=15.0,
                    )
                    if chk.status_code == 200:
                        finfo = chk.json() or {}
                        state = str(finfo.get("state") or "").upper()
                        file_uri = str(finfo.get("uri") or file_uri).strip()
                        if state == "FAILED":
                            return None
                return file_uri if state == "ACTIVE" else None
            finally:
                _register_job_client(client, register=False)
    except (JobCancelledError, asyncio.CancelledError):
        raise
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
            browser_kfs: list[dict[str, Any]] = []
            bk_file = rdir / "browser_keyframes.json"
            if bk_file.exists():
                try:
                    loaded_bk = json.loads(bk_file.read_text(encoding="utf-8"))
                    if isinstance(loaded_bk, list):
                        browser_kfs = [x for x in loaded_bk if isinstance(x, dict) and x.get("b64")]
                except Exception:
                    browser_kfs = []

            hint_dur = float(meta.get("duration_sec") or 0.0)
            kfs: list[tuple[Path, float]] = []
            try:
                kfs = _extract_video_keyframes(fpath, rdir, max_frames=10, duration_sec=hint_dur)
            except Exception:
                kfs = []

            kf_parts_built: list[dict[str, Any]] = []
            for kf, ts_sec in kfs:
                try:
                    kf_mime = _guess_mime_from_ext(kf.suffix or ".jpg")
                    kf_parts_built.append({
                        "kind": "image",
                        "mime": kf_mime,
                        "b64": base64.b64encode(kf.read_bytes()).decode("ascii"),
                        "name": f"{meta['filename']}@{ts_sec:.1f}s",
                        "ts_sec": ts_sec,
                    })
                except Exception:
                    pass
                finally:
                    # Clean up temporary extracted JPEG files immediately after reading bytes
                    if kf.name.startswith("kf_") and kf.suffix.lower() == ".jpg":
                        try:
                            kf.unlink(missing_ok=True)
                        except Exception:
                            pass

            # Fallback to browser-extracted JPEG keyframes if ffmpeg timed out or produced too few frames
            if len(kf_parts_built) < 2 and browser_kfs:
                kf_parts_built = []
                for idx_bk, bk in enumerate(browser_kfs[:12]):
                    ts_sec = float(bk.get("ts") or (idx_bk * 2.0))
                    kf_parts_built.append({
                        "kind": "image",
                        "mime": str(bk.get("mime") or "image/jpeg"),
                        "b64": str(bk["b64"]),
                        "name": f"{meta['filename']}@{ts_sec:.1f}s",
                        "ts_sec": ts_sec,
                    })

            if provider == "gemini" and not force_keyframes:
                parts.append({
                    "kind": "video",
                    "mime": mime,
                    "path": str(fpath),
                    "b64": base64.b64encode(raw).decode("ascii") if len(raw) <= 18 * 1024 * 1024 else "",
                    "name": meta["filename"],
                })
                parts.extend(kf_parts_built)
                continue
            if not kf_parts_built:
                raise HTTPException(
                    status_code=400,
                    detail="Could not extract keyframes from the video (upload smaller clip or attach image screenshots).",
                )
            parts.extend(kf_parts_built)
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
    has_remaining_fallback_keys: bool = False,
    timeout_sec: float = 90.0,
    is_chat: bool = False,
    allow_model_fallback: bool = True,
) -> tuple[dict[str, Any], str]:
    prov_name = MODEL_CATALOG.get(provider, {}).get("name", provider)
    eff_sys = (
        system_prompt
        .replace("{{ACTIVE_MODEL}}", use_model or "")
        .replace("{{ACTIVE_PROVIDER}}", f"{prov_name} ({provider})")
    )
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
                "maxOutputTokens": 2048 if is_chat else (65536 if is_thinking_model else 16384),
            }
            eff_tb = int(user.get("_thinking_budget", 0 if is_chat else 1024)) if user is not None else (0 if is_chat else 1024)
            if is_thinking_model and not expect_json:
                gen_cfg["thinkingConfig"] = {
                    "thinkingBudget": max(0, eff_tb),
                    "includeThoughts": False,
                }
            if expect_json:
                gen_cfg["responseMimeType"] = "application/json"
            return {
                "systemInstruction": {"parts": [{"text": eff_sys}]},
                "contents": [{"role": "user", "parts": gp}],
                "generationConfig": gen_cfg,
                "safetySettings": [
                    {"category": "HARM_CATEGORY_HARASSMENT", "threshold": "BLOCK_NONE"},
                    {"category": "HARM_CATEGORY_HATE_SPEECH", "threshold": "BLOCK_NONE"},
                    {"category": "HARM_CATEGORY_SEXUALLY_EXPLICIT", "threshold": "BLOCK_NONE"},
                    {"category": "HARM_CATEGORY_DANGEROUS_CONTENT", "threshold": "BLOCK_NONE"},
                ],
            }

        ok_kw: dict[str, Any] = {
            "timeout_sec": timeout_sec,
            "is_chat": is_chat,
            "allow_model_fallback": allow_model_fallback,
        }
        if api_key:
            ok_kw["override_keys"] = [api_key]
        if has_remaining_fallback_keys:
            ok_kw["has_remaining_fallback_keys"] = True
        try:
            data, used_m = await _call_gemini_raw(use_model, _gem_payload(resolved_media), user, **ok_kw)
        except HTTPException as exc:
            has_video_mp = any(mp.get("kind") == "video" for mp in media_list)
            if exc.status_code == 400 and has_video_mp and reference_ids:
                kf_parts = await asyncio.to_thread(_build_media_parts_for_refs, reference_ids, user, "gemini", True)
                data, used_m = await _call_gemini_raw(use_model, _gem_payload(kf_parts), user, **ok_kw)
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

    async with httpx.AsyncClient(timeout=httpx.Timeout(timeout_sec, connect=10.0)) as client:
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
                    "max_tokens": 2048 if is_chat else 16384,
                    "temperature": 0.35,
                    "system": eff_sys,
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
        if provider == "openrouter":
            headers["HTTP-Referer"] = "https://zuppo.studio"
            headers["X-Title"] = "Zuppo AI Studio"

        oai_user_content: Any = user_msg
        if media_list:
            img_blocks: list[dict[str, Any]] = []
            for mp in media_list:
                if mp.get("kind") == "image" and mp.get("b64"):
                    if mp.get("ts_sec") is not None:
                        img_blocks.append({"type": "text", "text": f"[Reference Video Frame @ {float(mp['ts_sec']):.1f}s]"})
                    img_blocks.append({
                        "type": "image_url",
                        "image_url": {"url": f"data:{mp['mime']};base64,{mp['b64']}"},
                    })
            if img_blocks:
                oai_user_content = [{"type": "text", "text": user_msg}, *img_blocks]

        # Lower free-tier TPM/payload caps on Groq / OpenRouter / Cerebras / Mistral
        is_free_oai = provider in {"groq", "openrouter", "cerebras", "mistral"}
        max_tok = 2048 if is_chat else (8192 if is_free_oai else 16384)
        payload: dict[str, Any] = {
            "model": use_model,
            "temperature": 0.35,
            "max_tokens": max_tok,
            "messages": [
                {"role": "system", "content": eff_sys},
                {"role": "user", "content": oai_user_content},
            ],
        }
        if expect_json:
            payload["response_format"] = {"type": "json_object"}
        resp = await client.post(f"{base_url}/chat/completions", headers=headers, json=payload)
        if resp.status_code == 400 and expect_json and "response_format" in resp.text:
            payload.pop("response_format", None)
            resp = await client.post(f"{base_url}/chat/completions", headers=headers, json=payload)
        if resp.status_code == 400 and any(k in resp.text.lower() for k in ("developer instruction", "system", "role")):
            if isinstance(oai_user_content, list):
                merged_user = [{"type": "text", "text": f"{eff_sys}\n\n{user_msg}"}, *oai_user_content[1:]]
            else:
                merged_user = f"{eff_sys}\n\n{user_msg}"
            payload["messages"] = [{"role": "user", "content": merged_user}]
            resp = await client.post(f"{base_url}/chat/completions", headers=headers, json=payload)
        if resp.status_code in {400, 413} and any(k in resp.text.lower() for k in ("max_tokens", "payload", "too large", "context", "token")):
            payload["max_tokens"] = 1024 if is_chat else 4096
            resp = await client.post(f"{base_url}/chat/completions", headers=headers, json=payload)
        if resp.status_code != 200:
            if _is_model_not_found_error(resp.status_code, resp.text):
                _mark_model_status(provider, use_model, "Unavailable", resp.text)
            elif resp.status_code in {401, 402, 403, 429, 502, 503, 504}:
                _mark_key_cooldown(api_key, 60.0)
                if api_key in get_server_key_pool(provider):
                    _record_pool_key_error(provider, api_key, resp.status_code, resp.text)
            raise HTTPException(status_code=resp.status_code, detail=f"{MODEL_CATALOG[provider]['name']} ({use_model}) error ({resp.status_code}): {_redact_secrets(resp.text)[:300]}")
        if (user.get("_record_usage", True)):
            _record_pool_key_usage(provider, api_key, tokens_est=max(1, len(user_msg) // 4))
        data = resp.json()
        choices = data.get("choices") or []
        msg_obj = (choices[0].get("message") or {}) if choices and isinstance(choices[0], dict) else {}
        raw_content = msg_obj.get("content")
        if isinstance(raw_content, list):
            text = "".join(str(part.get("text") or "") for part in raw_content if isinstance(part, dict)).strip()
        else:
            text = str(raw_content or "").strip()
        if not text:
            # Reasoning models sometimes place output in reasoning_content when content is empty
            fallback_r = str(msg_obj.get("reasoning_content") or msg_obj.get("reasoning") or "").strip()
            if fallback_r and not expect_json:
                text = fallback_r
        if not text:
            raise HTTPException(status_code=502, detail=f"{MODEL_CATALOG[provider]['name']} ({use_model}) returned an empty response.")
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
    allow_model_fallback: bool = True,
    allow_provider_fallback: bool = True,
    timeout_sec: float = 90.0,
    is_chat: bool = False,
) -> tuple[dict[str, Any], str, str]:
    """Run user's own API key FIRST, then rotate Admin's key pool & optionally fallback active models/providers."""
    provider = _normalize_provider_id(provider)
    media_list = media_parts or []
    free_cascade = ["gemini", "groq", "openrouter", "cerebras", "mistral"]
    cascade_order = [provider]
    if allow_provider_fallback:
        for fp in free_cascade:
            if fp != provider and get_provider_connection(fp, user).get("connected"):
                cascade_order.append(fp)

    last_err: Optional[Exception] = None
    tried_any_key = False
    for pid in cascade_order:
        if pid == "zuppo_local":
            continue
        conn = get_provider_connection(pid, user)
        req_model = (model.strip() if pid == provider and model else conn["model"]).strip()
        if pid == "gemini":
            req_model = normalize_gemini_model_name(req_model)
        selectable_models = _get_selectable_models_for_provider(pid)
        candidate_models: list[str] = []
        if req_model:
            candidate_models.append(req_model)
        if allow_model_fallback:
            for sm in selectable_models:
                if sm and sm not in candidate_models:
                    candidate_models.append(sm)
                if len(candidate_models) >= 5:
                    break
        if not candidate_models and MODEL_CATALOG[pid]["models"]:
            candidate_models.append(MODEL_CATALOG[pid]["models"][0])
        base_url = conn["base_url"].rstrip("/")

        user_own_key = str(conn.get("user_api_key") or "").strip()
        keys_to_try: list[str] = []
        if user_own_key and _KEY_COOLDOWNS.get(_key_id_for_key(user_own_key), 0) <= time.time():
            keys_to_try.append(user_own_key)
        admin_keys = _ordered_pool_keys(pid)
        for pk in admin_keys:
            if pk not in keys_to_try:
                keys_to_try.append(pk)
        if is_chat:
            keys_to_try = keys_to_try[:3]

        if user_own_key and _KEY_COOLDOWNS.get(_key_id_for_key(user_own_key), 0) > time.time() and admin_keys and pid == "gemini":
            user["_user_key_exhausted"] = True
            await _emit_admin_api_switch_notice(user)

        if not keys_to_try and not (pid == "gemini" and conn.get("google_oauth_token")):
            if pid == provider and len(cascade_order) == 1:
                raise HTTPException(
                    status_code=400,
                    detail=f"Model config error: {MODEL_CATALOG[pid]['name']} has no configured API key. Add your key in ⚙ API Keys / Models or ask admin to configure the server pool.",
                )
            continue

        for use_model in candidate_models:
            if not keys_to_try and pid == "gemini" and conn.get("google_oauth_token"):
                tried_any_key = True
                try:
                    raw, used_m = await _call_single_provider_with_key(
                        pid, "", use_model, base_url, system_prompt, user_msg, user, media_list, reference_ids,
                        expect_json=expect_json, timeout_sec=timeout_sec, is_chat=is_chat,
                        allow_model_fallback=allow_model_fallback,
                    )
                    return raw, pid, used_m
                except (HTTPException, LLMParseError) as exc:
                    last_err = exc
                    continue

            user_key_failed_here = False
            model_missing_here = False
            for k_idx, api_key in enumerate(keys_to_try):
                _check_job_not_cancelled()
                tried_any_key = True
                is_uk = bool(user_own_key and api_key == user_own_key)
                has_next = (k_idx + 1 < len(keys_to_try)) or (use_model != candidate_models[-1]) or (pid != cascade_order[-1])
                if not is_uk and (user_key_failed_here or user.get("_user_key_exhausted")) and pid == "gemini":
                    await _emit_admin_api_switch_notice(user)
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
                        has_remaining_fallback_keys=has_next,
                        timeout_sec=timeout_sec,
                        is_chat=is_chat,
                        allow_model_fallback=allow_model_fallback,
                    )
                    if pid != provider or used_m != model:
                        user["_backup_notice"] = user.get("_backup_notice") or f"Completed seamlessly with active model {pid}/{used_m}"
                    return raw, pid, used_m
                except (JobCancelledError, asyncio.CancelledError):
                    raise
                except HTTPException as exc:
                    _check_job_not_cancelled()
                    last_err = exc
                    err_s = str(exc.detail or "")
                    if _is_model_not_found_error(exc.status_code, err_s):
                        _mark_model_status(pid, use_model, "Unavailable", err_s)
                        model_missing_here = True
                        break  # immediately advance to next verified active model!
                    if is_uk and _is_quota_limit_error(exc.status_code, err_s):
                        user_key_failed_here = True
                        user["_user_key_exhausted"] = True
                    continue
                except LLMParseError as exc:
                    _check_job_not_cancelled()
                    last_err = exc
                    continue
                except Exception as exc:
                    _check_job_not_cancelled()
                    last_err = exc
                    continue
            if model_missing_here:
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
async def api_upload_reference_media(
    file: UploadFile = File(...),
    keyframes_json: str = Form(""),
    duration_sec: float = Form(0.0),
    user: dict = Depends(require_verified_access),
):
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

    browser_kf_count = 0
    if kind == "video" and keyframes_json.strip():
        try:
            parsed_kfs = json.loads(keyframes_json)
            if isinstance(parsed_kfs, list):
                clean_kfs = []
                for kf in parsed_kfs[:12]:
                    if isinstance(kf, dict) and isinstance(kf.get("b64"), str) and kf["b64"]:
                        clean_kfs.append({
                            "ts": round(max(0.0, float(kf.get("ts") or 0.0)), 2),
                            "mime": str(kf.get("mime") or "image/jpeg"),
                            "b64": kf["b64"][:450000],
                        })
                if clean_kfs:
                    (rdir / "browser_keyframes.json").write_text(json.dumps(clean_kfs), encoding="utf-8")
                    browser_kf_count = len(clean_kfs)
        except Exception:
            pass

    meta = {
        "ref_id": ref_id,
        "owner": user["email"],
        "filename": safe_fname,
        "display_name": orig_name[:80],
        "mime": mime,
        "kind": kind,
        "size": len(raw),
        "duration_sec": round(float(duration_sec or 0.0), 2) if duration_sec else 0.0,
        "browser_keyframes_count": browser_kf_count,
        "created_at": datetime.now().isoformat(timespec="seconds"),
    }
    (rdir / "ref_meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    return {
        "ref_id": ref_id,
        "kind": kind,
        "display_name": meta["display_name"],
        "mime": mime,
        "size": len(raw),
        "browser_keyframes_count": browser_kf_count,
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
        hint_dur = float(meta.get("duration_sec") or 0.0)
        info = _inspect_media_streams(fpath, ff_bin, fp_bin)
        dur = float(info.get("duration") or hint_dur or 0.0)
        return (round(min(600.0, dur), 2) if dur > 0 else None), (fpath if info.get("has_audio") or dur > 0 else None)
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
    """Wrap comment-stripped STORY_MODULE inside a closed IIFE with full toolkit helpers for sandbox='allow-scripts'."""
    clean_mod = strip_js_comments(story_module_js)
    toolkit_src = ""
    try:
        import engine_builder as _eb
        toolkit_src = _eb._get_sandbox_toolkit_js().replace("__TOOLKIT_HANDLE__", "'@zuppo.ai4'")
        pbr_src_json = json.dumps(_eb._load_horror_3d_pbr_src(), ensure_ascii=False)
    except Exception:
        pbr_src_json = '""'
    return f"""(function () {{
  'use strict';
  const CHARACTERS_ARG = {{}};
  {toolkit_src}
  const __pbrSrc = {pbr_src_json};
  let __sandboxHorror3DPBR = null;
  if (typeof __pbrSrc === 'string' && __pbrSrc.length > 40) {{
    try {{
      const hm = {{ exports: {{}} }};
      (new Function('module', 'exports', __pbrSrc))(hm, hm.exports);
      __sandboxHorror3DPBR = hm.exports || null;
    }} catch (_) {{ __sandboxHorror3DPBR = null; }}
  }}
  const render3DPBRHorrorScene = function (c, t, o) {{
    const opts = Object.assign({{}}, o || {{}});
    if (!opts.width) opts.width = (c && c.canvas && c.canvas.width > 360) ? c.canvas.width : 720;
    if (!opts.height) opts.height = (c && c.canvas && c.canvas.height > 640) ? c.canvas.height : 1280;
    if (!opts.destWidth) opts.destWidth = 360;
    if (!opts.destHeight) opts.destHeight = 640;
    if (__sandboxHorror3DPBR && typeof __sandboxHorror3DPBR.render3DPBRHorrorScene === 'function') {{
      __sandboxHorror3DPBR.render3DPBRHorrorScene(c, t || 0, opts);
      return;
    }}
    if (typeof draw3DHaveliCourtyard === 'function') draw3DHaveliCourtyard(c, t || 0, {{ w: 360, h: 640 }});
  }};
  const drawHorrorSubtitleHUD = function (c, w, h, t, o) {{
    if (__sandboxHorror3DPBR && typeof __sandboxHorror3DPBR.drawHorrorSubtitleHUD === 'function') {{
      __sandboxHorror3DPBR.drawHorrorSubtitleHUD(c, w || 360, h || 640, t || 0, o || {{}});
    }}
  }};
  const drawArm = function (c, sx, sy, ex, ey, hx, hy, sc, sk, o) {{
    o = o || {{}};
    c.save(); c.lineCap = 'round'; c.lineJoin = 'round';
    c.strokeStyle = o.outline || '#14100c'; c.lineWidth = (o.width || 9) + 3.6;
    c.beginPath(); c.moveTo(sx, sy); c.lineTo(ex, ey); c.lineTo(hx, hy); c.stroke();
    c.strokeStyle = sc; c.lineWidth = o.width || 9;
    c.beginPath(); c.moveTo(sx, sy); c.lineTo(ex, ey); c.lineTo(hx, hy); c.stroke();
    c.fillStyle = sk; c.strokeStyle = o.outline || '#14100c'; c.lineWidth = 2;
    c.beginPath(); c.arc(hx, hy, Math.max(4.5, (o.width || 9) * 0.55), 0, Math.PI * 2); c.fill(); c.stroke();
    if (typeof o.propFn === 'function') o.propFn(c, hx, hy);
    c.restore();
  }};
  const helpers = Object.freeze({{
    lerp: typeof lerp === 'function' ? lerp : ((a, b, f) => a + (b - a) * f),
    clamp: typeof clamp === 'function' ? clamp : ((v, lo, hi) => Math.max(lo, Math.min(hi, v))),
    smoothstep: typeof smoothstep === 'function' ? smoothstep : ((e0, e1, x) => {{ const t = Math.max(0, Math.min(1, (x - e0) / ((e1 - e0) || 1))); return t * t * (3 - 2 * t); }}),
    drawArm,
    drawCharacter: typeof drawCharacter === 'function' ? drawCharacter : function(){{}},
    draw3DClayCharacter: typeof draw3DClayCharacter === 'function' ? draw3DClayCharacter : function(){{}},
    draw3DCharacter: typeof draw3DClayCharacter === 'function' ? draw3DClayCharacter : function(){{}},
    draw3DHaveliCourtyard: typeof draw3DHaveliCourtyard === 'function' ? draw3DHaveliCourtyard : function(){{}},
    draw3DMistyNightForest: typeof draw3DMistyNightForest === 'function' ? draw3DMistyNightForest : function(){{}},
    drawRain: typeof drawRain === 'function' ? drawRain : function(){{}},
    drawFog: typeof drawFog === 'function' ? drawFog : function(){{}},
    drawLanternGlow: typeof drawLanternGlow === 'function' ? drawLanternGlow : function(){{}},
    drawFootprints: typeof drawFootprints === 'function' ? drawFootprints : function(){{}},
    drawVignette: typeof drawVignette === 'function' ? drawVignette : function(){{}},
    render3DPBRHorrorScene,
    drawHorrorSubtitleHUD,
    Horror3DPBR: __sandboxHorror3DPBR,
    drawAnimal: typeof drawAnimal === 'function' ? drawAnimal : function(){{}},
    drawBird: typeof drawBird === 'function' ? drawBird : function(){{}},
    drawTree: typeof drawTree === 'function' ? drawTree : function(){{}},
    drawCloud: typeof drawCloud === 'function' ? drawCloud : function(){{}},
    drawBadge: typeof drawBadge === 'function' ? drawBadge : function(){{}},
    drawHeart: typeof drawHeart === 'function' ? drawHeart : function(){{}},
    drawFlame: typeof drawFlame === 'function' ? drawFlame : function(){{}},
    drawLightning: typeof drawLightning === 'function' ? drawLightning : function(){{}},
    drawWatermark: typeof drawWatermark === 'function' ? drawWatermark : function(){{}},
    drawSpeechBubble: function () {{}},
    drawTypedSpeechBubble: function () {{}}
  }});

  {clean_mod}

  const mod = (typeof STORY_MODULE !== 'undefined' && STORY_MODULE) ? STORY_MODULE : null;
  if (mod && mod.SCENE_HELPERS) {{
    mod.SCENE_HELPERS.drawSpeechBubble = function () {{}};
    mod.SCENE_HELPERS.drawTypedSpeechBubble = function () {{}};
  }}
  const renderers = (mod && mod.SCENE_RENDERERS) ? mod.SCENE_RENDERERS : {{}};
  const renderSceneFn = (mod && typeof mod.renderScene === 'function') ? mod.renderScene : null;
  const defaultHandle = (mod && mod.STORY && mod.STORY.handle) ? mod.STORY.handle : '@zuppo.ai4';
  const modChars = (mod && mod.CHARACTERS && typeof mod.CHARACTERS === 'object') ? mod.CHARACTERS : {{}};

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
    let rMin = 255, rMax = 0, gMin = 255, gMax = 0, bMin = 255, bMax = 0, lumaSum = 0;
    const vec = new Uint8Array(18 * 32 * 3);
    for (let i = 0, j = 0; i < d.length; i += 4, j += 3) {{
      const r = d[i], g = d[i + 1], b = d[i + 2];
      vec[j] = r; vec[j + 1] = g; vec[j + 2] = b;
      lumaSum += 0.299 * r + 0.587 * g + 0.114 * b;
      if (r < rMin) rMin = r; if (r > rMax) rMax = r;
      if (g < gMin) gMin = g; if (g > gMax) gMax = g;
      if (b < bMin) bMin = b; if (b > bMax) bMax = b;
    }}
    return {{ vec, variance: (rMax - rMin) + (gMax - gMin) + (bMax - bMin), avgLuma: lumaSum / (18 * 32) }};
  }}

  function drawSafetyFallbackScene(targetCtx, sceneType, lt) {{
    targetCtx.save();
    const low = String(sceneType || '').toLowerCase();
    if (/forest|jungle|woods|snow|night|road|outside/.test(low) && typeof draw3DMistyNightForest === 'function') {{
      draw3DMistyNightForest(targetCtx, lt, {{ w: 360, h: 640, rain: true, footprints: true }});
    }} else if (typeof draw3DHaveliCourtyard === 'function') {{
      draw3DHaveliCourtyard(targetCtx, lt, {{ w: 360, h: 640, rain: true }});
    }}
    const keys = Object.keys(modChars).slice(0, 3);
    const xs = keys.length === 1 ? [180] : (keys.length === 2 ? [118, 242] : [78, 180, 282]);
    keys.forEach((ck, idx) => {{
      try {{
        helpers.drawCharacter(targetCtx, modChars[ck], {{ x: xs[idx] || 180, y: 468, scale: 0.96, isSpeaking: true }}, lt);
      }} catch (_) {{}}
    }});
    targetCtx.restore();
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
    }} catch (_sceneErr) {{
      drawSafetyFallbackScene(targetCtx, sceneType, lt);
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
          if (midThumb && (midThumb.variance < 10 || midThumb.avgLuma < 8)) {{
            // Recover visually instead of crashing user preview to black screen
            drawSafetyFallbackScene(ctx, cl.sceneType, dur * 0.5);
            midThumb = sampleThumb();
          }}
          if (midThumb) thumbs.push({{ sceneType: cl.sceneType, vec: midThumb.vec }});
        }}
        for (let a = 0; a < thumbs.length; a++) {{
          for (let b = a + 1; b < thumbs.length; b++) {{
            const va = thumbs[a].vec, vb = thumbs[b].vec;
            let diff = 0;
            for (let k = 0; k < va.length; k++) diff += Math.abs(va[k] - vb[k]);
            if ((diff / va.length) < 0.2) {{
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

    clean_story = (story_txt or "").strip()
    low_s = clean_story.lower()
    low_p = (prompt_txt or "").strip().lower()
    has_ref = bool(reference_ids)
    clone_basis = f"{low_p} {low_s}" if len(clean_story) < 40 else low_p
    clone_kw = (
        any(
            k in clone_basis
            for k in (
                "clone this", "clone video", "clone kr", "clone kar",
                "remake video", "match attached", "copy this video", "exact same video",
                "same to same", "same background", "same location", "same dialogue",
                "same dialouge", "same animation", "same video", "sab same",
                "copy krna", "copy karna", "same voice", "same scene",
            )
        )
        or bool(re.search(r"\bclone\b", clone_basis))
    )
    if has_ref or clone_kw:
        return "clone"

    if active_run_id:
        new_kw = any(
            k in low_p
            for k in (
                "new story", "new video", "brand new", "create a story",
                "different story", "start over", "story banao", "kahani banao",
                "story dedo", "kahani dedo",
            )
        )
        if new_kw:
            return "new"
        # If user supplied story text (not starting with an edit verb), ALWAYS build a new video.
        if clean_story and not re.match(r"^(fix|change|replace|swap|update|edit|improve|enhance|add|remove|make|upgrade|polish)\b", low_s):
            return "new"
        edit_kw = any(
            k in low_p
            for k in (
                "change scene", "in scene", "scene 1", "scene 2", "scene 3", "scene 4", "scene 5",
                "scene 6", "scene 7", "scene 8", "clip ", "fix scene", "fix text",
                "change background", "make it faster", "make it slower", "speed up", "slow down",
                "add rain", "yellow box", "subtitle", "give him", "give her", "put a ",
                "change character", "replace character", "swap character",
                "improve", "enhance", "upgrade", "polish", "refine", "make it",
                "3d", "4d", "horror", "scary", "blood", "darker", "better", "longer", "shorter", "behtar",
            )
        )
        if edit_kw:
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
    for k_tmp in ("_backup_notice", "_switched_to_admin_api", "_switch_message", "_switch_emitted", "_user_key_exhausted", "_last_pct"):
        user.pop(k_tmp, None)

    async def _emit(pct: int, stage: str, message: str):
        user["_last_pct"] = pct
        if progress_cb is not None:
            await progress_cb({"pct": pct, "stage": stage, "message": message})

    user["_progress_cb"] = progress_cb

    raw_tier = str(req.style_tier or "2d_classic").strip().lower()
    style_tier = raw_tier if raw_tier in {"premium", "3d_clay"} else "2d_classic"
    _require_active_pass_unblocked(user, style_tier=style_tier)
    _check_job_not_cancelled()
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
        max(5.0, min(600.0, float(req.target_duration)))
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
        req.provider = _normalize_provider_id(req.provider)
        if req.provider not in MODEL_CATALOG:
            raise HTTPException(status_code=400, detail="Model configuration error: select a supported AI model.")

        batch_size = 4 if req.provider == "gemini" else 2
        batch_delay = 0.45 if req.provider == "gemini" else 1.0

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
                await _emit(int(cp.get("pct") or 78), "verify", "Resuming from saved checkpoint...")

                # Resume any remaining unfinished Stage 2 scene batches cleanly!
                resume_check = await asyncio.to_thread(inspect_and_verify_story_module, script_source, handle, False, style_tier)
                extracted_res = resume_check.get("extracted") or {}
                missing_res = list(resume_check.get("missingSceneTypes") or [])
                if extracted_res and missing_res:
                    _, _, helpers_only = _extract_js_decl_span(script_source, "SCENE_HELPERS")
                    chars_json = json.dumps(extracted_res.get("characters") or {}, ensure_ascii=False)
                    story_json = json.dumps(extracted_res.get("story") or {}, ensure_ascii=False)
                    total_b = max(1, (len(missing_res) + batch_size - 1) // batch_size)
                    for batch_idx, b_i in enumerate(range(0, len(missing_res), batch_size), start=1):
                        _check_job_not_cancelled()
                        if batch_idx > 1:
                            await asyncio.sleep(batch_delay)
                            _check_job_not_cancelled()
                        batch_miss = missing_res[b_i : b_i + batch_size]
                        pct_val = min(78, 54 + int((batch_idx / total_b) * 22))
                        await _emit(pct_val, "render", f"Rendering scenes (Resumed Batch {batch_idx}/{total_b})...")
                        c_sys, c_user = build_natural_continuation_prompt(
                            plan_text, chars_json, story_json, helpers_only or "{}", batch_miss, handle=handle, style_tier=style_tier,
                        )
                        try:
                            user["_thinking_budget"] = 0
                            c_res, provider_used, model_used = await call_connected_model(
                                req.provider, req.model or "", c_sys, c_user, user, expect_json=False,
                            )
                        except (JobCancelledError, asyncio.CancelledError):
                            raise
                        except HTTPException as exc:
                            _save_generation_checkpoint(run_id, user.get("email") or "", {
                                "pct": pct_val, "mode": mode, "effective_instr": effective_instr,
                                "plan_text": plan_text, "script_source": script_source,
                                "current_batch": batch_idx, "total_batches": total_b,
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
                        _save_generation_checkpoint(run_id, user.get("email") or "", {
                            "pct": pct_val, "mode": mode, "effective_instr": effective_instr,
                            "plan_text": plan_text, "script_source": script_source,
                            "completed_batches": batch_idx, "total_batches": total_b,
                            "history": history, "history_index": history_index,
                            "ref_audio_path": str(ref_audio_path or ""),
                            "prev_audio_path": str(prev_audio_path or ""),
                        })
            else:
                run_provider = req.provider
                run_model = req.model or ""
                if req.reference_ids:
                    if not MODEL_CATALOG[req.provider].get("supports_vision"):
                        gem_conn = get_provider_connection("gemini", user)
                        if gem_conn.get("connected"):
                            gem_models = _get_selectable_models_for_provider("gemini")
                            run_provider = "gemini"
                            run_model = gem_models[0] if gem_models else "gemini-3.5-flash"
                            user["_backup_notice"] = f"Media/Video analysis routed automatically via Gemini Flash ({req.provider} is text-only)."
                        else:
                            raise HTTPException(
                                status_code=400,
                                detail=f"Clone Video / attached media requires a vision/video model (e.g. Gemini Flash). {MODEL_CATALOG[req.provider]['name']} is text-only and no Gemini key is configured.",
                            )
                    media_parts = await asyncio.to_thread(_build_media_parts_for_refs, req.reference_ids, user, run_provider)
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
                    _check_job_not_cancelled()
                    sys_p, user_p = build_natural_followup_edit_prompt(
                        job_state["plan_text"],
                        job_state["script_source"],
                        effective_instr or effective_story,
                        selected_clip_id=req.selected_clip_id,
                        playhead_sec=req.playhead_sec,
                        handle=handle,
                        lang=lang,
                        selected_characters=sel_chars,
                        style_tier=style_tier,
                    )
                    raw_res, provider_used, model_used = await call_connected_model(
                        run_provider, run_model, sys_p, user_p, user,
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
                        run_provider, run_model, sys_p, user_p, user,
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
                    _check_job_not_cancelled()
                    first_check = await asyncio.to_thread(inspect_and_verify_story_module, script_source, handle, False, style_tier)
                    extracted_first = first_check.get("extracted") or {}
                    missing_types = list(first_check.get("missingSceneTypes") or [])
                    if extracted_first and missing_types:
                        _, _, helpers_only = _extract_js_decl_span(script_source, "SCENE_HELPERS")
                        chars_json = json.dumps(extracted_first.get("characters") or {}, ensure_ascii=False)
                        story_json = json.dumps(extracted_first.get("story") or {}, ensure_ascii=False)
                        total_batches = max(1, (len(missing_types) + batch_size - 1) // batch_size)
                        for batch_idx, b_i in enumerate(range(0, len(missing_types), batch_size), start=1):
                            _check_job_not_cancelled()
                            if batch_idx > 1:
                                await asyncio.sleep(batch_delay)  # throttle burst to prevent 429 on free tiers
                                _check_job_not_cancelled()
                            batch_miss = missing_types[b_i : b_i + batch_size]
                            pct_val = min(78, 54 + int((batch_idx / total_batches) * 22))
                            await _emit(pct_val, "render", f"Rendering scenes (Batch {batch_idx}/{total_batches})...")
                            c_sys, c_user = build_natural_continuation_prompt(
                                plan_text, chars_json, story_json, helpers_only or "{}", batch_miss, handle=handle, style_tier=style_tier,
                            )
                            try:
                                cont_p = provider_used if provider_used in MODEL_CATALOG else run_provider
                                cont_m = model_used or run_model
                                user["_thinking_budget"] = 0
                                c_res, provider_used, model_used = await call_connected_model(
                                    cont_p, cont_m, c_sys, c_user, user, expect_json=False,
                                )
                            except (JobCancelledError, asyncio.CancelledError):
                                raise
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
                            _save_generation_checkpoint(run_id, user.get("email") or "", {
                                "pct": pct_val, "mode": mode, "effective_instr": effective_instr,
                                "plan_text": plan_text, "script_source": script_source,
                                "completed_batches": batch_idx, "total_batches": total_batches,
                                "history": history, "history_index": history_index,
                                "ref_audio_path": str(ref_audio_path or ""),
                                "prev_audio_path": str(prev_audio_path or ""),
                            })

            # Save checkpoint before Pre-Flight Verification & Surgical Repair (eliminates 93% total loss!)
            _save_generation_checkpoint(run_id, user.get("email") or "", {
                "pct": 82, "mode": mode, "effective_instr": effective_instr,
                "plan_text": plan_text, "script_source": script_source,
                "history": history, "history_index": history_index,
                "ref_audio_path": str(ref_audio_path or ""),
                "prev_audio_path": str(prev_audio_path or ""),
            })

            _check_job_not_cancelled()
            await _emit(82, "verify", "Checking scene transitions...")
            ver = await asyncio.to_thread(inspect_and_verify_story_module, script_source, handle, True, style_tier)
            repair_attempt = 0
            while not ver.get("ok") and repair_attempt < 2:
                _check_job_not_cancelled()
                repair_attempt += 1
                failing_sts = list(ver.get("failingSceneTypes") or [])
                errs_list = list(ver.get("errors") or [])
                use_surgical = bool(ver.get("extracted") and failing_sts and len(failing_sts) <= 6)
                if not use_surgical and repair_attempt > 1:
                    break
                pct_rep = 85 + repair_attempt * 4
                await _emit(
                    pct_rep,
                    "repair",
                    f"Repairing {len(failing_sts)} scene(s) ({repair_attempt}/2)..." if use_surgical else "Refining scene frames...",
                )
                try:
                    if use_surgical:
                        rep_sys, rep_user = build_surgical_scene_repair_prompt(
                            plan_text, script_source, failing_sts, errs_list, handle=handle, style_tier=style_tier,
                        )
                    else:
                        rep_sys, rep_user = build_natural_repair_prompt(
                            plan_text, script_source, errs_list, handle=handle, style_tier=style_tier,
                        )
                    rep_p = provider_used if provider_used in MODEL_CATALOG else run_provider
                    rep_m = model_used or run_model
                    user["_thinking_budget"] = 0
                    rep_res, provider_used, model_used = await call_connected_model(
                        rep_p, rep_m, rep_sys, rep_user, user, expect_json=False,
                    )
                except (JobCancelledError, asyncio.CancelledError):
                    raise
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
                _check_job_not_cancelled()
                ver = await asyncio.to_thread(inspect_and_verify_story_module, script_source, handle, True, style_tier)

            # Last-resort per-scene isolation if <= 2 scenes failed after repair retries while majority succeeded
            if not ver.get("ok") and ver.get("extracted"):
                failing_sts = list(ver.get("failingSceneTypes") or [])
                all_r_keys = list((ver["extracted"] or {}).get("rendererKeys") or [])
                if failing_sts and len(all_r_keys) >= 2 and len(failing_sts) < len(all_r_keys):
                    patched_src = isolate_broken_scene_in_module(
                        script_source, failing_sts, list(ver.get("errors") or [])
                    )
                    re_ver = await asyncio.to_thread(inspect_and_verify_story_module, patched_src, handle, True, style_tier)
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
    if len(history) > 100:
        history = history[-100:]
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
    switched_admin = bool(user.pop("_switched_to_admin_api", False))
    switch_message = str(user.pop("_switch_message", "") or "")
    user.pop("_progress_cb", None)
    user.pop("_switch_emitted", None)
    user.pop("_user_key_exhausted", None)
    user.pop("_last_pct", None)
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
        "switchedToAdminApi": switched_admin,
        "switchMessage": switch_message,
        "story_meta": story_meta,
        "recommendations": _build_video_recommendations(story_meta, style_tier=style_tier),
        "can_undo": history_index > 0,
        "can_redo": history_index < len(history) - 1,
        "preview_url": f"/preview/{run_id}",
    }
    await _emit(100, "done", "Finalizing preview...")
    return result


def _build_video_recommendations(story_meta: dict[str, Any], style_tier: str = "2d_classic") -> list[dict[str, str]]:
    """Build actionable improvement recommendations tailored to the generated video."""
    clips = list(story_meta.get("clips") or [])
    beats = list(story_meta.get("beats") or [])
    dur = float(story_meta.get("duration") or 0.0)
    lang = str(story_meta.get("lang") or "english").lower()
    recs: list[dict[str, str]] = []

    if clips:
        sc1 = clips[0].get("title") or "Scene 1"
        recs.append({
            "label": f"🎬 Boost {sc1} Hook & Zoom",
            "kind": "edit",
            "prompt": f"In Scene 1 ({sc1}), add stronger opening camera zoom, expressive character pose, and dramatic lighting.",
        })
    if len(clips) >= 2:
        sc2 = clips[1].get("title") or "Scene 2"
        recs.append({
            "label": f"🌧 Add Weather / Mood to {sc2}",
            "kind": "edit",
            "prompt": f"In Scene 2 ({sc2}), enhance the background atmosphere with dynamic lighting, subtle weather/particles, and richer props.",
        })
    if dur > 0 and dur < 25:
        recs.append({
            "label": "⏱ Add Breathing Pauses & Expressions",
            "kind": "edit",
            "prompt": "Slow down pacing slightly, add emotional facial expressions and an engaging ending beat.",
        })
    elif dur >= 25:
        recs.append({
            "label": "⚡ Tighten Pacing for Higher Retention",
            "kind": "edit",
            "prompt": "Make scene transitions punchier and keep subtitles crisp for stronger viewer retention.",
        })
    if beats:
        recs.append({
            "label": "📝 Polish Subtitles & Highlight Words",
            "kind": "edit",
            "prompt": f"Make {lang} subtitles punchier with stronger gold highlight words and clearer dialogue rhythm.",
        })
    return recs[:4]


def _pick_chat_provider(req_provider: str, user: dict[str, Any]) -> tuple[str, str]:
    pid = _normalize_provider_id(req_provider or "gemini")
    if pid != "zuppo_local" and pid in MODEL_CATALOG and get_provider_connection(pid, user).get("connected"):
        return pid, ""
    for cand in ("gemini", "groq", "openrouter", "cerebras", "mistral", "deepseek", "claude"):
        conn = get_provider_connection(cand, user)
        if conn.get("connected"):
            return cand, str(conn.get("model") or "")
    raise HTTPException(
        status_code=400,
        detail="No AI chat model (Gemini / Groq / OpenRouter) is connected yet. Add an API key or ask Admin to enable a model.",
    )


def _extract_chat_actions_block(raw_text: str) -> tuple[str, list[dict[str, str]]]:
    txt = str(raw_text or "").strip()
    recs: list[dict[str, str]] = []
    m = re.search(r"<actions>\s*(\[[\s\S]*?\])\s*</actions>", txt, re.IGNORECASE)
    if m:
        try:
            arr = json.loads(m.group(1))
            if isinstance(arr, list):
                for item in arr[:4]:
                    if not isinstance(item, dict):
                        continue
                    lbl = strip_markdown_text(item.get("label") or "")[:48]
                    kind = str(item.get("kind") or "chat").lower()
                    if kind not in {"edit", "new", "chat"}:
                        kind = "chat"
                    pr = strip_markdown_text(item.get("prompt") or "")[:1200]
                    st = strip_markdown_text(item.get("story") or "")[:6000]
                    if lbl and (pr or st):
                        recs.append({"label": lbl, "kind": kind, "story": st, "prompt": pr})
        except Exception:
            recs = []
        txt = (txt[:m.start()] + txt[m.end():]).strip()
    return txt, recs


def _model_supports_vision(provider: str, model_id: str) -> bool:
    pid = _normalize_provider_id(provider)
    if MODEL_CATALOG.get(pid, {}).get("supports_vision"):
        return True
    if pid == "openrouter":
        low = str(model_id or "").lower()
        return any(k in low for k in ("vision", "-vl", "gemini", "gpt-4o", "gpt-4.1", "claude-3", "claude-sonnet-4", "llama-4", "gemma-3", "mistral-small-3", "pixtral", "internvl"))
    return False


@app.post("/api/studio/chat")
async def api_studio_chat(
    req: StudioChatReq,
    user: dict = Depends(require_verified_access),
):
    """Real conversational AI chat via the user's selected LLM (strictly respecting model choice + attached media)."""
    _require_active_pass_unblocked(user, style_tier="2d_classic")
    user_msg = strip_markdown_text(req.message)
    ref_ids = [str(r).strip() for r in (req.reference_ids or []) if str(r).strip()][:6]
    if not user_msg and not ref_ids:
        raise HTTPException(status_code=400, detail="Please enter a message or attach media.")
    if not user_msg:
        user_msg = "Please analyze the attached video/image."

    active_meta: Optional[dict[str, Any]] = None
    if req.active_run_id:
        try:
            rdir = safe_run_dir(req.active_run_id)
            verify_dir_owner(rdir, "meta.json", user)
            jstate = _load_hidden_job_state(rdir)
            if isinstance(jstate.get("story_meta"), dict) and jstate["story_meta"]:
                active_meta = jstate["story_meta"]
        except Exception:
            active_meta = None

    chat_prov, fallback_model = _pick_chat_provider(req.provider or "gemini", user)
    chat_model = (req.model or "").strip() if chat_prov == _normalize_provider_id(req.provider or "") else fallback_model
    if not chat_model:
        chat_model = fallback_model or str((MODEL_CATALOG.get(chat_prov) or {}).get("models", [""])[0])

    media_parts: list[dict[str, Any]] = []
    routed_for_vision = False
    if ref_ids:
        if not _model_supports_vision(chat_prov, chat_model):
            gem_conn = get_provider_connection("gemini", user)
            if gem_conn.get("connected"):
                gem_models = _get_selectable_models_for_provider("gemini")
                chat_prov = "gemini"
                chat_model = gem_models[0] if gem_models else "gemini-3.5-flash"
                routed_for_vision = True
            else:
                raise HTTPException(
                    status_code=400,
                    detail=f"Attached video/image inspection requires a vision model (e.g. Gemini Flash). {MODEL_CATALOG.get(chat_prov, {}).get('name', chat_prov)} is text-only and no Gemini key is configured.",
                )
        media_parts = await asyncio.to_thread(_build_media_parts_for_refs, ref_ids, user, chat_prov)

    active_summary = "No video generated yet."
    if active_meta:
        clips_brief = [
            {
                "scene": i + 1,
                "title": c.get("title"),
                "duration": c.get("srcDuration"),
                "transition": c.get("transition"),
            }
            for i, c in enumerate((active_meta.get("clips") or [])[:40])
        ]
        chars_brief = [
            {"name": c.get("name"), "species": c.get("species"), "traits": c.get("traits")}
            for c in list((active_meta.get("characters") or {}).values())[:16]
        ]
        beats_brief = [
            str(b.get(active_meta.get("lang") or "english") or b.get("hinglish") or "")[:90]
            for b in (active_meta.get("beats") or [])[:40]
        ]
        active_summary = json.dumps(
            {
                "title": active_meta.get("title"),
                "duration": active_meta.get("duration"),
                "aspectRatio": active_meta.get("aspectRatio"),
                "lang": active_meta.get("lang"),
                "characters": chars_brief,
                "scenes": clips_brief,
                "subtitle_lines": beats_brief,
            },
            ensure_ascii=False,
        )

    hist_lines: list[str] = []
    for h in (req.history or [])[-10:]:
        if isinstance(h, dict):
            role = "User" if str(h.get("role") or "") == "user" else "Assistant"
            txt = strip_markdown_text(h.get("text") or "")[:800]
            if txt:
                hist_lines.append(f"{role}: {txt}")

    sys_prompt = (
        "You are a real, intelligent conversational AI assistant and creative video director inside Zuppo AI Studio.\n"
        "ACTIVE MODEL IDENTITY: You are currently running on model `{{ACTIVE_MODEL}}` via provider `{{ACTIVE_PROVIDER}}`.\n"
        "CRITICAL RULES:\n"
        "1. ALWAYS reply naturally in the EXACT same language, script, and tone the user wrote their message in (e.g., if user asks in Hinglish -> reply in natural Hinglish; if pure Hindi Devanagari -> reply in Hindi; if English -> reply in English; if any other language -> reply in that language). NEVER force a fixed template or canned default answer.\n"
        "2. MODEL TRANSPARENCY: If the user asks which AI model or provider you are using (e.g. 'which ai model', 'kon sa model'), answer directly and truthfully using the exact active model `{{ACTIVE_MODEL}}` and provider `{{ACTIVE_PROVIDER}}`. NEVER claim to be Gemini or a 'custom fine-tuned Gemini architecture' unless `{{ACTIVE_MODEL}}` is actually a Gemini model.\n"
        "3. Answer whatever the user asks directly and helpfully — whether it is general conversation, analyzing attached video/image media, story writing, hook ideas, script feedback, or reviewing/improving their active video.\n"
        "4. SLASH-COMMAND RECOMMENDATIONS IN CHAT (`/word` tags): Whenever the user asks about or shares a story, prompt, or wants to improve their video, ALWAYS recommend 3–5 matching slash commands tailored to their exact story in three clear groups — Look/Color (e.g. `/RainyNight`, `/MidnightIndigo`, `/LanternLight`, `/3DCGIMatte`, `/Moody`, `/VibrantPop`, `/HighKeyPortrait`, `/GoldenHour`), Camera (e.g. `/SlowDollyIn`, `/CreepingZoom`, `/ThreeShot`, `/CrashZoom`, `/HandheldShaky`, `/Orbit360`), and Pacing/Audio (e.g. `/FoleyRainAmbience`, `/SfxRiser`, `/JumpCut`, `/SubtitleBoldCenter`, `/CleanBottomSafeZone`) — plus note any missing production essentials (lighting, camera motion, VFX, sound cues, safe subtitle zone).\n"
        "5. Use clean Markdown formatting (bold headings, numbered points, short bullets, inline `code` when helpful) so your answer reads clearly.\n"
        "6. ONLY when helpful (e.g., when suggesting a new story to generate or specific edits to the active video), you may optionally append a single `<actions>[...]</actions>` JSON array at the very end of your message:\n"
        '   `<actions>[{"label":"Short button label","kind":"edit"|"new"|"chat","story":"full story if kind=new","prompt":"exact instruction or follow-up"}]</actions>`\n'
        "   - Use `kind=\"edit\"` only if ACTIVE GENERATED VIDEO exists.\n"
        "   - Use `kind=\"new\"` only if offering a ready-to-generate story.\n"
        "   - For normal Q&A/chat, you can omit `<actions>` completely."
    )
    media_note = f"\nATTACHED MEDIA: {len(media_parts)} reference video/image part(s) attached below — inspect them carefully when answering.\n" if media_parts else ""
    user_prompt = (
        f"ACTIVE GENERATED VIDEO: {active_summary}\n"
        + media_note
        + ("CONVERSATION HISTORY:\n" + "\n".join(hist_lines) + "\n\n" if hist_lines else "")
        + f"USER MESSAGE:\n{user_msg}"
    )

    user["_thinking_budget"] = 0
    try:
        raw_res, used_p, used_m = await call_connected_model(
            chat_prov,
            chat_model,
            sys_prompt,
            user_prompt,
            user,
            media_parts=media_parts,
            reference_ids=ref_ids,
            expect_json=False,
            allow_model_fallback=False,
            allow_provider_fallback=False,
            timeout_sec=30.0,
            is_chat=True,
        )
    finally:
        user.pop("_thinking_budget", None)
    raw_reply = str(raw_res.get("raw_text") or "").strip()
    if not raw_reply:
        raise HTTPException(status_code=502, detail="AI model returned an empty response.")
    clean_reply, recs = _extract_chat_actions_block(raw_reply)
    if not active_meta:
        recs = [r for r in recs if r.get("kind") != "edit"]
    return {
        "reply": clean_reply or raw_reply,
        "recommendations": recs,
        "provider": used_p,
        "model": used_m,
        "routed_for_vision": routed_for_vision,
    }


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
    job_id = _sanitize_job_id(req.job_id) or f"job_{uuid.uuid4().hex[:12]}"
    _register_active_job(job_id, user.get("email") or "", task=asyncio.current_task())
    tok = _ACTIVE_JOB_VAR.set(job_id)
    try:
        res = await _run_studio_generate_pipeline(req, request, user, response=response)
        res["job_id"] = job_id
        return res
    except (JobCancelledError, asyncio.CancelledError) as exc:
        raise HTTPException(status_code=499, detail="Generation stopped.") from exc
    finally:
        _ACTIVE_JOB_VAR.reset(tok)
        _unregister_active_job(job_id)


@app.post("/api/jobs/{job_id}/cancel")
async def api_cancel_job(
    job_id: str,
    user: dict = Depends(require_verified_access),
):
    """Cancel an active generation job immediately on backend (aborts Gemini requests & ffmpeg)."""
    return _cancel_active_job(
        job_id,
        requester_email=str(user.get("email") or ""),
        is_admin=bool(user.get("is_admin")),
    )


@app.post("/api/studio/generate/stream")
async def api_studio_generate_stream(
    req: GenerateVideoReq,
    request: Request,
    user: dict = Depends(require_verified_access),
):
    """Stream real pipeline milestone progress events (NDJSON) for the centered % circular loader."""
    job_id = _sanitize_job_id(req.job_id) or f"job_{uuid.uuid4().hex[:12]}"
    queue: asyncio.Queue[Optional[str]] = asyncio.Queue()

    async def _progress(evt: dict[str, Any]):
        _check_job_not_cancelled(job_id)
        await queue.put(json.dumps({**evt, "job_id": job_id}, ensure_ascii=False) + "\n")

    def _parse_checkpoint_err(raw_detail: str) -> tuple[str, str, int]:
        m = re.match(r"^\[checkpoint:([a-zA-Z0-9_-]+):(\d+)\]\s*([\s\S]*)$", raw_detail or "")
        if m:
            return m.group(3).strip(), m.group(1), int(m.group(2))
        return raw_detail, "", 0

    async def _runner():
        tok = _ACTIVE_JOB_VAR.set(job_id)
        try:
            res = await _run_studio_generate_pipeline(req, request, user, response=None, progress_cb=_progress)
            _check_job_not_cancelled(job_id)
            if isinstance(res, dict):
                res["job_id"] = job_id
            await queue.put(json.dumps({"pct": 100, "stage": "done", "message": "Finalizing preview...", "done": True, "job_id": job_id, "result": res}, ensure_ascii=False) + "\n")
        except (JobCancelledError, asyncio.CancelledError):
            await queue.put(json.dumps({"cancelled": True, "status": "cancelled", "job_id": job_id, "detail": "Generation stopped."}, ensure_ascii=False) + "\n")
        except HTTPException as exc:
            clean_msg, cp_run_id, cp_pct = _parse_checkpoint_err(str(exc.detail))
            await queue.put(json.dumps({
                "error": True, "status": exc.status_code, "detail": clean_msg,
                "checkpoint_run_id": cp_run_id, "checkpoint_pct": cp_pct, "job_id": job_id,
            }, ensure_ascii=False) + "\n")
        except Exception as exc:
            await queue.put(json.dumps({"error": True, "status": 500, "detail": str(exc), "job_id": job_id}, ensure_ascii=False) + "\n")
        finally:
            _ACTIVE_JOB_VAR.reset(tok)
            _unregister_active_job(job_id)
            await queue.put(None)

    task = asyncio.create_task(_runner())
    _register_active_job(job_id, user.get("email") or "", task=task)

    async def _gen():
        try:
            while True:
                item = await queue.get()
                if item is None:
                    break
                yield item
        finally:
            _cancel_active_job(job_id, requester_email=str(user.get("email") or ""), is_admin=True)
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


def _user_chat_store_path(email: str) -> Path:
    clean = (email or "").strip().lower() or "anonymous"
    digest = hashlib.sha256(clean.encode("utf-8")).hexdigest()[:24]
    return CHATS_DIR / f"chats_{digest}.json"


def _prune_and_load_user_chats(email: str) -> list[dict[str, Any]]:
    path = _user_chat_store_path(email)
    if not path.exists():
        return []
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        items = raw.get("chats", []) if isinstance(raw, dict) else (raw if isinstance(raw, list) else [])
    except Exception:
        items = []
    now_ms = int(time.time() * 1000)
    kept = []
    for it in items:
        if not isinstance(it, dict) or not it.get("chat_id"):
            continue
        upd = int(it.get("updated_at_ms") or it.get("created_at_ms") or now_ms)
        if (now_ms - upd) <= CHAT_RETENTION_MS:
            kept.append(it)
    kept.sort(key=lambda x: int(x.get("updated_at_ms") or x.get("created_at_ms") or 0), reverse=True)
    kept = kept[:80]
    if len(kept) != len(items):
        try:
            path.write_text(json.dumps({"chats": kept}, ensure_ascii=False, indent=2), encoding="utf-8")
        except Exception:
            pass
    return kept


def _save_user_chats_list(email: str, chats: list[dict[str, Any]]) -> None:
    path = _user_chat_store_path(email)
    path.parent.mkdir(parents=True, exist_ok=True)
    _atomic_write_json(path, {"chats": chats[:80], "updated_at_ms": int(time.time() * 1000)})


class ChatSessionUpsertReq(BaseModel):
    chat_id: str = Field(..., min_length=1, max_length=120)
    title: str = Field("", max_length=160)
    messages: list[dict[str, Any]] = Field(default_factory=list)
    active_run_id: Optional[str] = None
    created_at_ms: Optional[int] = None
    updated_at_ms: Optional[int] = None


@app.get("/api/studio/chats")
async def api_list_user_chats(_user: dict = Depends(require_verified_access), response: Response = None):
    if response is not None:
        response.headers["Cache-Control"] = "no-store, private"
    email = (_user.get("email") or "").strip().lower()
    chats = _prune_and_load_user_chats(email)
    return {"chats": chats, "retention_days": CHAT_RETENTION_DAYS}


@app.post("/api/studio/chats")
async def api_upsert_user_chat(req: ChatSessionUpsertReq, _user: dict = Depends(require_verified_access)):
    email = (_user.get("email") or "").strip().lower()
    chats = _prune_and_load_user_chats(email)
    now_ms = int(time.time() * 1000)
    cid = re.sub(r"[^a-zA-Z0-9_-]", "", req.chat_id)[:96] or f"chat_{now_ms}"
    clean_msgs = [m for m in (req.messages or []) if isinstance(m, dict)][-60:]
    existing = next((c for c in chats if c.get("chat_id") == cid), None)
    entry = {
        "chat_id": cid,
        "title": (req.title or (existing.get("title") if existing else "") or "Untitled Chat").strip()[:120] or "Untitled Chat",
        "messages": clean_msgs,
        "active_run_id": req.active_run_id or (existing.get("active_run_id") if existing else None),
        "created_at_ms": int(req.created_at_ms or (existing.get("created_at_ms") if existing else now_ms)),
        "updated_at_ms": int(req.updated_at_ms or now_ms),
    }
    remaining = [c for c in chats if c.get("chat_id") != cid]
    remaining.insert(0, entry)
    remaining.sort(key=lambda x: int(x.get("updated_at_ms") or 0), reverse=True)
    _save_user_chats_list(email, remaining)
    return {"ok": True, "chat": entry, "retention_days": CHAT_RETENTION_DAYS}


@app.delete("/api/studio/chats/{chat_id}")
async def api_delete_user_chat(chat_id: str, _user: dict = Depends(require_verified_access)):
    email = (_user.get("email") or "").strip().lower()
    chats = _prune_and_load_user_chats(email)
    cid = re.sub(r"[^a-zA-Z0-9_-]", "", chat_id)
    kept = [c for c in chats if c.get("chat_id") != cid]
    _save_user_chats_list(email, kept)
    return {"ok": True, "remaining": len(kept)}


@app.post("/api/studio/import-script")
async def api_import_user_script(req: ImportUserJsReq, user: dict = Depends(require_verified_access)):
    """Import a standalone Tampermonkey .user.js / STORY_MODULE script into the sandboxed studio after verification."""
    _require_active_pass_unblocked(user, style_tier="2d_classic")
    parsed = parse_imported_tampermonkey_userjs(req.script)
    handle = (req.handle or parsed.get("handle") or "@zuppo.ai4").strip() or "@zuppo.ai4"
    lang = req.lang if req.lang in {"english", "hinglish", "hindi"} else "english"
    aspect_ratio = req.aspect_ratio if req.aspect_ratio in {"9:16", "16:9", "1:1", "4:5"} else str(parsed.get("aspectRatio") or "9:16")

    if "STORY_MODULE" in req.script:
        raw_mod = req.script
    else:
        run_id_tmp = f"imp_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}"
        story_obj = {
            "title": parsed.get("title") or "Imported Story",
            "handle": handle,
            "totalDuration": parsed.get("totalDuration") or 12.0,
            "fps": 30,
            "clips": parsed.get("clips") or [],
            "beats": parsed.get("beats") or [],
            "sfx": parsed.get("sfx") or [],
        }
        r_entries = [f"{k}: {v}" for k, v in (parsed.get("sceneRenderersMap") or {}).items()]
        raw_mod = (
            "const STORY_MODULE = (function () {\n  'use strict';\n"
            "  function drawArm(ctx,sx,sy,ex,ey,hx,hy,sc,sk,o){o=o||{};ctx.save();ctx.lineCap='round';ctx.lineJoin='round';ctx.strokeStyle=o.outline||'#14100c';ctx.lineWidth=(o.width||9)+3.6;ctx.beginPath();ctx.moveTo(sx,sy);ctx.lineTo(ex,ey);ctx.lineTo(hx,hy);ctx.stroke();ctx.strokeStyle=sc;ctx.lineWidth=o.width||9;ctx.beginPath();ctx.moveTo(sx,sy);ctx.lineTo(ex,ey);ctx.lineTo(hx,hy);ctx.stroke();ctx.fillStyle=sk;ctx.beginPath();ctx.arc(hx,hy,5,0,Math.PI*2);ctx.fill();ctx.restore();}\n"
            f"  const CHARACTERS = {json.dumps(parsed.get('characters') or {}, ensure_ascii=False)};\n"
            f"  const STORY = {json.dumps(story_obj, ensure_ascii=False)};\n"
            f"  const SCENE_HELPERS = Object.assign({{ drawArm }}, ({parsed.get('sceneHelpersSource') or '{}'}));\n"
            "  const SCENE_RENDERERS = {\n" + ",\n".join(r_entries) + "\n  };\n"
            "  function renderScene(ctx,st,lt,d,z,s){const fn=SCENE_RENDERERS[st];if(!fn)throw new Error('Missing '+st);fn(ctx,lt,d,z,s||{});}\n"
            "  return { CHARACTERS, STORY, SCENE_HELPERS, SCENE_RENDERERS, renderScene };\n})();\n"
        )
    raw_mod = inject_handle_and_clean_story_in_module(raw_mod, handle)
    ver = await asyncio.to_thread(inspect_and_verify_story_module, raw_mod, handle, True, "2d_classic")
    if not ver.get("ok") or not ver.get("extracted"):
        raise HTTPException(status_code=400, detail=f"Imported script validation failed: {' | '.join(ver.get('errors') or ['Invalid script'])}")

    run_id = f"imp_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}"
    story_meta = build_sanitized_story_meta(
        ver["extracted"], run_id=run_id, lang=lang, handle=handle, aspect_ratio=aspect_ratio, mode="new",
    )
    compiled_js = compile_runner_js(story_meta, hide_script_in_runner=True)
    rdir = PROJECTS_DIR / run_id
    rdir.mkdir(parents=True, exist_ok=True)
    (rdir / "runner.js").write_text(compiled_js, encoding="utf-8")
    _save_hidden_job_state(
        rdir,
        plan_text="Imported .user.js module",
        script_source=raw_mod,
        story_meta=story_meta,
        history=[{"plan": "Imported .user.js module", "scriptSource": raw_mod, "storyMeta": story_meta, "createdAt": datetime.now().isoformat(timespec="seconds")}],
        history_index=0,
    )
    meta = {
        "run_id": run_id, "title": story_meta["title"], "mode": "new", "handle": handle, "lang": lang,
        "aspect_ratio": aspect_ratio, "duration": story_meta["duration"],
        "clips_count": len(story_meta["clips"]), "beats_count": len(story_meta["beats"]),
        "provider": "imported", "model": "tampermonkey-userjs", "owner": user["email"],
        "created_at": datetime.now().isoformat(timespec="seconds"),
    }
    (rdir / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    return {
        "run_id": run_id, "title": meta["title"], "duration": meta["duration"],
        "clips_count": meta["clips_count"], "preview_url": f"/preview/{run_id}", "story_meta": story_meta,
    }


@app.get("/api/studio/runs/{run_id}/export-userscript")
async def api_export_standalone_userjs(run_id: str, user: dict = Depends(require_verified_access)):
    """Download standalone Tampermonkey .user.js bundle for an owned run."""
    rdir = safe_run_dir(run_id)
    meta = verify_dir_owner(rdir, "meta.json", user)
    job_state = _load_hidden_job_state(rdir)
    story_meta = dict(job_state.get("story_meta") or {})
    if not story_meta:
        raise HTTPException(status_code=404, detail="Run metadata not found.")
    script_src = str(job_state.get("script_source") or "")
    if script_src:
        story_meta["stage2ModuleJs"] = strip_js_comments(script_src)
    runner_body = compile_runner_js(story_meta, hide_script_in_runner=False)
    safe_title = strip_markdown_text(meta.get("title") or "Zuppo Story Video")[:60]
    header = (
        "// ==UserScript==\n"
        f"// @name         {safe_title} — Zuppo AI Studio\n"
        "// @namespace    https://zuppo.studio\n"
        "// @version      1.0\n"
        "// @description  Standalone 9:16 Canvas 2D Story Engine\n"
        "// @match        *://*/*\n"
        "// @grant        none\n"
        "// ==/UserScript==\n\n"
    )
    return Response(
        content=header + runner_body,
        media_type="application/javascript; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{run_id}.user.js"',
            "Cache-Control": "no-store, private",
        },
    )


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
    html, body {{ margin: 0; padding: 0; width: 100%; height: 100%; background: #0d0e10; overflow: hidden; }}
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
    jid = _ACTIVE_JOB_VAR.get("")
    if not jid:
        return subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
        )
    _check_job_not_cancelled(jid)
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    with _JOBS_LOCK:
        rec = _ACTIVE_JOBS.get(jid)
        cancel_ev = rec["cancel_event"] if rec is not None else None
        if rec is not None:
            rec["procs"].add(proc)
    deadline = time.time() + max(1.0, float(timeout))
    try:
        while proc.poll() is None:
            if cancel_ev is not None and cancel_ev.is_set():
                proc.terminate()
                try:
                    proc.wait(timeout=0.5)
                except Exception:
                    proc.kill()
                raise JobCancelledError("Generation stopped.")
            if time.time() >= deadline:
                proc.kill()
                out_t, err_t = proc.communicate()
                raise subprocess.TimeoutExpired(cmd, timeout, output=out_t, stderr=err_t)
            time.sleep(0.15)
        out_t, err_t = proc.communicate()
        return subprocess.CompletedProcess(cmd, proc.returncode, out_t, err_t)
    finally:
        with _JOBS_LOCK:
            rec = _ACTIVE_JOBS.get(jid)
            if rec is not None:
                rec["procs"].discard(proc)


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


def _resolve_ytdlp_cookies_file() -> Optional[str]:
    for env_name in ("YTDLP_COOKIES_FILE", "IG_COOKIES_FILE", "YT_COOKIES_FILE"):
        p_raw = (os.environ.get(env_name) or "").strip()
        if p_raw and Path(p_raw).is_file():
            return p_raw
    b64_val = (os.environ.get("YTDLP_COOKIES_B64") or "").strip()
    if b64_val:
        try:
            ck_path = DATA_DIR / ".ytdlp_cookies.txt"
            ck_path.write_bytes(base64.b64decode(b64_val))
            return str(ck_path)
        except Exception:
            pass
    return None


def _normalize_extract_target(raw_url: str) -> dict[str, Any]:
    url = (raw_url or "").strip()
    parsed = urllib.parse.urlparse(url)
    host = (parsed.netloc or "").lower()

    if "instagram.com" in host or "instagr.am" in host:
        m = re.search(r"/(?:reel|reels|p|tv)/([A-Za-z0-9_-]+)", parsed.path or "", re.IGNORECASE)
        if m:
            sc = m.group(1)
            kind = "p" if "/p/" in (parsed.path or "").lower() else "reel"
            primary = f"https://www.instagram.com/{kind}/{sc}/"
            alt = f"https://www.instagram.com/{'reel' if kind == 'p' else 'p'}/{sc}/"
            return {"platform": "instagram", "shortcode": sc, "clean_url": primary, "candidates": [primary, alt]}
        clean_no_q = urllib.parse.urlunparse((parsed.scheme or "https", parsed.netloc, parsed.path, "", "", ""))
        return {"platform": "instagram", "shortcode": "", "clean_url": clean_no_q, "candidates": [clean_no_q, url]}

    if "youtube.com" in host or "youtu.be" in host:
        vid = ""
        m_sh = re.search(r"/(?:shorts|embed|live|v)/([A-Za-z0-9_-]{11})", parsed.path or "", re.IGNORECASE)
        if "youtu.be" in host:
            m_be = re.match(r"^/([A-Za-z0-9_-]{11})", parsed.path or "")
            if m_be:
                vid = m_be.group(1)
        elif m_sh:
            vid = m_sh.group(1)
        else:
            qs = urllib.parse.parse_qs(parsed.query or "")
            v_list = qs.get("v") or []
            if v_list and re.match(r"^[A-Za-z0-9_-]{11}$", v_list[0]):
                vid = v_list[0]
        if vid:
            watch_u = f"https://www.youtube.com/watch?v={vid}"
            short_u = f"https://www.youtube.com/shorts/{vid}"
            cands = [short_u, watch_u] if "/shorts/" in (parsed.path or "").lower() else [watch_u]
            return {"platform": "youtube", "video_id": vid, "clean_url": cands[0], "candidates": cands}

    return {"platform": "other", "clean_url": url, "candidates": [url]}


def _decode_ig_escaped_url(raw: str) -> str:
    s = str(raw or "").strip()
    if not s:
        return ""
    s = s.replace("\\u0026", "&").replace("\\u0025", "%").replace("\\/", "/").replace("&amp;", "&")
    if "\\x" in s:
        s = s.replace("\\x26", "&").replace("\\x3D", "=").replace("\\x3d", "=")
    return s.strip()


def _extract_ig_media_from_text(txt: str) -> tuple[str, str, float]:
    video_url = ""
    title = ""
    duration = 0.0
    if not txt:
        return video_url, title, duration

    for pat in (
        r'"video_url"\s*:\s*"([^"]+)"',
        r'"contentUrl"\s*:\s*"([^"]+)"',
        r'"playback_url"\s*:\s*"([^"]+)"',
        r'<video[^>]+src="([^"]+)"',
        r'<meta[^>]+property=["\']og:video(?::secure_url)?["\'][^>]+content=["\']([^"\']+)["\']',
    ):
        m = re.search(pat, txt, re.IGNORECASE)
        if m:
            cand = _decode_ig_escaped_url(m.group(1))
            if cand.startswith("http"):
                video_url = cand
                break

    if not video_url:
        # Look for video_versions array url
        m_vv = re.search(r'"video_versions"\s*:\s*\[\s*\{[^}]*?"url"\s*:\s*"([^"]+)"', txt, re.DOTALL)
        if m_vv:
            cand = _decode_ig_escaped_url(m_vv.group(1))
            if cand.startswith("http"):
                video_url = cand

    for t_pat in (
        r'"caption"\s*:\s*"([^"]{2,160})"',
        r'<div[^>]+class="[^"]*Caption[^"]*"[^>]*>(.*?)</div>',
        r'<meta[^>]+property=["\']og:title["\'][^>]+content=["\']([^"\']+)["\']',
    ):
        mt = re.search(t_pat, txt, re.IGNORECASE | re.DOTALL)
        if mt:
            raw_t = re.sub(r"<[^>]+>", " ", mt.group(1))
            raw_t = re.sub(r"\s+", " ", raw_t).strip()
            if raw_t and raw_t.lower() not in {"instagram", "watch on instagram"}:
                title = raw_t[:80]
                break

    md = re.search(r'"video_duration"\s*:\s*([0-9]+(?:\.[0-9]+)?)', txt)
    if md:
        try:
            duration = float(md.group(1))
        except Exception:
            pass
    return video_url, title, duration


async def _try_instagram_direct_download(shortcode: str, jdir: Path) -> Optional[dict[str, Any]]:
    """Fallback for Instagram Reels/Posts when yt-dlp webpage scraping hits 429 or login walls."""
    if not shortcode:
        return None
    ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    base_headers = {
        "User-Agent": ua,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        "Referer": "https://www.instagram.com/",
    }
    video_url = ""
    title = ""
    duration = 0.0

    async with httpx.AsyncClient(timeout=20.0, follow_redirects=True, headers=base_headers) as client:
        # 1. Public Instagram embed endpoints (rarely 429 compared to main reel page)
        embed_urls = [
            f"https://www.instagram.com/reel/{shortcode}/embed/captioned/",
            f"https://www.instagram.com/reel/{shortcode}/embed/",
            f"https://www.instagram.com/p/{shortcode}/embed/captioned/",
        ]
        for eu in embed_urls:
            try:
                r = await client.get(eu)
                if r.status_code == 200 and r.text:
                    v_u, t_s, d_s = _extract_ig_media_from_text(r.text)
                    if v_u:
                        video_url, title, duration = v_u, t_s, d_s
                        break
            except Exception:
                continue

        # 2. Public Instagram GraphQL shortcode query
        if not video_url:
            gql_headers = {
                "User-Agent": ua,
                "Accept": "*/*",
                "Accept-Language": "en-US,en;q=0.9",
                "Referer": f"https://www.instagram.com/reel/{shortcode}/",
                "Origin": "https://www.instagram.com",
                "X-IG-App-ID": "936619743392459",
                "X-ASBD-ID": "129477",
                "X-Requested-With": "XMLHttpRequest",
            }
            vars_json = json.dumps({"shortcode": shortcode, "fetch_tagged_user_count": None, "hoisted_comment_id": None, "hoisted_reply_id": None})
            for doc_id in ("8845758582119845", "10015901848480474", "24368985919464652"):
                try:
                    gr = await client.post(
                        "https://www.instagram.com/api/graphql",
                        headers={**gql_headers, "Content-Type": "application/x-www-form-urlencoded"},
                        data={"variables": vars_json, "doc_id": doc_id},
                    )
                    if gr.status_code == 200 and gr.text:
                        v_u, t_s, d_s = _extract_ig_media_from_text(gr.text)
                        if v_u:
                            video_url, title, duration = v_u, t_s, d_s
                            break
                except Exception:
                    continue

        # 3. Stream-download the CDN MP4 file and validate binary magic/size
        if video_url:
            try:
                dl_r = await client.get(
                    video_url,
                    headers={"User-Agent": ua, "Referer": "https://www.instagram.com/", "Accept": "*/*"},
                    timeout=60.0,
                )
                ctype = str(dl_r.headers.get("content-type") or "").lower()
                raw = dl_r.content or b""
                is_html = raw[:256].lstrip().lower().startswith((b"<!doctype", b"<html"))
                if dl_r.status_code == 200 and len(raw) > 8192 and not is_html and ("html" not in ctype):
                    out_p = jdir / "video.mp4"
                    out_p.write_bytes(raw)
                    return {"video_file": out_p, "title": title or "Instagram Reel", "duration": duration}
            except Exception:
                pass
    return None


def _summarize_extract_error(raw_err: str, platform: str) -> str:
    low = (raw_err or "").lower()
    if "429" in low or "too many requests" in low or "rate-limit" in low or "rate limit" in low:
        return (
            f"{platform.title()} temporarily rate-limited this server request (HTTP 429) and no public embed stream was exposed. "
            "Wait a minute and retry, try another public Reel/Shorts link, or download the MP4 and attach it directly with '+'."
        )
    if "login" in low or "cookies" in low or "private" in low or "sign in" in low or "confirm you’re not a bot" in low or "confirm you're not a bot" in low:
        return (
            f"This {platform.title()} link requires login / bot verification or is private. "
            "Try a public Reel/Shorts URL, or attach the video file directly using '+'."
        )
    if "unavailable" in low or "404" in low or "does not exist" in low:
        return f"This {platform.title()} video is unavailable, deleted, or private."
    clean = re.sub(r"ERROR:\s*", "", str(raw_err or "Download failed")).strip()
    return f"URL download error: {clean[-350:]}"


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

    target_info = _normalize_extract_target(url)
    platform = target_info["platform"]
    clean_url = target_info["clean_url"]
    url_candidates = target_info.get("candidates") or [clean_url]
    cookies_file = _resolve_ytdlp_cookies_file()

    job_id = f"ext_{datetime.now().strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}"
    jdir = PROJECTS_DIR / job_id
    jdir.mkdir(parents=True, exist_ok=True)
    (jdir / "ext_meta.json").write_text(
        json.dumps({"job_id": job_id, "owner": user["email"], "created_at": datetime.now().isoformat(timespec="seconds")}, indent=2),
        encoding="utf-8",
    )

    # 1. Download video + audio with multi-tier fallback (handles Instagram 429 & YouTube client blocks)
    ffmpeg_bin = _find_ffmpeg_cmd()
    ffprobe_bin = _find_ffprobe_cmd(ffmpeg_bin)
    out_tpl = str(jdir / "video.%(ext)s")
    ua_str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

    def _build_dl_cmd(target_u: str, extra_args: Optional[list[str]] = None, simple_fmt: bool = False) -> list[str]:
        cmd = [
            *ytdlp,
            "--no-playlist",
            "--no-check-certificates",
            "--no-warnings",
            "--retries", "2",
            "--socket-timeout", "20",
            "--user-agent", ua_str,
            "--write-info-json",
        ]
        if cookies_file:
            cmd.extend(["--cookies", cookies_file])
        if extra_args:
            cmd.extend(extra_args)
        if ffmpeg_bin and not simple_fmt:
            cmd.extend([
                "--ffmpeg-location", ffmpeg_bin,
                "-f", "bv*[vcodec^=avc]+ba[acodec^=mp4a]/bv*[ext=mp4]+ba[ext=m4a]/bv*+ba/b[ext=mp4]/b",
                "--merge-output-format", "mp4",
            ])
        elif ffmpeg_bin:
            cmd.extend(["--ffmpeg-location", ffmpeg_bin, "-f", "b[ext=mp4]/bv*+ba/b", "--merge-output-format", "mp4"])
        else:
            cmd.extend(["-f", "b[ext=mp4]/b"])
        cmd.extend(["-o", out_tpl, target_u])
        return cmd

    def _find_downloaded_video() -> Optional[Path]:
        return next(
            (f for f in jdir.iterdir() if f.name.startswith("video.") and f.suffix.lower() in {".mp4", ".mkv", ".webm", ".mov"} and f.stat().st_size > 4096),
            None,
        )

    title = "Extracted Video"
    duration = 0.0
    video_file: Optional[Path] = None
    last_err_msg = ""

    if platform == "instagram":
        # Tier 1: yt-dlp on clean canonical URL
        res = await asyncio.to_thread(
            _run_subprocess,
            _build_dl_cmd(clean_url, ["--add-header", "Referer:https://www.instagram.com/", "--sleep-requests", "1"]),
            120,
        )
        video_file = _find_downloaded_video() if res.returncode == 0 else None
        if not video_file:
            last_err_msg = (res.stderr or res.stdout or "Instagram download failed")[-700:]
            # Tier 2: Direct Instagram Embed + GraphQL CDN fallback (bypasses 429 on reel webpage)
            direct_ig = await _try_instagram_direct_download(target_info.get("shortcode", ""), jdir)
            if direct_ig and direct_ig.get("video_file"):
                video_file = direct_ig["video_file"]
                title = str(direct_ig.get("title") or title)[:80]
                duration = float(direct_ig.get("duration") or 0.0)
            else:
                # Tier 3: yt-dlp alternate path & app_id extractor arg
                for cand_u in url_candidates:
                    res2 = await asyncio.to_thread(
                        _run_subprocess,
                        _build_dl_cmd(cand_u, ["--extractor-args", "instagram:app_id=936619743392459", "--add-header", "Referer:https://www.instagram.com/"], simple_fmt=True),
                        120,
                    )
                    video_file = _find_downloaded_video() if res2.returncode == 0 else None
                    if video_file:
                        break
                    last_err_msg = (res2.stderr or res2.stdout or last_err_msg)[-700:]
    elif platform == "youtube":
        yt_attempts = [
            (url_candidates[0], ["--extractor-args", "youtube:player_client=ios,android,web"], False),
            (url_candidates[-1], ["--extractor-args", "youtube:player_client=tv_embedded,mweb,android"], False),
            (url_candidates[-1], ["--extractor-args", "youtube:player_client=tv_embedded,ios"], True),
        ]
        for cand_u, extra_a, simp in yt_attempts:
            res = await asyncio.to_thread(_run_subprocess, _build_dl_cmd(cand_u, extra_a, simple_fmt=simp), 180)
            video_file = _find_downloaded_video() if res.returncode == 0 else None
            if video_file:
                break
            last_err_msg = (res.stderr or res.stdout or last_err_msg)[-700:]
    else:
        for simp in (False, True):
            res = await asyncio.to_thread(_run_subprocess, _build_dl_cmd(clean_url, simple_fmt=simp), 180)
            video_file = _find_downloaded_video() if res.returncode == 0 else None
            if video_file:
                break
            last_err_msg = (res.stderr or res.stdout or last_err_msg)[-700:]

    if not video_file:
        shutil.rmtree(jdir, ignore_errors=True)
        raise HTTPException(status_code=400, detail=_summarize_extract_error(last_err_msg, platform))

    source_expects_audio: Optional[bool] = None
    info_file = next((f for f in jdir.iterdir() if f.name.endswith(".info.json")), None)
    if info_file and info_file.exists():
        try:
            info = json.loads(info_file.read_text(encoding="utf-8"))
            title = str(info.get("title") or title)[:80]
            duration = float(info.get("duration") or duration or 0.0)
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
            [*ytdlp, "--no-playlist", "--no-check-certificates", "-f", "ba[ext=m4a]/ba[acodec!=none]/ba", "-o", sep_tpl, clean_url],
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

    # Do not fail the whole extraction if audio track is absent on a silent clip or ffmpeg isn't present;
    # proceed to extract standalone audio tracks whenever available.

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
        await asyncio.to_thread(_run_subprocess, [*ytdlp, "--no-playlist", "--no-check-certificates", "-f", "ba[ext=m4a]/ba[acodec!=none]/ba", "-o", aud_tpl, clean_url], 120)
        aud_dl = next((f for f in jdir.iterdir() if f.name.startswith("audio_only.")), None)
        if aud_dl and aud_dl.stat().st_size > 100:
            audio_mp3 = aud_dl
            probe["has_audio"] = True

    if probe["has_audio"] and not audio_mp3 and not audio_wav:
        audio_for_ai = video_file
    else:
        preferred_aud = audio_mp3 if (audio_mp3 and audio_mp3.suffix.lower() in {".mp3", ".wav", ".m4a", ".ogg", ".webm"}) else None
        audio_for_ai = preferred_aud or audio_wav or video_file
    mime_map = {
        ".mp3": "audio/mpeg",
        ".wav": "audio/wav",
        ".m4a": "audio/mp4",
        ".aac": "audio/aac",
        ".webm": "audio/webm",
        ".mp4": "video/mp4",
        ".ogg": "audio/ogg",
    }
    mime = mime_map.get(audio_for_ai.suffix.lower(), "video/mp4")

    # 3. Transcribe Audio -> Story Text + Timed Beats via connected Gemini
    lang_hint = {
        "hi": "Hindi (हिंदी देवनागरी)",
        "en": "English",
        "auto": "the exact spoken language (Hindi/Hinglish/English as spoken)",
    }.get(req.language, "the exact spoken language")

    transcript_text = ""
    beats: list[dict[str, Any]] = []
    transcribe_err = ""

    if probe["has_audio"] or audio_mp3 or audio_wav:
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
            gem_models = _get_selectable_models_for_provider("gemini") or list(MODEL_CATALOG["gemini"]["models"])
            ai_resp = None
            last_tr_exc: Optional[Exception] = None
            for cand_m in gem_models[:4]:
                try:
                    ai_resp, _ = await _call_gemini_raw(cand_m, payload, user, has_remaining_fallback_keys=True)
                    break
                except Exception as m_exc:
                    last_tr_exc = m_exc
                    continue
            if ai_resp is None:
                raise last_tr_exc or RuntimeError("No active Gemini model could transcribe audio.")
            raw_txt, _ = _extract_gemini_text(ai_resp)
            parsed = parse_json_from_llm(raw_txt)
            beats = parsed.get("beats") or []
            transcript_text = (parsed.get("full_story") or "\n".join(str(b.get("text", "")).strip() for b in beats)).strip()
            if parsed.get("title") and title in {"Extracted Video", "Instagram Reel"}:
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
