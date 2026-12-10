"""YT Digest engine: the sidecar the Tauri app starts. Fetches transcripts of new videos from
YouTube links and summarizes them with a local Ollama model; the React UI talks to it over HTTP.

Run:  python engine.py <data folder>   prints "READY <port> <token>" once it's listening.
"""
import contextlib, ctypes, hmac, json, os, re, secrets, shutil, sqlite3, subprocess, sys, threading, time, urllib.error, urllib.request
from xml.sax.saxutils import escape
from concurrent.futures import ThreadPoolExecutor, as_completed
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import yt_dlp
from youtube_transcript_api import NoTranscriptFound, TranscriptsDisabled, YouTubeTranscriptApi

TOKEN = secrets.token_urlsafe(24)  # per launch; the UI gets it from Tauri, other local apps/websites don't
# Tauri's page origin on Windows, plus the Vite dev server
ORIGINS = {"http://tauri.localhost", "https://tauri.localhost", "http://localhost:1420"}
OLLAMA = "http://127.0.0.1:11434"  # not "localhost": on Windows that tries IPv6 first and adds ~1s to every call
DEFAULT_MODEL = "llama3.2:3b"  # fits a 4 GB GPU; pick another in the app's model dropdown
OLLAMA_EXE = Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "Ollama" / "ollama app.exe"
# flash attention + 8-bit cache halve the memory for the transcript, so more of the model stays on the GPU
OLLAMA_ENV = {"OLLAMA_FLASH_ATTENTION": "1", "OLLAMA_KV_CACHE_TYPE": "q8_0"}
NUM_CTX = 16384        # max context; Ollama's default is much smaller and would silently cut transcripts
BATCH = 5              # videos fetched before summarizing them and fetching the next group
MAX_CHARS = 48000      # ~12k tokens, leaves room in NUM_CTX for the prompt and the answer

SCHEMA = {
    "type": "object",
    "properties": {
        "summary": {"type": "string"},
        "learnings": {"type": "array", "items": {"type": "string"}},
        "suggestions": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["summary", "learnings", "suggestions"],
}

LOCK = threading.Lock()          # guards `videos`, `sources`, `lists` and the database
REFRESHING = threading.Lock()    # one refresh at a time
videos, sources, settings = {}, [], {}  # in memory; every change is written to SQLite (see save)
lists = []      # the user's own playlists: {"id", "name", "video_ids"}; a video can be in several
previews = {}   # url -> (name, entries) from /api/preview, reused by the add that follows (one YouTube request, not two)
db = None
DEFAULTS = {"export_dir": "", "per_source": 5, "notifications": True, "auto_check": True, "length": "medium", "start_with_windows": False}
LENGTHS = {  # what the prompt asks for at each summary length
    "short": "a 2-3 sentence summary, 3 key learnings, and 2 suggestions",
    "medium": "a 3-5 sentence summary, the key learnings, and suggestions",
    "detailed": "a detailed summary of 2 paragraphs, 6-8 key learnings, and 4-5 suggestions",
}
model_move = {"running": False, "msg": ""}  # status of a models-folder change


def setting(key):
    return settings.get(key, DEFAULTS.get(key))


def open_db(path):
    """Open (or create) the database and load everything into memory."""
    global db
    db = sqlite3.connect(path, check_same_thread=False)  # shared by threads; LOCK serializes use
    db.executescript("""
        create table if not exists videos (id text primary key, data text not null, transcript text);
        create table if not exists sources (url text primary key, data text not null, pos integer not null);
        create table if not exists settings (key text primary key, value text not null);
        create table if not exists lists (id text primary key, data text not null, pos integer not null);""")
    videos.clear(); sources.clear(); settings.clear(); lists.clear()
    videos.update({vid: {**json.loads(d), "transcript": t} for vid, d, t in db.execute("select id, data, transcript from videos")})
    sources.extend(json.loads(d) for (d,) in db.execute("select data from sources order by pos"))
    settings.update({k: json.loads(v) for k, v in db.execute("select key, value from settings")})
    lists.extend(json.loads(d) for (d,) in db.execute("select data from lists order by pos"))


def save(*changed, gone=()):
    """Write the sources and lists, the `changed` videos, and delete the `gone` video IDs."""
    with LOCK, db:  # one transaction
        db.execute("delete from sources")
        db.executemany("insert into sources values (?, ?, ?)",
                       [(s["url"], json.dumps(s, ensure_ascii=False), i) for i, s in enumerate(sources)])
        db.execute("delete from lists")
        db.executemany("insert into lists values (?, ?, ?)",
                       [(x["id"], json.dumps(x, ensure_ascii=False), i) for i, x in enumerate(lists)])
        db.executemany("insert or replace into videos values (?, ?, ?)",
                       [(v["id"], json.dumps({k: x for k, x in v.items() if k != "transcript"}, ensure_ascii=False),
                         v.get("transcript")) for v in changed])
        db.executemany("delete from videos where id = ?", [(vid,) for vid in gone])


def save_settings():
    with LOCK, db:
        db.executemany("insert or replace into settings values (?, ?)", [(k, json.dumps(v)) for k, v in settings.items()])
        db.execute(f"delete from settings where key not in ({','.join('?' * len(settings))})", list(settings))


log_lines = []
rerun = threading.Event()        # a link was added mid-refresh: go round once more
current = {"id": None}           # video being summarized right now
# what the progress bar shows: phase "checking" (sources) or "summarizing" (videos), step i of n
progress = {"phase": None, "step": 0, "steps": 0, "started": 0, "est": 0}


# ---------- links ----------

def parse_link(url):
    """Classify a YouTube link. Returns a source dict, or None if it isn't one we handle."""
    url = url.strip()
    if m := re.search(r"(?:youtube\.com/(?:watch\?(?:.*&)?v=|shorts/|live/)|youtu\.be/)([\w-]{11})", url):
        return {"type": "video", "url": f"https://www.youtube.com/watch?v={m[1]}", "video_id": m[1]}
    if m := re.search(r"youtube\.com/playlist\?(?:.*&)?list=([\w-]+)", url):
        return {"type": "playlist", "url": f"https://www.youtube.com/playlist?list={m[1]}"}
    if m := re.search(r"youtube\.com/(@[^/?#]+|channel/[\w-]+|c/[^/?#]+|user/[^/?#]+)", url):
        # the /videos tab: a bare channel URL lists its tabs, not its videos
        return {"type": "creator", "url": f"https://www.youtube.com/{m[1]}/videos"}
    return None


# ---------- YouTube ----------

def list_videos(url):
    """(name, [{"id", "title"}]) for a playlist or creator URL. No YouTube API key needed.
    Playlists are read in full (new videos are added at the end); a creator's /videos tab is newest first."""
    opts = {"extract_flat": True, "quiet": True, "no_warnings": True}
    if "/playlist?" not in url:
        opts["playlistend"] = 30  # shortcut: a creator posting 30+ videos between checks loses the oldest, fine for people
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=False)
    name = info.get("title") if "/playlist?" in url else (info.get("channel") or info.get("uploader"))
    return name or info.get("title"), [{"id": e["id"], "title": e.get("title") or e["id"]}
                                       for e in info.get("entries") or [] if e.get("ie_key") == "Youtube"]


