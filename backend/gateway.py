import http.client
from .security import split_target

ALLOWED_REQUEST_HEADERS = {"accept", "content-type", "authorization"}
HOP_HEADERS = {"connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
               "te", "trailers", "transfer-encoding", "upgrade", "host", "content-length",
               "origin", "referer", "cookie", "x-lm-target"}


def open_upstream(method, target, path, headers, body=None, timeout=900):
    parsed, port = split_target(target)
    if not (path == "/v1" or path.startswith("/v1/")) or ".." in path.split("/"):
        raise ValueError("Only OpenAI-compatible /v1 API routes are allowed.")
    host = parsed.hostname
    if host == "localhost":
        host = "127.0.0.1"
    cls = http.client.HTTPSConnection if parsed.scheme == "https" else http.client.HTTPConnection
    conn = cls(host, port, timeout=timeout)
    outgoing = {k: v for k, v in headers.items()
                if k.lower() in ALLOWED_REQUEST_HEADERS and k.lower() not in HOP_HEADERS}
    conn.request(method, path, body=body, headers=outgoing)
    return conn, conn.getresponse()
