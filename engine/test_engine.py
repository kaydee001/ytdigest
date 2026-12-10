from youtube_transcript_api import TranscriptsDisabled

import tempfile
from pathlib import Path

import engine as app
from engine import merge_move, new_ids, parse_link, recommended, transcript


class NoCaptions:
    def list(self, vid):
        raise TranscriptsDisabled(vid)


class NetworkDown:
    def list(self, vid):
        raise ConnectionError("blip")


# new since following: not in the first listing, and not already offered, approved or skipped
assert new_ids(["a", "b", "c", "d", "e"], {"baseline": ["a"], "offers": [{"id": "b"}], "approved": ["c"], "skipped": ["d"]}) == ["e"]
assert transcript("x", NoCaptions()) is None  # permanent: saved as "no transcript"
try:
    transcript("x", NetworkDown())
    raise AssertionError("network errors must raise so the video is retried")
except ConnectionError:
    pass

# link detection
vid = "https://www.youtube.com/watch?v=fNk_zzaMoSs"
for u in ["https://www.youtube.com/watch?v=fNk_zzaMoSs&t=30s", "https://youtu.be/fNk_zzaMoSs?si=abc",
          "https://www.youtube.com/watch?list=PLx&v=fNk_zzaMoSs", "youtube.com/shorts/fNk_zzaMoSs"]:
    assert parse_link(u) == {"type": "video", "url": vid, "video_id": "fNk_zzaMoSs"}, u
assert parse_link("https://www.youtube.com/playlist?list=PLZHQ_ab&si=x")["url"] == "https://www.youtube.com/playlist?list=PLZHQ_ab"
for u in ["https://www.youtube.com/@3blue1brown", "https://youtube.com/@3blue1brown/shorts", "https://www.youtube.com/@3blue1brown?si=1"]:
    assert parse_link(u) == {"type": "creator", "url": "https://www.youtube.com/@3blue1brown/videos"}, u
assert parse_link("https://www.youtube.com/channel/UCYO_jab")["type"] == "creator"
assert parse_link("https://evil.com/watch?v=fNk_zzaMoSs") is None
assert parse_link("hello") is None
# model recommendation: largest that fits the GPU with ~1.2 GB headroom, else the smallest
GB = 2**30
ms = [{"name": "1b", "size": 1.3 * GB}, {"name": "3b", "size": 2.0 * GB}, {"name": "8b", "size": 4.9 * GB}]
assert recommended(ms, 4096) == "3b"      # RTX 3050 4 GB
assert recommended(ms, 12288) == "8b"     # 12 GB GPU
assert recommended(ms, 2048) == "1b"      # nothing fits: smallest
assert recommended(ms, None) == "1b"      # no NVIDIA GPU: smallest
assert recommended([], 4096) is None
# moving the models folder: everything arrives, nothing already in the target is overwritten
with tempfile.TemporaryDirectory() as tmp:
    src, dst = Path(tmp, "old"), Path(tmp, "new")
    (src / "blobs").mkdir(parents=True); (src / "manifests" / "lib").mkdir(parents=True); (dst / "blobs").mkdir(parents=True)
    (src / "blobs" / "a").write_text("A"); (src / "manifests" / "lib" / "m").write_text("M")
    (src / "blobs" / "dup").write_text("old"); (dst / "blobs" / "dup").write_text("keep")
    merge_move(src, dst)
    assert (dst / "blobs" / "a").read_text() == "A" and (dst / "manifests" / "lib" / "m").read_text() == "M"
    assert (dst / "blobs" / "dup").read_text() == "keep"

