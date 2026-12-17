import tempfile
from pathlib import Path
import subprocess
import sys

sys.path.insert(0, str(Path.cwd()))

import app as studio_app
import engine_builder as eb

# 1. Verify Gemini model upgrades & catalog
assert all("2.5" not in m and "2.0" not in m for m in studio_app.MODEL_CATALOG["gemini"]["models"]), studio_app.MODEL_CATALOG["gemini"]["models"]
assert studio_app.normalize_gemini_model_name("gemini-2.5-flash") == "gemini-3.5-flash"
assert studio_app.normalize_gemini_model_name("gemini-2.5-flash-lite") == "gemini-3.5-flash-lite"
assert studio_app.normalize_gemini_model_name("gemini-2.5-pro") == "gemini-3.5-pro"
assert studio_app.normalize_gemini_model_name("gemini-2.0-flash") == "gemini-3.5-flash-lite"
assert studio_app.normalize_gemini_model_name("gemini-3.5-flash") == "gemini-3.5-flash"

# 2. Verify screenshot scenario: empty story + instructions ("mujhe ek stroy dedo... 15 sec ki banao")
spec_instr_only = eb.generate_local_story_spec(
    "",
    instructions="mujhe ek stroy dedo jismai sardi zayda ho gyi jisse ki ladke chai ki shop per hai or fun ker rahe hai funny stroy 15 sec ki banao",
    lang="hinglish",
    target_duration=None,
    handle="@zuppo.ai4",
    run_id="test_instr",
    aspect_ratio="9:16",
)
assert spec_instr_only["duration"] <= 16.0, f"Expected ~15s, got {spec_instr_only['duration']}"
assert "mujhe" not in spec_instr_only["title"].lower(), spec_instr_only["title"]
for b in spec_instr_only["beats"]:
    assert "mujhe ek" not in b["hinglish"].lower(), b
    assert "stroy dedo" not in b["hinglish"].lower(), b
    assert "15 sec" not in b["hinglish"].lower(), b

# 3. Verify story + instructions + 60s cap + Tampermonkey JS compilation
spec = eb.generate_local_story_spec(
    "Ek raja jungle me gaya. Wahan ek pari mili. Pari ne sone ka sikka diya. Raja khush hokar ghar lauta.",
    instructions="King should have red kurta, beard, crown. Keep fast pace.",
    lang="hinglish",
    target_duration=120.0,
    handle="@test",
    run_id="test_run",
    aspect_ratio="9:16",
)
assert spec["duration"] <= 60.0, f"Duration exceeded 60s: {spec['duration']}"
c1 = spec["characters"]["char1"]
assert c1["top"] == "#ef4444", c1
assert c1["hasBeard"] is True, c1
assert c1["hasCrown"] is True, c1
assert len(spec["clips"]) >= 4
assert len(spec["beats"]) == len(spec["clips"])
assert spec["beats"][-1]["end"] <= spec["duration"] + 0.05

compiled_js = eb.compile_runner_js(spec)
assert "MAX_TOTAL_DURATION = 60.0" in compiled_js
assert "getSpeakerVoiceHz" in compiled_js
assert "PREVIEW_W" not in compiled_js
p_js = subprocess.run(["node", "--input-type=commonjs", "--check"], input=compiled_js, capture_output=True, text=True, encoding="utf-8")
assert p_js.returncode == 0, f"Compiled JS syntax error: {p_js.stderr}"

# 4. Verify normalize_and_validate_spec clamps oversized LLM output > 60s & aligns beats
oversized = {
    "title": "Long Story",
    "characters": {"char1": {"name": "A", "voiceHz": 160}, "char2": {"name": "B", "voiceHz": 220}},
    "clips": [
        {"uid": f"c_{i}", "sceneType": f"sc_{i}", "title": f"S{i}", "srcDuration": 18.0, "env": "temple", "char1": "char1", "char2": "char2", "prop": "rose"}
        for i in range(1, 6)
    ],
    "beats": [
        {"uid": f"b_{i}", "clipIndex": i, "start": (i - 1) * 18.0, "end": i * 18.0, "hinglish": f"Line {i}", "hindi": f"Line {i}", "english": f"Line {i}"}
        for i in range(1, 6)
    ],
    "sfx": [{"at": 80.0, "type": "sparkle"}],
}
norm = eb.normalize_and_validate_spec(oversized)
assert norm["duration"] <= 60.0, f"Normalized duration exceeded 60s: {norm['duration']}"
assert norm["beats"][-1]["end"] <= norm["duration"] + 0.05
assert norm["sfx"][0]["at"] <= norm["duration"]

