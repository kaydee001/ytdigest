import { useEffect, useRef, useState, type FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask } from "@tauri-apps/plugin-dialog";
import { act, connect, get, post, type Settings } from "./api";
import { useStore } from "./store";
import { Icon, Switch, X } from "./ui";
import { ProgressBar, Sections } from "./Sections";
import { CreatorPage, Library, ListPage, OfferCards, UnsortedPage } from "./Library";
import { Detail } from "./Detail";
import { SettingsPanel } from "./SettingsPanel";

const GEAR = "M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z";

const MINI = getCurrentWindow().label === "mini";  // the small paste box opened from the tray icon

export default function App() {
  const [status, setStatus] = useState<"starting" | "ready" | string>("starting");
  useEffect(() => {
    let health = 0;
    connect().then(() => {
      setStatus("ready");
      const s = useStore.getState();
      s.load();
      if (MINI) return;
      s.checkHealth();
      // also reloads, so the tray's hover text follows work started from the paste box
      health = window.setInterval(() => { useStore.getState().checkHealth(); useStore.getState().load(); }, 5000);
    }, e => setStatus(String(e)));
    return () => clearInterval(health);
  }, []);

  if (status !== "ready")
    return (
      <div className="grid h-screen place-items-center text-muted">
        {status === "starting" ? <span className="flex items-center gap-3"><span className="spin" />Starting YT Digest…</span>
          : <p role="alert" className="max-w-md text-err">{status}</p>}
      </div>
    );

  if (MINI) return <Mini />;
  return (
    <>
      <Sidebar />
      <Main />
      <Detail />
      <SettingsPanel />
      <Notes />
      <Toast />
    </>
  );
}

/** J / K step through the summaries on the page, Enter opens one (skipped while typing or in a dialog). */
function useRowKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== "j" && e.key !== "k") || e.ctrlKey || e.metaKey || e.altKey) return;
      if ((e.target as HTMLElement).closest("input, textarea, select, dialog[open]")) return;
      const rows = [...document.querySelectorAll<HTMLElement>("[data-row] h3 button")];
      const i = rows.indexOf(document.activeElement as HTMLElement);
      rows[i < 0 ? 0 : Math.min(rows.length - 1, Math.max(0, i + (e.key === "j" ? 1 : -1)))]?.focus();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
}

function Main() {
  useRowKeys();
  const view = useStore(s => s.view);
  const list = useStore(s => s.state.lists.find(x => x.id === s.view));
  const src = useStore(s => s.state.sources.find(x => x.url === s.view && x.type === "creator"));
  useEffect(() => { window.scrollTo(0, 0); }, [view]);
  return (
    <main className="ml-64">
      <div className="mx-auto max-w-[960px] px-10 pb-20">
        {list ? <ListPage list={list} /> : src ? <CreatorPage src={src} /> : view === "unsorted" ? <UnsortedPage /> : <><AddForm /><Sections /></>}
      </div>
    </main>
  );
}

function Sidebar() {
  const running = useStore(s => s.state.running);
  const [clicked, setClicked] = useState(false);
  const refresh = async () => {
    setClicked(true);
    await post("/api/refresh");
    await useStore.getState().load();
    setClicked(false);
  };
  return (
    <aside className="fixed inset-y-0 left-0 flex w-64 flex-col gap-5 overflow-y-auto border-r border-line bg-rail px-4 pb-4 pt-7 [scrollbar-width:thin]">
      <div className="px-1">
        <h1 className="flex items-center gap-2.5 text-[1.25rem] font-bold leading-tight">
          <i className="size-2.5 rounded-full bg-accent" aria-hidden="true" />YT Digest
        </h1>
        <div className="mt-0.5 pl-5 text-[0.78rem] text-faint">
          {new Date().toLocaleDateString("en", { weekday: "long", day: "numeric", month: "long" })}
        </div>
      </div>
      <button className="btn justify-center" onClick={refresh} disabled={running || clicked}>
        {running && <span className="spin" />}{running ? "Working…" : "Check for updates"}
      </button>
      <Library />
      <div className="mt-auto" />
      <SysBar />
      <button className="btn justify-start" onClick={() => {
        useStore.setState({ settingsOpen: true });
        useStore.getState().loadSettings();
      }}><Icon d={GEAR} size={18} />Settings</button>
    </aside>
  );
}

