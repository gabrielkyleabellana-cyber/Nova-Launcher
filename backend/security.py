"""Strict URL validation for user-configured local/private AI endpoints."""
import ipaddress
import socket
import urllib.parse


def normalize_base_url(raw: str) -> str:
    if not isinstance(raw, str) or not raw.strip() or len(raw) > 2048:
        raise ValueError("Enter a server address.")
    value = raw.strip()
    if "://" not in value:
        value = "http://" + value
    parsed = urllib.parse.urlsplit(value)
    if parsed.scheme.lower() not in ("http", "https") or not parsed.hostname:
        raise ValueError("Use an address such as http://127.0.0.1:1234.")
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError("Do not put credentials, query strings, or fragments in the server address.")
    if parsed.path not in ("", "/", "/v1"):
        raise ValueError("Enter the server base address, not an API endpoint path.")
    try:
        port = parsed.port or (443 if parsed.scheme.lower() == "https" else 80)
    except ValueError as exc:
        raise ValueError("The server port is invalid.") from exc
    if not 1 <= port <= 65535:
        raise ValueError("The server port must be between 1 and 65535.")

    host = parsed.hostname.rstrip(".")
    if host.lower() == "localhost":
        host = "127.0.0.1"  # Avoid IPv6/IPv4 mismatch on common local model servers.
    try:
        ip = ipaddress.ip_address(host)
        addresses = {ip}
    except ValueError:
        try:
            results = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
            addresses = {ipaddress.ip_address(row[4][0].split("%", 1)[0]) for row in results}
        except (OSError, ValueError) as exc:
            raise ValueError("The server hostname could not be resolved. Check the address and network.") from exc
    if not addresses:
        raise ValueError("The server hostname did not resolve to an address.")
    # Explicit local ranges only. Link-local, multicast, unspecified, reserved,
    # and public targets are rejected to avoid metadata-service/SSRF surprises.
    def allowed_address(ip):
        if ip.is_loopback:
            return True
        if ip.version == 4:
            return (ip in ipaddress.ip_network("10.0.0.0/8") or
                    ip in ipaddress.ip_network("172.16.0.0/12") or
                    ip in ipaddress.ip_network("192.168.0.0/16"))
        return ip in ipaddress.ip_network("fc00::/7")
    if any(not allowed_address(ip) for ip in addresses):
        raise ValueError("For security, LM-CHAT only connects to localhost or private RFC1918/ULA LAN addresses.")

    netloc_host = f"[{host}]" if ":" in host and not host.startswith("[") else host
    netloc = f"{netloc_host}:{port}"
    return urllib.parse.urlunsplit((parsed.scheme.lower(), netloc, "", "", ""))


def split_target(raw: str):
    base = normalize_base_url(raw)
    parsed = urllib.parse.urlsplit(base)
    return parsed, parsed.port or (443 if parsed.scheme == "https" else 80)