# 5. Verify admin key pool merge, manual-only removal, and vault restore on isolated temp config/access
with tempfile.TemporaryDirectory() as td:
    orig_cfg_file = studio_app.CONFIG_FILE
    orig_acc_file = studio_app.ACCESS_FILE
    try:
        studio_app.CONFIG_FILE = Path(td) / ".studio_config.json"
        studio_app.ACCESS_FILE = Path(td) / ".studio_access.json"
        from fastapi.testclient import TestClient

        async def _fake_admin():
            return {"admin_id": "zuppo-admin"}
        studio_app.app.dependency_overrides[studio_app.require_admin] = _fake_admin
        client = TestClient(studio_app.app)

        # Admin key pool merge & manual-only removal
        r1 = client.post("/api/admin/key-pools", json={"gemini": "AIzaTestKey111111"})
        assert r1.status_code == 200 and r1.json()["pool_counts"]["gemini"] == 1
        r2 = client.post("/api/admin/key-pools", json={"gemini": "AIzaTestKey222222"})
        assert r2.status_code == 200 and r2.json()["pool_counts"]["gemini"] == 2
        r3 = client.post("/api/admin/key-pools/remove", json={"provider": "gemini", "index": 0})
        assert r3.status_code == 200 and r3.json()["remaining"] == 1
        assert studio_app.get_server_key_pool("gemini") == ["AIzaTestKey222222"]
        r4 = client.post("/api/admin/gemini-key", json={"api_key": ""})
        assert r4.status_code == 400
        assert studio_app.get_server_key_pool("gemini") == ["AIzaTestKey222222"]

        # Create user passes, simulate ephemeral restart (wipe files), then restore vault
        p1 = client.post("/api/admin/passes", json={"name": "Rahul Sharma", "daily_limit": 10, "validity_days": 30})
        assert p1.status_code == 200
        code1 = p1.json()["pass"]["code"]
        listing = client.get("/api/admin/passes").json()
        assert len(listing["passes"]) == 1

        # Simulate ephemeral disk wipe
        studio_app.ACCESS_FILE.unlink(missing_ok=True)
        studio_app.ACCESS_FILE.with_name(f"{studio_app.ACCESS_FILE.name}.bak").unlink(missing_ok=True)
        studio_app.CONFIG_FILE.unlink(missing_ok=True)
        studio_app.CONFIG_FILE.with_name(f"{studio_app.CONFIG_FILE.name}.bak").unlink(missing_ok=True)
        assert len(client.get("/api/admin/passes").json()["passes"]) == 0

        # Auto-vault restore restores pass & key
        rr = client.post("/api/admin/restore-vault", json={
            "passes": {code1: listing["passes"][0]},
            "email_to_code": listing["email_to_code"],
            "server_key_pools": listing["raw_pools"],
        })
        assert rr.status_code == 200
        assert rr.json()["restored_passes"] == 1
        assert rr.json()["restored_keys"] == 1
        assert len(client.get("/api/admin/passes").json()["passes"]) == 1
        assert studio_app.get_server_key_pool("gemini") == ["AIzaTestKey222222"]

        # Manual delete tracks deleted_codes and prevents accidental resurrection
        d1 = client.delete(f"/api/admin/passes/{code1}")
        assert d1.status_code == 200
        rr2 = client.post("/api/admin/restore-vault", json={"passes": {code1: listing["passes"][0]}})
        assert rr2.status_code == 200 and rr2.json()["restored_passes"] == 0
    finally:
        studio_app.app.dependency_overrides.clear()
        studio_app.CONFIG_FILE = orig_cfg_file
        studio_app.ACCESS_FILE = orig_acc_file

print("ALL_VERIFICATION_CHECKS_PASSED")
