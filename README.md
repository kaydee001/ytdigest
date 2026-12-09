# YT Digest

Paste a YouTube video, playlist or creator link. YT Digest fetches the transcripts of new videos and summarizes them with a local AI model through [Ollama](https://ollama.com). Everything runs on your PC, and it's free.

## How it fits together

| Part | Where | What it does |
|---|---|---|
| Window | `src-tauri/` (Tauri 2, Rust) | Starts the engine, passes its port and token to the UI, and stops it on exit |
| UI | `src/` (React, TypeScript, Tailwind, Zustand) | Everything you see |
| Engine | `engine/engine.py` (Python) | Reads YouTube (yt-dlp, youtube-transcript-api), runs Ollama, stores data in SQLite |

The engine listens on `127.0.0.1` on a random port. It only answers requests that carry the token it prints at startup, which only the app's own UI receives.

Your data is in `%APPDATA%\com.ytdigest.app\`:
- `ytdigest.db`: videos, links and settings
- `engine.log`: the engine's log

## Develop

Requirements: Node, Rust, and the Python venv one folder up (`..\.venv`, with `engine/requirements.txt` installed).

```powershell
npm install
npm run engine       # build the engine exe once (Tauri needs the file to exist)
npm run tauri dev    # dev mode runs engine.py from the venv, so engine edits need no rebuild
```

Tests: `..\.venv\Scripts\python engine\test_engine.py`

## Build the installer

```powershell
npm run engine       # rebuild after engine changes
npm run tauri build  # → src-tauri\target\release\bundle\nsis\YT Digest_*_x64-setup.exe
```