def new_ids(found, src):
    """IDs in a followed creator/playlist that are new since following and not yet offered, approved or skipped."""
    known = set(src.get("baseline", [])) | set(src.get("approved", [])) | set(src.get("skipped", [])) \
        | {o["id"] for o in src.get("offers", [])}
    return [v for v in found if v not in known]


def find_list(list_id):
    return next((x for x in lists if x["id"] == list_id), None)


def file_into_target(src, ids):
    """A watched YouTube playlist files videos you approve into your playlist, once: removing one later sticks."""
    if target := find_list(src.get("target")):
        target["video_ids"] += [vid for vid in ids if vid not in target["video_ids"]]


def metadata(vid):
    with yt_dlp.YoutubeDL({"quiet": True, "no_warnings": True, "skip_download": True}) as ydl:
        i = ydl.extract_info(f"https://www.youtube.com/watch?v={vid}", download=False)
    return {k: i.get(k) for k in ("title", "channel", "upload_date", "view_count", "duration", "thumbnail")}


def transcript(vid, api):
    """English if available, else any language. None only when the video has no captions;
    other errors (network, IP block) raise so the video is retried next refresh."""
    try:
        tl = api.list(vid)
    except (TranscriptsDisabled, NoTranscriptFound):
        return None
    try:
        t = tl.find_transcript(["en", "en-US", "en-GB"])
    except NoTranscriptFound:
        t = next(iter(tl), None)
        if t is None:
            return None
    return " ".join(s.text for s in t.fetch())


# ---------- Ollama ----------

