import json
import os
import tempfile
from pathlib import Path

DEFAULT_CONFIG = {
    "host": "127.0.0.1",
    "port": 8000,
    "default_profile": "Local server",
    "active_profile": "Local server",
    "profiles": [{
        "name": "Local server", "base_url": "http://127.0.0.1:1234",
        "api_key": "", "temperature": 0.7, "max_tokens": 0
    }],
    "auto_open_browser": True,
    "log_max_bytes": 1048576,
    "log_backup_count": 3,
    "reconnect_initial_seconds": 5,
    "reconnect_max_seconds": 60,
    "voice_engine": "espeak-ng",
    "voice_name": "en",
    "voice_speed": 165,
    "voice_pitch": 48,
    "voice_volume": 85,
    "thinking_mode": "auto"
}


def atomic_json(path: Path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix="." + path.name + ".", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(value, handle, indent=2, ensure_ascii=False)
            handle.write("\n")
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def load_config(path: Path):
    if not path.exists():
        cfg = json.loads(json.dumps(DEFAULT_CONFIG))
        atomic_json(path, cfg)
        return cfg
    try:
        with path.open(encoding="utf-8") as handle:
            cfg = json.load(handle)
        if not isinstance(cfg, dict):
            raise ValueError("Configuration root must be a JSON object.")
    except (OSError, json.JSONDecodeError, ValueError) as exc:
        backup = path.with_suffix(path.suffix + ".invalid-backup")
        try:
            os.replace(path, backup)
        except OSError:
            pass
        cfg = json.loads(json.dumps(DEFAULT_CONFIG))
        atomic_json(path, cfg)
        return cfg
    for key, value in DEFAULT_CONFIG.items():
        if key not in cfg:
            cfg[key] = json.loads(json.dumps(value))
    if not isinstance(cfg.get("profiles"), list):
        cfg["profiles"] = []
    cfg["profiles"] = [p for p in cfg["profiles"] if isinstance(p, dict) and p.get("name") and p.get("base_url")]
    if not cfg["profiles"]:
        cfg["profiles"] = json.loads(json.dumps(DEFAULT_CONFIG["profiles"]))
    # Migrate old localhost profile values to IPv4 loopback.
    for profile in cfg["profiles"]:
        if isinstance(profile.get("base_url"), str):
            profile["base_url"] = profile["base_url"].replace("localhost", "127.0.0.1")
    atomic_json(path, cfg)
    return cfg