# markdown export
with tempfile.TemporaryDirectory() as tmp:
    app.settings["export_dir"] = tmp
    app.export_md({"id": "abc", "title": 'Q: "Why?" / A', "channel": "Ch", "upload_date": "20261201",
                   "ai": {"summary": "S.", "learnings": ["L1", "L2"], "suggestions": ["T1"]}})
    (md,) = Path(tmp).glob("*/*.md")
    text = md.read_text(encoding="utf-8")
    assert md.name == "2026-12-01 - Ch - Q Why  A.md" and md.parent.name == "Unsorted", md
    assert "## Summary\n\nS." in text and "1. L1\n2. L2" in text and "- T1" in text
    # in a playlist: moved to that playlist's folder, and the emptied old folder goes
    app.lists.append({"id": "L", "name": "Faves?", "video_ids": ["abc"]})
    app.export_md({"id": "abc", "title": 'Q: "Why?" / A', "channel": "Ch", "upload_date": "20261201",
                   "ai": {"summary": "S.", "learnings": [], "suggestions": []}})
    assert [p.relative_to(tmp).as_posix() for p in Path(tmp).rglob("*")] == ["Faves", "Faves/" + md.name]
    app.lists.clear()
    del app.settings["export_dir"]

# SQLite: what's saved comes back after a restart; removed videos and settings stay gone
with tempfile.TemporaryDirectory() as tmp:
    db = Path(tmp, "t.db")
    app.open_db(db)
    v1 = {"id": "v1", "sources": ["u"], "new": True, "title": "Émoji 🎉", "transcript": "hello"}
    v2 = {"id": "v2", "sources": ["u"], "title": "B", "transcript": None}
    app.sources.append({"type": "creator", "url": "u", "title": "Ch"})
    app.videos.update(v1=v1, v2=v2)
    app.save(v1, v2)
    app.settings.update(length="short", model="x")
    app.save_settings()
    del app.videos["v2"]; app.save(gone=["v2"])
    del app.settings["model"]; app.save_settings()
    app.db.close()
    app.open_db(db)  # "restart"
    assert app.videos == {"v1": v1}, app.videos
    assert app.sources == [{"type": "creator", "url": "u", "title": "Ch"}]
    assert app.settings == {"length": "short"}, app.settings
    app.db.close()

# progress estimate: median speed of this model's past runs; other models and one slow cold start don't skew it
app.videos.clear()
app.settings["model"] = "m"
assert round(app.estimate("x" * 10000)) == 10  # no history: default rate
for i, secs in enumerate([10, 10, 60]):  # 1000 chars each: 0.01 s/char typical, one cold start at 0.06
    app.videos[f"t{i}"] = {"id": f"t{i}", "transcript": "x" * 1000, "ai_secs": secs, "ai_model": "m", "done_at": i}
app.videos["o"] = {"id": "o", "transcript": "x" * 1000, "ai_secs": 500, "ai_model": "other", "done_at": 9}
assert round(app.estimate("x" * 1000)) == 12, app.estimate("x" * 1000)
app.videos.clear(); del app.settings["model"]

# readable errors
assert "bot check" in app.why(Exception("ERROR: [youtube] x: Sign in to confirm you're not a bot. Use --cookies"))
assert app.why(Exception("ERROR: boom\nmore")) == "boom"
# following, end to end through the HTTP API, with YouTube faked
import json as _json, threading as _th, time as _time, urllib.request as _ur
from http.server import ThreadingHTTPServer
listing = {"https://www.youtube.com/playlist?list=PL1": ("My PL", [{"id": f"p{i}", "title": f"P{i}"} for i in range(5)]),
           "https://www.youtube.com/@ch/videos": ("Chan", [{"id": "c1", "title": "C1"}, {"id": "c2", "title": "C2"}])}
