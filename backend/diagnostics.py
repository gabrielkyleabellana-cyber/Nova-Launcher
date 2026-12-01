import http.client
import json
import time
from .security import split_target


def check(base_url, api_key="", timeout=7):
    started = time.monotonic()
    conn = None
    try:
        parsed, port = split_target(base_url)
        host = parsed.hostname
        if host == "localhost":
            host = "127.0.0.1"
        cls = http.client.HTTPSConnection if parsed.scheme == "https" else http.client.HTTPConnection
        conn = cls(host, port, timeout=timeout)
        headers = {"Accept": "application/json"}
        if api_key:
            headers["Authorization"] = "Bearer " + api_key[:512]
        conn.request("GET", "/v1/models", headers=headers)
        response = conn.getresponse()
        raw = response.read(1024 * 1024)
        if response.status < 200 or response.status >= 300:
            detail = raw[:240].decode("utf-8", "replace").strip()
            return {"ok": False, "message": f"Model server returned HTTP {response.status}." + (f" {detail}" if detail else "")}
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return {"ok": False, "message": "The server responded, but /v1/models did not return valid JSON."}
        if not isinstance(data, dict) or not isinstance(data.get("data"), list):
            return {"ok": False, "message": "The server is reachable, but /v1/models is not in the expected OpenAI-compatible format."}
        models = []
        for item in data["data"]:
            if isinstance(item, dict) and isinstance(item.get("id"), str):
                models.append({"id": item["id"][:200]})
        return {"ok": True, "message": "OpenAI-compatible model endpoint detected.",
                "models": models, "latency_ms": round((time.monotonic() - started) * 1000)}
    except (ConnectionRefusedError, TimeoutError, OSError) as exc:
        return {"ok": False, "message": f"Cannot reach {base_url}: {exc.__class__.__name__}. Check that the model server is running and the address/port are correct."}
    except ValueError as exc:
        return {"ok": False, "message": str(exc)}
    except Exception as exc:
        return {"ok": False, "message": f"Connection test failed: {str(exc)[:220]}"}
    finally:
        if conn:
            try:
                conn.close()
            except Exception:
                pass
