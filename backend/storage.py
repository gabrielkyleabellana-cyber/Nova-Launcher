import json
import os
import time
import uuid
import threading
from pathlib import Path
from .configuration import atomic_json


class Store:
    def __init__(self, base):
        self.base = Path(base)
        self.data = self.base / "data"
        self.data.mkdir(parents=True, exist_ok=True)
        self.conversations = self.data / "conversations.json"
        self.prompts = self.data / "prompts.json"
        self.lock = threading.RLock()
        self._ensure(self.conversations, {"items": []})
        self._ensure(self.prompts, {"items": [
            {"name": "Explain simply", "content": "Explain the topic clearly for a beginner. Define unfamiliar terms."},
            {"name": "Review code", "content": "Review this code for correctness, edge cases, readability, and security. Explain issues and propose fixes."},
            {"name": "Troubleshoot Linux", "content": "Diagnose the Linux issue systematically. Separate confirmed facts from hypotheses and give safe, reversible steps."}
        ]})

    @staticmethod
    def _ensure(path, default):
        if not path.exists():
            atomic_json(path, default)

    def list_conversations(self):
        with self.lock:
            data = self._read(self.conversations, {"items": []})
            return sorted(data.get("items", []), key=lambda x: x.get("updated", 0), reverse=True)[:100]

    def get_conversation(self, ident):
        return next((x for x in self.list_conversations() if x.get("id") == ident), None)

    def save_conversation(self, item):
        with self.lock:
            items = self.list_conversations()
            ident = str(item.get("id") or uuid.uuid4().hex)
            now = time.time()
            clean = {"id": ident, "title": str(item.get("title") or "New conversation")[:120],
                     "messages": item.get("messages", [])[-300:], "updated": now}
            clean["messages"] = [{"role": str(m.get("role", "user"))[:20],
                                  "content": str(m.get("content", ""))[:100000]} for m in clean["messages"] if isinstance(m, dict)]
            items = [x for x in items if x.get("id") != ident]
            items.append(clean)
            atomic_json(self.conversations, {"items": items[-100:]})
            return clean

    def delete_conversation(self, ident):
        with self.lock:
            items = [x for x in self.list_conversations() if x.get("id") != ident]
            atomic_json(self.conversations, {"items": items})

    def list_prompts(self):
        with self.lock:
            return self._read(self.prompts, {"items": []}).get("items", [])

    def save_prompt(self, name, content):
        name = str(name).strip()[:80]
        content = str(content).strip()[:8000]
        if not name or not content:
            raise ValueError("A prompt name and instruction are required.")
        with self.lock:
            items = [x for x in self.list_prompts() if x.get("name") != name]
            items.append({"name": name, "content": content})
            atomic_json(self.prompts, {"items": items[-100:]})
            return items

    @staticmethod
    def _read(path, default):
        try:
            with path.open(encoding="utf-8") as f:
                data = json.load(f)
            return data if isinstance(data, dict) else default
        except (OSError, json.JSONDecodeError):
            return default
