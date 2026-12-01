"""Optional eSpeak NG voice output. No speech engine is required to run LM-CHAT."""
import shutil
import subprocess
import threading


class Voice:
    def __init__(self):
        self.lock = threading.Lock()
        self.process = None

    def engine(self):
        return shutil.which("espeak-ng") or shutil.which("espeak")

    def status(self):
        binary = self.engine()
        with self.lock:
            if self.process is not None and self.process.poll() is not None:
                self.process = None
            speaking = self.process is not None
        return {"available": bool(binary), "engine": binary or None, "speaking": speaking,
                "install_hint": "Install espeak-ng from your distribution package manager to enable robot voice."}

    def stop(self):
        with self.lock:
            proc = self.process
            self.process = None
        if proc and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=1.5)
            except subprocess.TimeoutExpired:
                proc.kill()
        return {"ok": True}

    def speak(self, text, voice="en", speed=165, pitch=48, volume=85):
        binary = self.engine()
        if not binary:
            return {"ok": False, "message": "eSpeak NG is not installed. Install espeak-ng to enable robot voice."}
        text = str(text).strip()[:12000]
        if not text:
            return {"ok": False, "message": "There is no text to speak."}
        self.stop()
        args = [binary, "-v", str(voice)[:40], "-s", str(max(80, min(300, int(speed)))),
                "-p", str(max(0, min(99, int(pitch)))), "-a", str(max(0, min(200, int(volume)))), "--stdin"]
        try:
            proc = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL,
                                    stderr=subprocess.DEVNULL, text=True, close_fds=True)
            with self.lock:
                self.process = proc
            threading.Thread(target=self._feed, args=(proc, text), daemon=True).start()
            return {"ok": True, "message": "Robot voice started."}
        except OSError as exc:
            return {"ok": False, "message": f"Could not start voice engine: {exc}"}

    def _feed(self, proc, text):
        try:
            if proc.stdin:
                proc.stdin.write(text)
                proc.stdin.close()
            proc.wait()
        except (BrokenPipeError, OSError):
            pass
        finally:
            with self.lock:
                if self.process is proc:
                    self.process = None


VOICE = Voice()
