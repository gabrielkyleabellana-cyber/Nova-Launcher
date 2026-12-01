import threading

class Lifecycle:
    def __init__(self):
        self.stopping = threading.Event()
        self.active = set()
        self.lock = threading.Lock()
    def add(self, conn):
        with self.lock:
            self.active.add(conn)
    def remove(self, conn):
        with self.lock:
            self.active.discard(conn)
    def stop(self):
        self.stopping.set()
        with self.lock:
            current = list(self.active)
        for conn in current:
            try:
                conn.close()
            except Exception:
                pass