function SysBar() {
  const { health, models, pendingToggle, state, showToast } = useStore();
  const on = pendingToggle ?? (health ? health.ollama !== "off" : false);
  const toggle = async () => {
    const want = !on;
    if (!want && state.running && !(await ask("Summaries in progress will pause until you turn it back on.", { title: "Turn off Ollama?", kind: "warning" })))
      return;
    useStore.setState({ pendingToggle: want });
    const err = await act("/api/ollama", { on: want });
    if (err) { useStore.setState({ pendingToggle: null }); showToast(err); return; }
    for (let i = 0; i < 30 && useStore.getState().pendingToggle !== null; i++) {
      await new Promise(r => setTimeout(r, 1000));
      await useStore.getState().checkHealth();
    }
    if (useStore.getState().pendingToggle !== null) {
      useStore.setState({ pendingToggle: null });
      showToast("Ollama is taking a while, check the tray icon");
    }
  };
  const pickModel = async (name: string) => {
    const err = await act("/api/model", { name });
    showToast(err ?? "New summaries will use " + name);
    if (err) useStore.getState().loadModels();
    useStore.getState().checkHealth();
  };

  const h = health?.ollama;
  const [text, tip] = pendingToggle !== null ? [pendingToggle ? "Starting Ollama…" : "Stopping Ollama…", ""]
    : !health ? ["Checking Ollama…", ""]
    : {
        ready: ["Ollama running", `Summaries use ${health.model}`],
        nomodel: ["Model missing", `Ollama is running but ${health.model} isn't downloaded. Run: ollama pull ${health.model}`],
        off: ["Ollama not running", "Turn it on with the switch. New videos are still saved, summaries wait until it runs."],
      }[health.ollama];
  const g = health?.gpu;
  const list = models?.models ?? [];
  const current = models?.current;
  const rec = list.find(m => m.recommended);

  return (
    <>
      <div className="grid gap-2.5 border-t border-line pt-4 text-[0.82rem]">
        <div className="flex items-center justify-between gap-2">
        <span role="status" title={tip} className={`inline-flex items-center gap-2 whitespace-nowrap ${h === "ready" ? "text-muted" : "text-text"}`}>
          <span className={`size-2 rounded-full ${h === "ready" ? "bg-ok shadow-[0_0_0_3px_rgb(76_195_138/.18)]" : h ? "bg-err shadow-[0_0_0_3px_rgb(255_107_94/.18)]" : "bg-faint"}`} />
          {text}
        </span>
        <Switch on={on} onClick={toggle} label="Ollama on or off" disabled={pendingToggle !== null} />
        </div>
        <label className="grid gap-1.5 text-muted">
          Model
          <select value={current ?? ""} onChange={e => pickModel(e.target.value)}
            disabled={!models || (list.length < 2 && list.some(m => m.name === current))}
            title={list.length < 2 ? "Only one model installed. Add more with: ollama pull <name>" : "Model used for new summaries"}
            className="w-full rounded-md border border-line bg-bg px-1.5 py-1 text-text disabled:opacity-60">
            {!models && <option value="">…</option>}
            {list.map(m => (
              <option key={m.name} value={m.name}>
                {`${m.name} · ${m.size_gb} GB${m.recommended ? " (recommended)" : m.fits ? "" : " (too big for GPU, slow)"}`}
              </option>
            ))}
            {models && !list.some(m => m.name === current) && <option value={current}>{current} (not installed)</option>}
          </select>
        </label>
        {rec && rec.name !== current && (
          <button className="btn btn-sm justify-self-start" onClick={() => pickModel(rec.name)}>
            Use {rec.name}, best for your GPU
          </button>
        )}
        {g && (
          <span className={`text-[0.78rem] tabular-nums ${g.temp >= 80 ? "text-err" : "text-faint"}`}>
            GPU {g.temp}°C · {g.util}% · {(g.mem_used / 1024).toFixed(1)}/{(g.mem_total / 1024).toFixed(1)} GB
          </span>
        )}
      </div>
      {!!health?.warnings.length && (
        <div role="status" className="-mt-2 grid gap-1.5">
          {health.warnings.map(w => (
            <p key={w} className="flex items-start gap-2 text-[0.78rem] leading-snug text-[#f1d9a6]">
              <span aria-hidden="true" className="mt-[3px] size-2 flex-none rounded-full bg-accent" />{w}
            </p>
          ))}
        </div>
      )}
    </>
  );
}

type Preview = { url: string; name: string; count: number };

