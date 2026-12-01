LM-CHAT v7.1
===========

Install/run
-----------
Run the installer shell script. By default it installs to:
  ~/Desktop/lm-chat

The installer preserves config.json, data/, and logs/. Existing backend and
frontend source files are backed up to backups/pre-v7.1-<timestamp>/ before
being replaced. Start later with:
  ~/Desktop/lm-chat/launch.sh

Default local model endpoint
----------------------------
  http://127.0.0.1:1234

LM-CHAT expects an OpenAI-compatible API that serves GET /v1/models and
POST /v1/chat/completions. LM Studio commonly uses port 1234, but verify the
port in your model server. The login screen always appears at startup and
checks /v1/models before entering the workspace. Continue Anyway opens an
offline workspace and starts bounded automatic reconnection attempts.

Thinking features
-----------------
Quick, Guided, Deep, Expert, and Auto are prompt-guidance modes. They do not
create genuine reasoning ability in a model that does not have it. If a model
sends a recognized native reasoning event, LM-CHAT detects the event but does
not expose private reasoning text. Optional extra verification passes make
additional model requests and therefore increase latency/token use.

Robot voice
-----------
Robot voice output uses eSpeak NG if installed; otherwise the browser speech
engine is used when available. Voice is optional and the app works without it.
On Debian/MX Linux, install eSpeak NG with:
  sudo apt install espeak-ng

Voice input uses the browser's built-in SpeechRecognition implementation when
available. Browser support and microphone permissions vary.

Security and privacy
--------------------
The Python server binds to loopback only. The API proxy restricts destinations
to localhost/private/LAN addresses and only forwards /v1/ routes. Request logs
record request status and timings, not prompts, response bodies, or API keys.
API keys are saved in local config.json. Do not share that file or the backup
archive without reviewing it; the backup archive includes config.json.

No third-party Python packages are required. Python 3 standard library only.
