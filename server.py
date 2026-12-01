import http.server, socketserver, webbrowser, os, sys, threading, urllib.parse, http.client
HOST = os.environ.get('HOST', '127.0.0.1')
PORT = int(os.environ.get('PORT', 8000))
os.chdir(os.path.dirname(os.path.abspath(__file__)))

class Srv(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True

class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()
    def proxy(self):
        u = urllib.parse.urlparse(self.headers.get('X-Target', ''))
        if u.scheme not in ('http', 'https') or not u.netloc:
            return self.send_error(400, 'Bad X-Target')
        n = int(self.headers.get('Content-Length') or 0)
        body = self.rfile.read(n) if n else None
        hdr = {k: v for k, v in self.headers.items() if k.lower() in ('content-type', 'authorization', 'accept')}
        try:
            C = http.client.HTTPSConnection if u.scheme == 'https' else http.client.HTTPConnection
            c = C(u.netloc, timeout=900)
            c.request(self.command, self.path[6:], body, hdr)
            r = c.getresponse()
            self.send_response(r.status)
            self.send_header('Content-Type', r.getheader('Content-Type') or 'application/json')
            self.end_headers()
            while True:
                d = r.read1(65536)
                if not d: break
                self.wfile.write(d); self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:
            try: self.send_error(502, str(e)[:80].replace('\n', ' '))
            except Exception: pass
    def do_GET(self):
        self.proxy() if self.path.startswith('/proxy/') else super().do_GET()
    def do_POST(self):
        self.proxy() if self.path.startswith('/proxy/') else self.send_error(405)

for p in range(PORT, PORT + 20):
    try:
        srv = Srv((HOST, p), H)
        break
    except OSError:
        continue
else:
    sys.exit('> ERROR: no free port')

url = f'http://localhost:{p}'
print('> LM-CHAT SERVER v6.0')
print(f'> OPENING: {url}  (Ctrl+C to quit)')
threading.Timer(1, lambda: webbrowser.open(url)).start()
try:
    srv.serve_forever()
except KeyboardInterrupt:
    print('\n> BYE')