function Mini() {
  const { state } = useStore();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let last = 0;  // only on height changes: resizing the window must not feed back into this
    const fit = new ResizeObserver(() => {
      const h = Math.min(box.current!.offsetHeight, 560);
      if (h !== last) invoke("fit_mini", { height: (last = h) });
    });
    fit.observe(box.current!);
    return () => fit.disconnect();
  }, []);
  useEffect(() => {
    const un = getCurrentWindow().onFocusChanged(({ payload }) => { if (payload) useStore.getState().load(); });
    const hide = () => invoke("hide_mini");
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") hide(); };
    addEventListener("keydown", esc);
    addEventListener("blur", hide);
    document.documentElement.style.scrollbarGutter = "auto";  // the main window's reserved scrollbar strip isn't wanted here
    return () => { un.then(f => f()); removeEventListener("keydown", esc); removeEventListener("blur", hide); };
  }, []);
  const offers = state.sources.reduce((n, s) => n + (s.offers?.length ?? 0), 0);
  return (
    <div ref={box} className="max-h-[560px] overflow-y-auto border border-line p-4">
      <AddForm compact />
      <ProgressBar />
      {!state.running && <p className="mt-3 text-[0.85rem] text-muted">All caught up.</p>}
      {offers > 0 && <p className="mt-1 text-[0.85rem] text-accent">{offers} new video{offers > 1 ? "s" : ""} waiting for you to choose.</p>}
      <button className="btn btn-sm mt-3" onClick={() => invoke("open_main")}>Open YT Digest</button>
      <Toast />
    </div>
  );
}

function AddForm({ compact = false }) {
  const [url, setUrl] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [pl, setPl] = useState<Preview & { latest: number } | null>(null);
  const done = (msg: string, view?: string) => {
    setUrl(""); setPl(null);
    const s = useStore.getState();
    if (view) useStore.setState({ view });
    s.showToast(msg);
    s.load();
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!url.trim()) return;
    setErr(""); setBusy(true);
    try {
      if (/youtube\.com\/playlist\?/.test(url)) {  // ask how many and where to before adding
        const r = await post("/api/preview", { url: url.trim() });
        const res = await r.json();
        if (!r.ok) return setErr(res.error);
        const cfg = await get<Settings>("/api/settings");
        return setPl({ ...res, latest: Math.min(cfg.per_source, res.count) });
      }
      const r = await post("/api/add", { url: url.trim() });
      const res = await r.json();
      if (!r.ok) return setErr(res.error);
      if (res.type === "video") done("Video added, summarizing…");
      else done("Following. New uploads will ask before they're summarized.", res.url);
    } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className={compact ? "" : "pt-8"}>
      <div className="flex items-center gap-2 rounded-xl border border-line bg-surface p-1.5 pl-4 focus-within:border-accent/70">
        <input value={url} onChange={e => { setUrl(e.target.value); setPl(null); }} placeholder="Paste a YouTube video, playlist or creator link"
          aria-label="YouTube link" autoComplete="off" spellCheck={false}
          className="min-w-0 flex-1 bg-transparent py-1.5 outline-none placeholder:text-faint" />
        <button className="btn btn-primary" disabled={busy || !!pl}>{busy && <span className="spin" />}Add</button>
      </div>
      <p hidden={compact} className="mt-2 px-1 text-[0.8rem] text-faint">
        Videos are summarized right away. Creators and playlists you add are followed: their new uploads ask before they're summarized.
      </p>
      {err && <div role="alert" className="mt-2 px-1 text-[0.85rem] text-err">{err}</div>}
      {pl && <PlaylistSetup pl={pl} onCancel={() => setPl(null)} onDone={done} />}
    </form>
  );
}

