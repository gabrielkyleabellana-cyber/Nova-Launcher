import http.server
import io
import json
import logging
import os
import signal
import sys
import threading
import time
import urllib.parse
import webbrowser
import zipfile
from pathlib import Path
from socketserver import ThreadingMixIn

from .configuration import atomic_json, load_config
from .diagnostics import check
from .gateway import open_upstream
from .lifecycle import Lifecycle
from .logging_setup import configure
from .metrics import snapshot
from .storage import Store
from .voice import VOICE

BASE = Path(__file__).resolve().parent.parent
CONFIG_PATH = BASE / "config.json"
CONFIG = load_config(CONFIG_PATH)
LOG = configure(str(BASE), CONFIG)
LIFE = Lifecycle()
STORE = Store(BASE)


class Server(ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    request_queue_size = 32


class Handler(http.server.SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(BASE / "frontend"), **kwargs)

    def log_message(self, fmt, *args):
        # Never log request bodies, prompt text, or authorization headers.
        LOG.info("http %s", fmt % args)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Permissions-Policy", "microphone=(self)")
        self.send_header("Content-Security-Policy", "default-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; media-src 'self'")
        super().end_headers()

    def send_json(self, code, value):
        raw = json.dumps(value, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def read_json(self, limit=2 * 1024 * 1024):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError as exc:
            raise ValueError("Invalid request length.") from exc
        if length < 0 or length > limit:
            raise ValueError("Request body is too large.")
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8") or "{}")
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ValueError("Request body must contain valid JSON.") from exc
        if not isinstance(data, dict):
            raise ValueError("Expected a JSON object.")
        return data

    def origin_ok(self):
        origin = self.headers.get("Origin")
        if not origin:
            return True
        try:
            parsed = urllib.parse.urlsplit(origin)
            host = (parsed.hostname or "").lower()
            port = parsed.port or (443 if parsed.scheme == "https" else 80)
            host_header = self.headers.get("Host", "")
            expected_port = self.server.server_port
            return (parsed.scheme == "http" and host in ("127.0.0.1", "localhost", "::1")
                    and port == expected_port and host_header.split(":", 1)[0].strip("[]").lower() in (host, "127.0.0.1", "localhost", "::1"))
        except ValueError:
            return False

    def require_origin(self):
        if self.origin_ok():
            return True
        self.send_json(403, {"ok": False, "message": "Request origin rejected. Open LM-CHAT from its local address."})
        return False

    def safe_config(self):
        safe = {k: v for k, v in CONFIG.items() if k != "profiles"}
        safe["profiles"] = [{k: v for k, v in p.items() if k != "api_key"} for p in CONFIG.get("profiles", [])]
        return safe

    def do_GET(self):
        path = urllib.parse.urlsplit(self.path).path
        if path.startswith("/api/") and not self.origin_ok():
            self.send_json(403, {"ok": False, "message": "Request origin rejected."})
            return
        if path == "/api/config":
            self.send_json(200, self.safe_config())
            return
        if path == "/api/health":
            self.send_json(200, {"ok": not LIFE.stopping.is_set(), "version": "7.1"})
            return
        if path.startswith("/api/profiles/"):
            name = urllib.parse.unquote(path[len("/api/profiles/"):])
            profile = next((p for p in CONFIG.get("profiles", []) if p.get("name") == name), None)
            if profile:
                self.send_json(200, profile)
            else:
                self.send_json(404, {"message": "Profile not found."})
            return
        if path == "/api/conversations":
            self.send_json(200, {"items": STORE.list_conversations()})
            return
        if path.startswith("/api/conversations/"):
            ident = urllib.parse.unquote(path.rsplit("/", 1)[-1])
            item = STORE.get_conversation(ident)
            if item:
                self.send_json(200, item)
            else:
                self.send_json(404, {"message": "Conversation not found."})
            return
        if path == "/api/prompts":
            self.send_json(200, {"items": STORE.list_prompts()})
            return
        if path == "/api/voice/status":
            self.send_json(200, VOICE.status())
            return
        if path == "/api/metrics":
            self.send_json(200, snapshot())
            return
        if path == "/api/diagnostics":
            profiles = [{"name": p.get("name", "Unnamed"), "base_url": p.get("base_url", "")} for p in CONFIG.get("profiles", [])]
            self.send_json(200, {"version": "7.1", "python": sys.version.split()[0], "profiles": profiles,
                                 "voice": VOICE.status(), "system": snapshot()})
            return
        if path.startswith("/api/proxy/"):
            self.proxy_request("GET", path[len("/api/proxy"):], b"")
            return
        if path == "/favicon.ico":
            self.send_error(404)
            return
        super().do_GET()

    def do_POST(self):
        if not self.require_origin():
            return
        path = urllib.parse.urlsplit(self.path).path
        if path == "/api/connect":
            try:
                data = self.read_json(32768)
                result = check(str(data.get("base_url", "")), str(data.get("api_key", "")))
                LOG.info("connection test=%s latency_ms=%s", "ok" if result.get("ok") else "failed", result.get("latency_ms", "-"))
                self.send_json(200, result)
            except Exception as exc:
                self.send_json(400, {"ok": False, "message": str(exc)[:300]})
            return
        if path == "/api/profiles":
            try:
                data = self.read_json(32768)
                name = str(data.get("name", "")).strip()[:64]
                base_url = str(data.get("base_url", "")).strip()
                from .security import normalize_base_url
                base_url = normalize_base_url(base_url)
                if not name:
                    raise ValueError("Profile name is required.")
                temperature = max(0.0, min(2.0, float(data.get("temperature", 0.7))))
                max_tokens = max(0, min(100000, int(data.get("max_tokens", 0))))
                profile = {"name": name, "base_url": base_url, "api_key": str(data.get("api_key", ""))[:512],
                           "temperature": temperature, "max_tokens": max_tokens}
                profiles = CONFIG.setdefault("profiles", [])
                old_index = next((i for i, p in enumerate(profiles) if p.get("name") == name), None)
                if old_index is None:
                    profiles.append(profile)
                else:
                    profiles[old_index] = profile
                CONFIG["active_profile"] = name
                CONFIG["default_profile"] = name
                atomic_json(CONFIG_PATH, CONFIG)
                self.send_json(200, {"ok": True})
                LOG.info("profile saved name=%s", name)
            except Exception as exc:
                self.send_json(400, {"ok": False, "message": str(exc)[:300]})
            return
        if path == "/api/conversations":
            try:
                data = self.read_json()
                saved = STORE.save_conversation(data)
                self.send_json(200, {"ok": True, "id": saved["id"]})
            except Exception as exc:
                self.send_json(400, {"ok": False, "message": str(exc)[:300]})
            return
        if path.startswith("/api/conversations/") and path.endswith("/delete"):
            ident = urllib.parse.unquote(path.split("/")[-2])
            STORE.delete_conversation(ident)
            self.send_json(200, {"ok": True})
            return
        if path == "/api/prompts":
            try:
                data = self.read_json(16384)
                items = STORE.save_prompt(data.get("name", ""), data.get("content", ""))
                self.send_json(200, {"ok": True, "items": items})
            except Exception as exc:
                self.send_json(400, {"ok": False, "message": str(exc)[:300]})
            return
        if path == "/api/voice/speak":
            try:
                data = self.read_json(32768)
                result = VOICE.speak(data.get("text", ""), data.get("voice", CONFIG.get("voice_name", "en")),
                                     data.get("speed", CONFIG.get("voice_speed", 165)),
                                     data.get("pitch", CONFIG.get("voice_pitch", 48)),
                                     data.get("volume", CONFIG.get("voice_volume", 85)))
                self.send_json(200 if result.get("ok") else 503, result)
            except Exception as exc:
                self.send_json(400, {"ok": False, "message": str(exc)[:250]})
            return
        if path == "/api/voice/stop":
            self.send_json(200, VOICE.stop())
            return
        if path == "/api/voice/settings":
            try:
                data = self.read_json(8192)
                CONFIG["voice_name"] = str(data.get("voice", "en"))[:40]
                CONFIG["voice_speed"] = max(80, min(300, int(data.get("speed", 165))))
                CONFIG["voice_pitch"] = max(0, min(99, int(data.get("pitch", 48))))
                CONFIG["voice_volume"] = max(0, min(200, int(data.get("volume", 85))))
                atomic_json(CONFIG_PATH, CONFIG)
                self.send_json(200, {"ok": True})
            except Exception as exc:
                self.send_json(400, {"ok": False, "message": str(exc)[:250]})
            return
        if path == "/api/restore":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if length <= 0 or length > 20 * 1024 * 1024:
                    raise ValueError("Backup file is empty or exceeds 20 MB.")
                archive_bytes = self.rfile.read(length)
                allowed = {"config.json", "data/conversations.json", "data/prompts.json"}
                restored = []
                with zipfile.ZipFile(io.BytesIO(archive_bytes)) as archive:
                    infos = archive.infolist()
                    names = {info.filename for info in infos}
                    if not names or not names.issubset(allowed):
                        raise ValueError("This archive is not a valid LM-CHAT backup.")
                    if any(info.file_size > 10 * 1024 * 1024 for info in infos):
                        raise ValueError("A backup component is too large.")
                    for name in names:
                        raw = archive.read(name)
                        data = json.loads(raw.decode("utf-8"))
                        if not isinstance(data, dict):
                            raise ValueError(f"Invalid backup component: {name}")
                        destination = BASE / name
                        atomic_json(destination, data)
                        restored.append(name)
                if "config.json" in restored:
                    CONFIG.clear()
                    CONFIG.update(load_config(CONFIG_PATH))
                self.send_json(200, {"ok": True, "restored": restored, "message": "Backup restored. Reload the app to apply all restored settings."})
                LOG.info("backup restored components=%s", len(restored))
            except (zipfile.BadZipFile, UnicodeDecodeError, json.JSONDecodeError, ValueError, OSError) as exc:
                self.send_json(400, {"ok": False, "message": str(exc)[:300]})
            return
        if path == "/api/backup":
            memory = io.BytesIO()
            with zipfile.ZipFile(memory, "w", zipfile.ZIP_DEFLATED) as archive:
                for rel in ("config.json", "data/conversations.json", "data/prompts.json"):
                    item = BASE / rel
                    if item.exists():
                        archive.write(item, rel)
            raw = memory.getvalue()
            self.send_response(200)
            self.send_header("Content-Type", "application/zip")
            self.send_header("Content-Disposition", 'attachment; filename="lm-chat-backup.zip"')
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return
        if path.startswith("/api/proxy/"):
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if length < 0 or length > 16 * 1024 * 1024:
                    raise ValueError("Request body is too large.")
                body = self.rfile.read(length)
                self.proxy_request("POST", path[len("/api/proxy"):], body)
            except Exception as exc:
                self.send_json(400, {"ok": False, "message": str(exc)[:300]})
            return
        self.send_error(404)

    def do_DELETE(self):
        if not self.require_origin():
            return
        path = urllib.parse.urlsplit(self.path).path
        if path.startswith("/api/conversations/"):
            ident = urllib.parse.unquote(path.rsplit("/", 1)[-1])
            STORE.delete_conversation(ident)
            self.send_json(200, {"ok": True})
        else:
            self.send_error(404)

    def proxy_request(self, method, path, body):
        target = self.headers.get("X-LM-Target", "")
        conn = None
        started = time.monotonic()
        try:
            conn, response = open_upstream(method, target, path, self.headers, body, timeout=900)
            LIFE.add(conn)
            self.send_response(response.status, response.reason)
            for key, value in response.getheaders():
                lower = key.lower()
                if lower not in ("connection", "keep-alive", "transfer-encoding", "content-length", "content-encoding", "server", "date"):
                    self.send_header(key, value)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            while True:
                chunk = response.read(65536)
                if not chunk:
                    break
                self.wfile.write(f"{len(chunk):X}\r\n".encode("ascii"))
                self.wfile.write(chunk)
                self.wfile.write(b"\r\n")
                self.wfile.flush()
            self.wfile.write(b"0\r\n\r\n")
            LOG.info("proxy method=%s status=%s duration_ms=%s path=%s", method, response.status,
                     round((time.monotonic() - started) * 1000), path)
        except (BrokenPipeError, ConnectionResetError):
            LOG.info("proxy client disconnected path=%s", path)
        except Exception as exc:
            LOG.warning("proxy failure duration_ms=%s path=%s error=%s",
                        round((time.monotonic() - started) * 1000), path, str(exc)[:180])
            try:
                self.send_json(502, {"error": {"message": str(exc)[:300]}})
            except (BrokenPipeError, ConnectionResetError):
                pass
        finally:
            if conn:
                LIFE.remove(conn)
                try:
                    conn.close()
                except Exception:
                    pass

    def do_OPTIONS(self):
        self.send_error(405)


def main():
    host = str(CONFIG.get("host", "127.0.0.1"))
    if host not in ("127.0.0.1", "localhost", "::1"):
        raise SystemExit("LM-CHAT only binds to loopback by default.")
    start = max(1024, min(65535, int(CONFIG.get("port", 8000))))
    server = None
    port = None
    for candidate in range(start, min(65536, start + 25)):
        try:
            server = Server((host, candidate), Handler)
            port = candidate
            break
        except OSError:
            continue
    if server is None:
        raise SystemExit("No free local port found in the configured range 8000–8024.")
    url = f"http://127.0.0.1:{port}"
    print(f"LM-CHAT v7.1 running at {url}\nPress Ctrl+C to stop.")
    LOG.info("server started port=%s", port)
    if CONFIG.get("auto_open_browser", True) and os.environ.get("LMCHAT_NO_BROWSER") != "1":
        threading.Timer(0.7, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever(poll_interval=0.25)
    except KeyboardInterrupt:
        print("\nShutting down LM-CHAT...")
    finally:
        LIFE.stop()
        server.shutdown()
        server.server_close()
        VOICE.stop()
        LOG.info("server stopped")


if __name__ == "__main__":
    main()