app.list_videos = lambda url: listing[url]
app.metadata = lambda vid: {"title": vid.upper(), "channel": "x", "upload_date": None, "view_count": 0, "duration": 1, "thumbnail": None}
app.transcript = lambda vid, api: None  # no captions: fetched, nothing to summarize, so no Ollama needed
pings = []
app.notify_os = lambda t, b: pings.append((t, b))
with tempfile.TemporaryDirectory() as tmp:
    app.open_db(Path(tmp, "f.db"))
    srv = ThreadingHTTPServer(("127.0.0.1", 0), app.Handler)
    _th.Thread(target=srv.serve_forever, daemon=True).start()

    def call(path, body):
        req = _ur.Request(f"http://127.0.0.1:{srv.server_port}{path}", _json.dumps(body).encode(),
                          {"Content-Type": "application/json", "X-Token": app.TOKEN})
        try:
            with _ur.urlopen(req) as r:
                return _json.load(r)
        except _ur.HTTPError as e:
            return {"status": e.code, **_json.load(e)}

    def settle():
        _time.sleep(0.05)
        while app.REFRESHING.locked():
            _time.sleep(0.02)

    pl, ch = "https://www.youtube.com/playlist?list=PL1", "https://www.youtube.com/@ch/videos"
    assert call("/api/preview", {"url": pl}) == {"url": pl, "name": "My PL", "count": 5}
    call("/api/add", {"url": pl, "count": 2, "into": {"name": "Faves"}}); settle()
    (faves,) = app.lists
    assert faves["name"] == "Faves" and sorted(app.videos) == ["p3", "p4"] == sorted(faves["video_ids"]), (faves, list(app.videos))
    call("/api/add", {"url": "https://youtube.com/@ch"}); settle()
    assert "c1" not in app.videos and not pings  # following takes no old videos and offers nothing
    # new uploads on both: offered once, with one notification per source
    listing[pl] = ("My PL", listing[pl][1] + [{"id": "p5", "title": "P5"}])
    listing[ch] = ("Chan", [{"id": "c3", "title": "C3"}] + listing[ch][1])
    call("/api/refresh", {}); settle()
    call("/api/refresh", {}); settle()
    srcs = {s["url"]: s for s in app.sources}
    assert [o["id"] for o in srcs[ch]["offers"]] == ["c3"] and [o["id"] for o in srcs[pl]["offers"]] == ["p5"]
    assert len(pings) == 2, pings
    call("/api/offer", {"url": pl, "id": "p5", "action": "summarize"}); settle()
    call("/api/offer", {"url": ch, "id": "all", "action": "skip"}); settle()
    assert "p5" in app.videos and "p5" in faves["video_ids"] and "c3" not in app.videos and not srcs[ch]["offers"]
    # removing a video from a playlist a YouTube playlist feeds sticks across checks
    call("/api/lists", {"op": "remove", "id": faves["id"], "video": "p3"})
    call("/api/refresh", {}); settle()
    assert "p3" not in faves["video_ids"] and "p3" in app.videos
    call("/api/lists", {"op": "add", "id": faves["id"], "video": "p3"})
    # your own playlists: add to an existing one or a new one; deleting a playlist keeps the summaries
    other = call("/api/lists", {"op": "create", "name": "Later", "video": "p3"})
    call("/api/lists", {"op": "add", "id": other["id"], "video": "p4"})
    assert app.lists[1]["video_ids"] == ["p3", "p4"]
    # deleting a video removes it everywhere and it isn't fetched again
    call("/api/delete", {"id": "p4"})
    assert "p4" not in app.videos and app.lists[1]["video_ids"] == ["p3"] and "p4" in srcs[pl]["skipped"]
    # unfollowing a creator keeps its finished summaries, drops unfinished ones
    app.videos["c9"] = {"id": "c9", "sources": [ch], "ai": {"summary": "s"}}
    app.videos["c8"] = {"id": "c8", "sources": [ch], "has_transcript": True}
    call("/api/remove", {"url": ch})
    assert "c9" in app.videos and "c8" not in app.videos
    # deleting a playlist keeps its summaries and stops watching the YouTube playlist that fed it
    call("/api/lists", {"op": "delete", "id": faves["id"]})
    assert len(app.lists) == 1 and "p5" in app.videos and not any(s["url"] == pl for s in app.sources)
    # a long list is fetched in groups, with summaries done between groups
    order = []
    app.metadata = lambda vid: (order.append(vid), {"title": vid})[1]
    app.summarize_pending = lambda: order.append("sum")
    app.BATCH = 2
    app.previews["u"] = ("C", [])
    app.check_source({"url": "u", "type": "channel", "baseline": [], "approved": ["b1", "b2", "b3"]}, None)
    assert order[2] == "sum" and order[3] == "b3" and sorted(order[:2]) == ["b1", "b2"], order
    srv.shutdown(); app.db.close()
print("ok")