/** After pasting a playlist link: how many of its videos to summarize, and which of your playlists they go in. */
function PlaylistSetup({ pl, onCancel, onDone }: { pl: Preview & { latest: number }; onCancel: () => void; onDone: (msg: string, view?: string) => void }) {
  const lists = useStore(s => s.state.lists);
  const [all, setAll] = useState(pl.count <= pl.latest);
  const [n, setN] = useState(pl.latest);
  const [into, setInto] = useState<"new" | "existing">("new");
  const [name, setName] = useState(pl.name);
  const [listId, setListId] = useState(lists[0]?.id ?? "");
  const [err, setErr] = useState("");
  const add = async () => {
    if (!all && !(n >= 1 && n <= pl.count)) return setErr(`Pick a number from 1 to ${pl.count}.`);
    if (into === "new" && !name.trim()) return setErr("Give the playlist a name.");
    const r = await post("/api/add", { url: pl.url, count: all ? "all" : n, into: into === "new" ? { name } : { id: listId } });
    const res = await r.json();
    if (!r.ok) return setErr(res.error);
    onDone(`Summarizing ${all ? pl.count : n} video${(all ? pl.count : n) === 1 ? "" : "s"}…`, res.target);
  };
  const opt = "flex items-center gap-2.5 py-1";
  return (
    <div className="card mt-3 grid gap-4 p-4 text-[0.9rem]">
      <div><b className="text-[1.1rem] font-semibold">{pl.name}</b> <span className="text-faint">· {pl.count} videos</span></div>
      <fieldset className="grid gap-1">
        <legend className="mb-1 text-[0.8rem] font-semibold text-faint">Summarize</legend>
        <label className={opt}><input type="radio" checked={all} onChange={() => setAll(true)} className="accent-accent" />All {pl.count} videos</label>
        <label className={opt}><input type="radio" checked={!all} onChange={() => setAll(false)} className="accent-accent" />The last
          <input type="number" min={1} max={pl.count} value={n} onFocus={() => setAll(false)} onChange={e => setN(parseInt(e.target.value, 10))}
            aria-label="How many videos" className="w-16 rounded-md border border-line bg-bg px-2 py-0.5" />added to the playlist</label>
      </fieldset>
      <fieldset className="grid gap-1">
        <legend className="mb-1 text-[0.8rem] font-semibold text-faint">Save the summaries to</legend>
        <label className={opt}><input type="radio" checked={into === "new"} onChange={() => setInto("new")} className="accent-accent" />A new playlist named
          <input value={name} onFocus={() => setInto("new")} onChange={e => setName(e.target.value)} aria-label="New playlist name"
            className="min-w-0 flex-1 rounded-md border border-line bg-bg px-2 py-0.5" /></label>
        <label className={`${opt} ${lists.length ? "" : "opacity-50"}`}><input type="radio" checked={into === "existing"} disabled={!lists.length}
          onChange={() => setInto("existing")} className="accent-accent" />An existing playlist
          <select value={listId} disabled={!lists.length} onFocus={() => setInto("existing")} onChange={e => setListId(e.target.value)}
            aria-label="Existing playlist" className="rounded-md border border-line bg-bg px-1.5 py-0.5">
            {lists.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select></label>
      </fieldset>
      <p className="text-[0.8rem] text-faint">Videos added to this YouTube playlist later will ask before they're summarized.</p>
      {err && <div role="alert" className="text-[0.85rem] text-err">{err}</div>}
      <div className="flex gap-2">
        <button type="button" className="btn btn-primary" onClick={add}>Add playlist</button>
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function Notes() {
  const { notes, state, openDetail } = useStore();
  const dismiss = (id: string) => useStore.setState(s => ({ notes: s.notes.filter(n => n.id !== id) }));
  useEffect(() => {  // in front: cards go after 8s; away from the window: kept until dismissed
    if (!notes.length || !document.hasFocus()) return;
    const t = setTimeout(() => dismiss(notes[0].id), 8000);
    return () => clearTimeout(t);
  }, [notes]);
  return (
    <div aria-live="polite" className="fixed right-4 top-4 z-10 grid w-80 gap-2.5">
      <OfferCards />
      {notes.map(v => (
        <div key={v.id} role="button" tabIndex={0}
          onClick={() => { dismiss(v.id); openDetail(state.videos.find(y => y.id === v.id) ?? v); }}
          onKeyDown={e => { if (e.key === "Enter") { dismiss(v.id); openDetail(state.videos.find(y => y.id === v.id) ?? v); } }}
          className="flex animate-notein cursor-pointer items-start gap-3 rounded-xl border border-[#2c3035] bg-raised py-3 pl-3.5 pr-2 shadow-[0_12px_32px_rgb(0_0_0/.5)] transition-colors duration-150 hover:border-[#3a3f45]">
          <div className="min-w-0 flex-1">
            <small className="text-[0.72rem] font-bold text-accent">Summary ready</small>
            <b className="my-0.5 line-clamp-2 leading-snug">{v.title || v.id}</b>
            <div className="text-[0.8rem] text-muted">{v.channel}</div>
          </div>
          <button className="icon-btn" aria-label="Dismiss" onClick={e => { e.stopPropagation(); dismiss(v.id); }}><Icon d={X} /></button>
        </div>
      ))}
    </div>
  );
}

function Toast() {
  const toast = useStore(s => s.toast);
  return (
    <div role="status" className={`pointer-events-none fixed bottom-5 left-1/2 -translate-x-1/2 rounded-lg bg-text px-4 py-2 font-semibold text-[#111] transition-opacity ${toast ? "opacity-100" : "opacity-0"}`}>
      {toast}
    </div>
  );
}