def summarize(meta, text):
    prompt = (f"Video: {meta['title']} by {meta['channel']}\n\nTranscript:\n{text[:MAX_CHARS]}\n\n"
              f"Reply in English as JSON: {LENGTHS.get(setting('length'), LENGTHS['medium'])}. "
              "Learnings are concrete takeaways; suggestions are actionable things the viewer could try.")
    # only two context sizes: a new size reloads the model (~5s); 8k covers most videos and fits a 4 GB GPU
    ctx = 8192 if len(text[:MAX_CHARS]) // 3 + 1500 <= 8192 else NUM_CTX
    body = {"model": model(), "stream": False, "format": SCHEMA, "options": {"num_ctx": ctx},
            "keep_alive": "30m",  # stay loaded between videos and checks
            "messages": [{"role": "user", "content": prompt}]}
    req = urllib.request.Request(f"{OLLAMA}/api/chat", json.dumps(body).encode(), {"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=900) as r:
        ai = json.loads(json.loads(r.read())["message"]["content"])
    ai["partial"] = len(text) > MAX_CHARS
    return ai


def installed_models():
    """Chat models installed in Ollama, or None when Ollama isn't running."""
    try:
        with urllib.request.urlopen(f"{OLLAMA}/api/tags", timeout=1) as r:
            ms = json.loads(r.read())["models"]
    except Exception:
        return None
    return [m for m in ms if "embed" not in m["name"] and "bert" not in m.get("details", {}).get("family", "")]


def model():
    """The model picked in the app, else the default."""
    return settings.get("model") or DEFAULT_MODEL


def fits_gpu(m, vram_mb):
    """Model plus room for the transcript (~1.2 GB) fits in 90% of GPU memory."""
    return bool(vram_mb) and m["size"] / 2**20 + 1200 <= vram_mb * 0.9


def recommended(models, vram_mb):
    """Largest model that fits in GPU memory; else the smallest."""
    if not models:
        return None
    by_size = sorted(models, key=lambda m: m["size"])
    fits = [m for m in by_size if fits_gpu(m, vram_mb)]
    return (fits or by_size)[-1 if fits else 0]["name"]


def ollama_status():
    """'ready', 'nomodel' (running but the chosen model isn't installed) or 'off'."""
    ms = installed_models()
    if ms is None:
        return "off"
    return "ready" if model() in [m["name"] for m in ms] else "nomodel"


def set_ollama(on):
    """Start or stop Ollama (stopping frees the GPU memory it holds)."""
    if on:
        if not OLLAMA_EXE.exists():
            raise FileNotFoundError("Ollama isn't installed")
        subprocess.Popen([str(OLLAMA_EXE)], env={**os.environ, **OLLAMA_ENV}, creationflags=0x8)  # 0x8: detached from this app
    else:
        for exe in ("ollama app.exe", "ollama.exe"):
            subprocess.run(["taskkill", "/F", "/IM", exe], capture_output=True, creationflags=NO_WINDOW)


# ---------- system health + notifications ----------

NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)  # no console flashes when run with pythonw


def gpu_stats():
    """NVIDIA GPU temp/usage/memory, or None without nvidia-smi."""
    try:
        out = subprocess.run(["nvidia-smi", "--query-gpu=temperature.gpu,utilization.gpu,memory.used,memory.total",
                              "--format=csv,noheader,nounits"], capture_output=True, text=True, timeout=3,
                             creationflags=NO_WINDOW).stdout
        temp, util, used, total = (float(x) for x in out.splitlines()[0].split(","))
        return {"temp": round(temp), "util": round(util), "mem_used": round(used), "mem_total": round(total)}
    except Exception:
        return None


def on_battery():
    if sys.platform != "win32":
        return False

    class Power(ctypes.Structure):
        _fields_ = [("ac", ctypes.c_byte), ("flag", ctypes.c_byte), ("pct", ctypes.c_byte), ("saver", ctypes.c_byte),
                    ("life", ctypes.c_ulong), ("full", ctypes.c_ulong)]
    p = Power()
    return bool(ctypes.windll.kernel32.GetSystemPowerStatus(ctypes.byref(p))) and p.ac == 0


def model_on_cpu():
    """Fraction of the loaded model that didn't fit in GPU memory (0 when not loaded)."""
    try:
        with urllib.request.urlopen(f"{OLLAMA}/api/ps", timeout=1) as r:
            m = next((m for m in json.loads(r.read())["models"] if m["name"] == model()), None)
    except Exception:
        return 0
    return 1 - m["size_vram"] / m["size"] if m and m["size"] else 0


def health():
    status, gpu, warnings = ollama_status(), gpu_stats(), []
    if gpu and gpu["temp"] >= 85:
        warnings.append(f"GPU is very hot ({gpu['temp']}°C). Let it cool, or raise the laptop for airflow.")
    elif gpu and gpu["temp"] >= 80:
        warnings.append(f"GPU is running hot ({gpu['temp']}°C).")
    if gpu and gpu["mem_used"] / gpu["mem_total"] >= 0.95:
        warnings.append(f"GPU memory almost full ({gpu['mem_used']}/{gpu['mem_total']} MB). Close games or other GPU apps.")
    if status == "ready" and (cpu := model_on_cpu()) >= 0.1:
        warnings.append(f"{round(cpu * 100)}% of the AI model didn't fit in GPU memory and runs on the CPU, so summaries are slower.")
    if on_battery():
        warnings.append("On battery: summaries are slower and drain the battery. Plug in for long runs.")
    return {"ollama": status, "model": model(), "gpu": gpu, "warnings": warnings}


def notify_os(title, body):
    """Windows notification, shown even when the app window isn't in front."""
    if sys.platform != "win32":
        return
    xml = (f'<toast><visual><binding template="ToastGeneric"><text>{escape(title)}</text><text>{escape(body)}</text>'
           f'<text placement="attribution">YT Digest</text></binding></visual></toast>')
    ps = ("$x=[Windows.Data.Xml.Dom.XmlDocument,Windows.Data.Xml.Dom.XmlDocument,ContentType=WindowsRuntime]::new();"
          "$x.LoadXml($env:YTD_TOAST);"
          "[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]::"
          "CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe')"
          ".Show([Windows.UI.Notifications.ToastNotification]::new($x))")
    try:  # text goes in via an env var, never into the command line
        subprocess.Popen(["powershell", "-NoProfile", "-Command", ps], env={**os.environ, "YTD_TOAST": xml},
                         creationflags=NO_WINDOW, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except Exception:
        pass


# ---------- settings: start with Windows, models folder, markdown export ----------

def start_with_windows(on):
    """Add or remove the app in Windows' startup list; it then starts hidden in the tray.
    shortcut: uninstalling leaves the entry behind (harmless, Windows skips a missing exe); remove it in the NSIS uninstaller if it bothers anyone."""
    import winreg
    if not getattr(sys, "frozen", False):
        raise OSError("Only the installed app can start with Windows.")
    app = Path(sys.executable).with_name("ytdigest.exe")  # the engine is installed next to the app
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Run", 0, winreg.KEY_SET_VALUE) as k:
        if on:
            winreg.SetValueEx(k, "YT Digest", 0, winreg.REG_SZ, f'"{app}" --tray')
        else:
            with contextlib.suppress(FileNotFoundError):
                winreg.DeleteValue(k, "YT Digest")

def models_dir():
    """Where Ollama keeps models: the user's OLLAMA_MODELS setting, else its default."""
    val = None
    if sys.platform == "win32":
        import winreg
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as k:
                val = winreg.QueryValueEx(k, "OLLAMA_MODELS")[0]
        except OSError:
            pass
    return val or os.environ.get("OLLAMA_MODELS") or str(Path.home() / ".ollama" / "models")


def folder_size_gb(p):
    p = Path(p)
    return round(sum(f.stat().st_size for f in p.rglob("*") if f.is_file()) / 2**30, 1) if p.exists() else 0


def merge_move(src, dst):
    """Move every file from src into dst, keeping sub-folders; files already in dst are kept.
    File by file, so an interruption never loses a model (worst case it's split across both folders)."""
    src, dst = Path(src), Path(dst)
    for f in sorted(src.rglob("*")):
        if f.is_file():
            target = dst / f.relative_to(src)
            target.parent.mkdir(parents=True, exist_ok=True)
            if not target.exists():
                shutil.move(str(f), str(target))


def change_models_dir(new, move):
    """Stop Ollama, optionally move existing models, point OLLAMA_MODELS at `new`, start Ollama."""
    old = models_dir()
    try:
        model_move["msg"] = "Stopping Ollama…"
        set_ollama(False)
        time.sleep(2)
        Path(new).mkdir(parents=True, exist_ok=True)
        if move and Path(old).exists() and Path(old).resolve() != Path(new).resolve():
            model_move["msg"] = f"Moving {folder_size_gb(old)} GB of models…"
            merge_move(old, new)
        subprocess.run(["setx", "OLLAMA_MODELS", new], capture_output=True, creationflags=NO_WINDOW)  # saved for Windows
        os.environ["OLLAMA_MODELS"] = new  # and for the Ollama this app starts
        model_move["msg"] = "Starting Ollama…"
        set_ollama(True)
        model_move["msg"] = "Done. Models are now kept in " + new
    except Exception as e:
        model_move["msg"] = f"Failed: {e}. Ollama may be off; turn it on with the switch."
    finally:
        model_move["running"] = False


def md_name(v):
    d = v.get("upload_date") or ""
    name = f"{d[:4]}-{d[4:6]}-{d[6:]} - {v.get('channel') or ''} - {v.get('title') or v['id']}" if d else v.get("title") or v["id"]
    return safe(name)[:150] + ".md"


def safe(name):
    """Drop characters Windows doesn't allow in file and folder names."""
    return re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", name).strip(" .")


def export_md(v):
    """Save one summary as a readable Markdown file in the export folder."""
    ai, d = v["ai"], v.get("upload_date") or ""
    lines = [f"# {v.get('title')}", "",
             f"**{v.get('channel')}** · {d[:4]}-{d[4:6]}-{d[6:]} · https://www.youtube.com/watch?v={v['id']}", "",
             "## Summary", "", ai["summary"], "", "## Key learnings", ""]
    lines += [f"{i}. {x}" for i, x in enumerate(ai["learnings"], 1)]
    lines += ["", "## Try this", ""] + [f"- {x}" for x in ai["suggestions"]]
    if ai.get("partial"):
        lines += ["", "_Long video: this summary covers the first part only._"]
    # one folder per playlist (the first one it's in), else "Unsorted"; an older copy elsewhere is moved
    out, name = Path(setting("export_dir")), md_name(v)
    folder = out / (next((safe(x["name"]) for x in lists if v["id"] in x["video_ids"]), "") or "Unsorted")
    for old in [out / name, *(d / name for d in out.glob("*") if d.is_dir() and d != folder)]:
        if old.exists():
            old.unlink()
            if old.parent != out:
                with contextlib.suppress(OSError):  # only succeeds once the folder is empty
                    old.parent.rmdir()
    folder.mkdir(parents=True, exist_ok=True)
    (folder / name).write_text("\n".join(lines) + "\n", encoding="utf-8")


def reexport(ids):
    """Move these summaries' .md files after a playlist change."""
    if setting("export_dir"):
        for vid in ids:
            if videos.get(vid, {}).get("ai"):
                try:
                    export_md(videos[vid])
                except OSError as e:
                    log(f"  Couldn't save the .md file: {e}")


# ---------- refresh ----------

def why(e):
    """One readable line instead of yt-dlp's wall of text."""
    s = str(e)
    if "not a bot" in s or "blocking requests from your IP" in s:
        return "YouTube is temporarily blocking requests from this PC (bot check)"
    return s.removeprefix("ERROR: ").splitlines()[0] if s else type(e).__name__


def log(msg):
    print(msg)
    log_lines.append(msg)


def check_source(src, api):
    label = src.get("title") or src["url"]
    log(f"Checking {label}")
    if src["type"] == "video":
        found = [src["video_id"]]
    else:
        try:
            name, entries = previews.pop(src["url"], None) or list_videos(src["url"])
        except Exception as e:
            log(f"  Could not read this link: {why(e)}")
            return
        if name and src.get("title") != name:
            src["title"] = name
        ids = [e["id"] for e in entries]
        if "baseline" not in src:  # first look since following: nothing already there counts as new
            src["baseline"] = ids
        elif fresh := new_ids(ids, src):
            titles = {e["id"]: e["title"] for e in entries}
            src.setdefault("offers", []).extend({"id": vid, "title": titles[vid]} for vid in fresh)
            log(f"  {len(fresh)} new video{'s' * (len(fresh) > 1)}, waiting for you to choose")
            if setting("notifications"):
                notify_os(f"New from {src['title']}", f"{titles[fresh[0]]}" + (f" and {len(fresh) - 1} more" if len(fresh) > 1 else ""))
        save()
        found = src.get("approved", [])  # only videos the user chose get fetched and summarized
    todo = []
    for vid in found:
        if vid not in videos:
            todo.append(vid)
            continue
        with LOCK:
            srcs = videos[vid].setdefault("sources", [])
            added = src["url"] not in srcs
            if added:
                srcs.append(src["url"])
        if added:
            save(videos[vid])

    def fetch(vid):
        v = {"id": vid, "sources": [src["url"]], "new": True, **metadata(vid)}  # "new" until opened
        text = transcript(vid, api)
        v["has_transcript"], v["transcript"] = text is not None, text
        return v

    # long lists go in groups: summarizing a group spaces out the YouTube calls and the first summaries arrive sooner
    for n in range(0, len(todo), BATCH):
        if n:
            saved = dict(progress)
            summarize_pending()
            progress.update(saved)
        # each video is ~4s of waiting on YouTube, so fetch a few at once
        with ThreadPoolExecutor(2) as pool:  # more at once trips YouTube's bot check
            jobs = {pool.submit(fetch, vid): vid for vid in todo[n:n + BATCH]}
            for job in as_completed(jobs):
                try:
                    v = job.result()
                except Exception as e:  # premieres, private videos, network blips: not saved, so retried later
                    log(f"  Skipped {jobs[job]}, will retry next time: {why(e)}")
                    continue
                with LOCK:
                    videos[v["id"]] = v
                if src["type"] == "video":
                    src["title"] = v["title"]
                save(v)
                log(f"  New: {v['title']}" + ("" if v["transcript"] else " (no transcript)"))
    save()


def estimate(text):
    """Seconds a summary should take: the typical speed of this model's last 10 summaries on this PC."""
    timed = sorted((v for v in videos.values() if v.get("ai_secs") and v.get("transcript") and v.get("ai_model") == model()),
                   key=lambda v: v.get("done_at", 0))[-10:]
    rates = sorted(v["ai_secs"] / max(min(len(v["transcript"]), MAX_CHARS), 1) for v in timed)
    # median, so one slow first run (model loading) doesn't skew it; default ~ a 3b model on a 4 GB GPU
    rate = rates[len(rates) // 2] if rates else 0.0008
    return 2 + rate * min(len(text), MAX_CHARS)


def summarize_pending():
    pending = [v for v in list(videos.values()) if v.get("transcript") and not v.get("ai")]
    for i, v in enumerate(pending):
        log(f"Summarizing: {v['title']}")
        current["id"] = v["id"]
        progress.update(phase="summarizing", step=i, steps=len(pending), started=time.time(), est=estimate(v["transcript"]))
        try:
            ai = summarize(v, v["transcript"])
        except urllib.error.HTTPError as e:
            log(f"  Ollama error {e.code}. Is {model()} installed? Pick another model or run: ollama pull {model()}")
            return
        except urllib.error.URLError:
            log("  Ollama isn't running. Start the Ollama app, then check again.")
            return
        except Exception as e:  # bad JSON from a small model etc.: retried next refresh
            log(f"  Summary failed, will retry next time: {e}")
            continue
        finally:
            current["id"] = None
        with LOCK:
            v["ai"], v["done_at"] = ai, time.time()
            v["ai_secs"] = round(v["done_at"] - progress["started"], 1)
            v["ai_model"] = model()
        save(v)
        if setting("notifications"):
            notify_os("Summary ready", v["title"])
        if setting("export_dir"):
            try:
                export_md(v)
            except OSError as e:
                log(f"  Couldn't save the .md file: {e}")


def refresh(only=None):
    """Check all sources (or just `only`), then summarize anything pending."""
    try:
        log_lines.clear()
        api = YouTubeTranscriptApi()
        while True:
            rerun.clear()
            # single videos already fetched have nothing left to check, so they don't count
            todo = [only] if only else [s for s in sources if s["type"] != "video" or s["video_id"] not in videos]
            for i, src in enumerate(todo):
                progress.update(phase="checking", step=i, steps=len(todo))
                check_source(src, api)
            summarize_pending()
            if not rerun.is_set():
                break
            only = None  # links were added meanwhile: check everything once more
        log("Done.")
    finally:
        progress["phase"] = None
        REFRESHING.release()


def start_refresh(only=None):
    if REFRESHING.acquire(blocking=False):
        threading.Thread(target=refresh, args=(only,), daemon=True).start()
    else:
        rerun.set()


# ---------- web server ----------

class Handler(BaseHTTPRequestHandler):
    def reply(self, code, body=None):
        data = b"" if body is None else json.dumps(body, ensure_ascii=False).encode()
        self.send_response(code)
        if self.headers.get("Origin") in ORIGINS:  # the UI is on Tauri's origin, not this server's
            self.send_header("Access-Control-Allow-Origin", self.headers["Origin"])
            self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Token")
            self.send_header("Vary", "Origin")
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def authorized(self):
        """Only the app's own UI knows the per-launch token."""
        if hmac.compare_digest(self.headers.get("X-Token", ""), TOKEN):
            return True
        self.reply(403, {"error": "forbidden"})
        return False

    def do_OPTIONS(self):  # CORS preflight for the UI's JSON POSTs
        self.reply(204)

    def do_GET(self):
        if not self.authorized():
            return
        if self.path == "/api/state":
            with LOCK:
                vs = [{k: x for k, x in v.items() if k != "transcript"} for v in videos.values()]
                return self.reply(200, {"videos": vs, "sources": sources, "lists": lists, "current": current["id"], "progress": progress,
                                        "now": time.time(), "running": REFRESHING.locked(), "log": log_lines})
        if self.path == "/api/health":
            return self.reply(200, health())
        if self.path == "/api/settings":
            return self.reply(200, {**DEFAULTS, **{k: v for k, v in settings.items() if k in DEFAULTS},
                                    "models_dir": models_dir(), "models_gb": folder_size_gb(models_dir()), "move": model_move})
        if self.path == "/api/models":
            ms, gpu = installed_models() or [], gpu_stats()
            vram = gpu and gpu["mem_total"]
            rec = recommended(ms, vram)
            return self.reply(200, {"current": model(), "models": [
                {"name": m["name"], "size_gb": round(m["size"] / 2**30, 1), "params": m.get("details", {}).get("parameter_size"),
                 "recommended": m["name"] == rec, "fits": fits_gpu(m, vram)}
                for m in sorted(ms, key=lambda m: m["size"])]})
        self.reply(404, {"error": "not found"})

    def do_POST(self):
        if not self.authorized():
            return
        if self.headers.get("Content-Type") != "application/json":
            return self.reply(415, {"error": "JSON only"})
        try:
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
            assert isinstance(body, dict)
        except Exception:
            return self.reply(400, {"error": "Bad request"})

        if self.path == "/api/preview":  # a playlist's name and size, so the UI can ask how many and where to
            src = parse_link(str(body.get("url", "")))
            if not src or src["type"] != "playlist":
                return self.reply(400, {"error": "That isn't a YouTube playlist link."})
            try:
                previews[src["url"]] = list_videos(src["url"])
            except Exception as e:
                return self.reply(502, {"error": f"Couldn't read the playlist: {why(e)}"})
            name, entries = previews[src["url"]]
            return self.reply(200, {"url": src["url"], "name": name, "count": len(entries)})

        if self.path == "/api/add":
            src = parse_link(str(body.get("url", "")))
            if not src:
                return self.reply(400, {"error": "That isn't a YouTube video, playlist or creator link."})
            if any(s["url"] == src["url"] for s in sources):
                return self.reply(409, {"error": "Already added."})
            if src["type"] != "video":
                src["followed_at"] = time.time()
            if src["type"] == "playlist":
                if src["url"] not in previews:
                    return self.reply(400, {"error": "Read the playlist first."})
                name, entries = previews[src["url"]]
                count = body.get("count")
                if not (count == "all" or (isinstance(count, int) and not isinstance(count, bool) and count >= 1)):
                    return self.reply(400, {"error": "Invalid count."})
                ids = [e["id"] for e in entries]
                src.update(title=name, baseline=ids, approved=ids if count == "all" else ids[-count:])  # the last N added
                into = body.get("into") or {}
                with LOCK:
                    if into.get("id"):
                        if not find_list(into["id"]):
                            return self.reply(400, {"error": "That playlist no longer exists."})
                        src["target"] = into["id"]
                    else:
                        new = {"id": secrets.token_hex(4), "name": str(into.get("name") or name).strip()[:100] or name, "video_ids": []}
                        lists.append(new)
                        src["target"] = new["id"]
                    file_into_target(src, src["approved"])
            with LOCK:
                sources.append(src)
            save()
            start_refresh(src)
            return self.reply(200, src)

        if self.path == "/api/offer":  # the user's answer to "new video from a creator/playlist you follow"
            src = next((s for s in sources if s["url"] == body.get("url")), None)
            if not src or body.get("action") not in ("summarize", "skip"):
                return self.reply(400, {"error": "Bad request"})
            with LOCK:
                picked = [o["id"] for o in src.get("offers", []) if body.get("id") in (o["id"], "all")]
                src["offers"] = [o for o in src.get("offers", []) if o["id"] not in picked]
                src.setdefault("approved" if body["action"] == "summarize" else "skipped", []).extend(picked)
                if body["action"] == "summarize":
                    file_into_target(src, picked)
            save()
            if body["action"] == "summarize" and picked:
                start_refresh(src)
            return self.reply(200, {"ok": True})

        if self.path == "/api/delete":  # one video, from everywhere; a followed source won't offer it again
            vid = body.get("id")
            if REFRESHING.locked():
                return self.reply(409, {"error": "Wait for the current check to finish."})
            with LOCK:
                videos.pop(vid, None)
                sources[:] = [s for s in sources if s.get("video_id") != vid]
                for s in sources:
                    if vid in s.get("approved", []):
                        s["approved"].remove(vid)
                        s.setdefault("skipped", []).append(vid)
                for x in lists:
                    if vid in x["video_ids"]:
                        x["video_ids"].remove(vid)
            save(gone=[vid])
            return self.reply(200, {"ok": True})

        if self.path == "/api/lists":
            op, name = body.get("op"), str(body.get("name") or "").strip()[:100]
            with LOCK:
                x = find_list(body.get("id"))
                if op == "create":
                    if not name:
                        return self.reply(400, {"error": "Give the playlist a name."})
                    x = {"id": secrets.token_hex(4), "name": name, "video_ids": []}
                    lists.append(x)
                elif not x:
                    return self.reply(404, {"error": "That playlist no longer exists."})
                elif op == "rename" and name:
                    x["name"] = name
                elif op == "delete":  # the summaries stay; the playlist and any YouTube playlist feeding it go
                    lists.remove(x)
                    sources[:] = [s for s in sources if s.get("target") != x["id"]]
                elif op == "add" and body.get("video") in videos:
                    if body["video"] not in x["video_ids"]:
                        x["video_ids"].append(body["video"])
                elif op == "remove":
                    x["video_ids"] = [v for v in x["video_ids"] if v != body.get("video")]
                else:
                    return self.reply(400, {"error": "Bad request"})
            if op == "create" and body.get("video") in videos:
                x["video_ids"].append(body["video"])
            save()
            reexport(x["video_ids"] if op in ("rename", "delete") else [body.get("video")])
            return self.reply(200, x)

        if self.path == "/api/remove":
            if REFRESHING.locked():
                return self.reply(409, {"error": "Wait for the current check to finish."})
            url = body.get("url")
            changed, gone = [], []
            with LOCK:
                followed = any(s["url"] == url and s["type"] != "video" for s in sources)
                sources[:] = [s for s in sources if s["url"] != url]
                for vid, v in list(videos.items()):
                    if url in v.get("sources", []):
                        v["sources"].remove(url)
                        if v["sources"] or (followed and v.get("ai")):  # unfollowing keeps finished summaries
                            changed.append(v)
                        else:
                            del videos[vid]
                            gone.append(vid)
            save(*changed, gone=gone)
            return self.reply(200, {"ok": True})

        if self.path == "/api/seen":
            with LOCK:
                seen = [videos[vid] for vid in (list(videos) if body.get("all") else [body.get("id")])
                        if vid in videos and videos[vid].pop("new", None)]
            save(*seen)
            return self.reply(200, {"ok": True})

        if self.path == "/api/model":
            name = body.get("name")
            if name not in [m["name"] for m in installed_models() or []]:
                return self.reply(400, {"error": "That model isn't installed."})
            settings["model"] = name
            save_settings()
            return self.reply(200, {"ok": True})

        if self.path == "/api/settings":
            checks = {"per_source": lambda x: isinstance(x, int) and not isinstance(x, bool) and 1 <= x <= 50,
                      "notifications": lambda x: isinstance(x, bool), "auto_check": lambda x: isinstance(x, bool),
                      "length": lambda x: x in LENGTHS, "start_with_windows": lambda x: isinstance(x, bool),
                      "export_dir": lambda x: isinstance(x, str) and (x == "" or Path(x).is_absolute())}
            for k, val in body.items():
                if k not in checks or not checks[k](val):
                    return self.reply(400, {"error": f"Invalid value for {k}."})
            if "start_with_windows" in body:
                try:
                    start_with_windows(body["start_with_windows"])
                except OSError as e:
                    return self.reply(400, {"error": str(e)})
            settings.update(body)
            save_settings()
            return self.reply(200, {"ok": True})

        if self.path == "/api/export-all":
            if not setting("export_dir"):
                return self.reply(400, {"error": "Choose an export folder first."})
            done = [v for v in list(videos.values()) if v.get("ai")]
            try:
                for v in done:
                    export_md(v)
            except OSError as e:
                return self.reply(500, {"error": f"Couldn't write to that folder: {e}"})
            return self.reply(200, {"count": len(done)})

        if self.path == "/api/models-dir":
            new = str(body.get("path") or "")
            if not Path(new).is_absolute():
                return self.reply(400, {"error": "Pick a full folder path."})
            if model_move["running"] or REFRESHING.locked():
                return self.reply(409, {"error": "Wait for the current check or move to finish."})
            if any(Path(models_dir(), "blobs").glob("*-partial*")):
                return self.reply(409, {"error": "A model download is in progress. Change the folder after it finishes."})
            model_move.update(running=True, msg="Starting…")
            threading.Thread(target=change_models_dir, args=(new, bool(body.get("move"))), daemon=True).start()
            return self.reply(200, {"ok": True})

        if self.path == "/api/ollama":
            try:
                set_ollama(bool(body.get("on")))
            except Exception as e:
                return self.reply(500, {"error": str(e)})
            return self.reply(200, {"ok": True})

        if self.path == "/api/refresh":
            if REFRESHING.locked():
                return self.reply(409, {"error": "Already checking."})
            start_refresh()
            return self.reply(200, {"ok": True})
        self.reply(404, {"error": "not found"})

    def log_message(self, *args):  # keep the console for refresh progress
        pass


def exit_with_parent():
    """Tauri holds our stdin open; when the app exits (or crashes) it closes, and so do we."""
    sys.stdin.read()
    os._exit(0)


if __name__ == "__main__":
    # the pipe to Tauri defaults to the ANSI code page, which can't print emoji in video titles
    sys.stdout.reconfigure(encoding="utf-8", errors="replace", line_buffering=True)
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    data_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    open_db(data_dir / "ytdigest.db")
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)  # localhost only, any free port
    threading.Thread(target=exit_with_parent, daemon=True).start()
    print(f"READY {server.server_port} {TOKEN}", flush=True)
    if out := setting("export_dir"):  # .md files saved before playlist folders existed get sorted into them
        with contextlib.suppress(OSError):  # the folder's earlier name
            (Path(out) / "No playlist").rename(Path(out) / "Unsorted")
        loose = [v["id"] for v in videos.values() if v.get("ai") and (Path(out) / md_name(v)).exists()]
        threading.Thread(target=reexport, args=(loose,), daemon=True).start()
    if setting("auto_check"):
        start_refresh()
    server.serve_forever()
