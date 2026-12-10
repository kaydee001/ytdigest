import { useEffect, useRef, type ReactNode } from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import { act, type List, type Source, type Video } from "./api";
import { useStore } from "./store";
import { Bullet, CHEVRON, Icon, UNSORTED, X, ago, compact, dur, hours, join, lineColor } from "./ui";
import { Offers, PlaylistMenu } from "./Library";

const byUpload = (a: Video, b: Video) => (b.upload_date || "").localeCompare(a.upload_date || "");

export function Sections() {
  const { state, load } = useStore();
  const byId = new Set(state.videos.map(v => v.id));
  const videoSrc = (v: Video) => state.sources.find(s => s.type === "video" && s.video_id === v.id);

  // in progress: single links still being fetched, then videos waiting for a summary (current one first)
  const fetching = state.sources.filter(s => s.type === "video" && !byId.has(s.video_id!));
  const queue = state.videos.filter(v => v.has_transcript && !v.ai)
    .sort((a, b) => +(b.id === state.current) - +(a.id === state.current));
  // completed: newest summary first
  const done = state.videos.filter(v => v.ai || !v.has_transcript)
    .sort((a, b) => (b.done_at || 0) - (a.done_at || 0) || byUpload(a, b));

  return (
    <>
      <Board />
      <Offers srcs={state.sources} />
      <Section title="In progress" count={fetching.length + queue.length}>
        <ProgressBar />
        <Activity />
        {fetching.length + queue.length ? <div>
          {fetching.map(s => <PendingRow key={s.url} src={s} />)}
          {queue.map(v => <Row key={v.id} v={v} src={videoSrc(v)} />)}
        </div> : <div className="none">Nothing running. Paste a link above, or check for new uploads from the rail.</div>}
      </Section>

      <Section title="Summaries" count={done.length} collapsible="completed"
        action={state.videos.some(v => v.new) && <button className="btn btn-sm ml-auto" onClick={async e => { e.preventDefault(); await act("/api/seen", { all: true }); load(); }}>Mark all as read</button>}>
        {done.length ? <div>{done.map(v => <Entry key={v.id} v={v} />)}</div>
          : <div className="none">No summaries yet. Paste a YouTube link above: a video is summarized right away, a playlist or channel asks first.</div>}
      </Section>

    </>
  );
}

/** `collapsible` names the section; its open/closed state is remembered across launches. */
export function Section({ title, count, action, collapsible, children }:
  { title: string; count: number; action?: ReactNode; collapsible?: string; children: ReactNode }) {
  const head = <>
    {collapsible && <Icon d={CHEVRON} className="flex-none self-center text-faint transition-transform group-open/sec:rotate-90" />}
    <h2 className="text-[1.05rem] font-semibold">{title}</h2>
    <span className="text-[0.85rem] text-faint">{count || ""}</span>
    {action}
  </>;
  const row = "flex items-baseline gap-2.5 border-b border-line pb-2.5";
  if (!collapsible) return <section className="mt-10"><div className={row}>{head}</div>{children}</section>;
  const key = "closed:" + collapsible;
  return (
    <details open={localStorage.getItem(key) !== "1"} className="group/sec mt-10"
      onToggle={e => localStorage.setItem(key, e.currentTarget.open ? "0" : "1")}>
      <summary className={`${row} cursor-pointer list-none hover:text-accent [&::-webkit-details-marker]:hidden`}>{head}</summary>
      {children}
    </details>
  );
}

export function ProgressBar() {
  const { state } = useStore();
  const p = state.progress;
  if (!state.running || !p.phase) return null;
  let frac: number, label: string, left = "";
  if (p.phase === "checking") {
    frac = p.steps ? p.step / p.steps : 0;
    label = `Checking links · ${p.step + 1} of ${p.steps}`;
  } else {
    const elapsed = Math.max(0, state.now - p.started), part = Math.min(0.95, elapsed / (p.est || 1));
    frac = (p.step + part) / p.steps;
    const v = state.videos.find(x => x.id === state.current);
    label = `Summarizing ${p.step + 1} of ${p.steps}` + (v ? ` · ${v.title}` : "");
    const secs = Math.round(p.est - elapsed);
    left = secs > 0 ? `about ${secs < 60 ? secs + "s" : Math.ceil(secs / 60) + " min"} left` : "almost done…";
  }
  const pct = Math.round(frac * 100);
  return (
    <div className="mt-3 mb-2">
      <div className="mb-2 flex justify-between gap-4 text-[0.85rem]">
        <span className="truncate">{label}</span><span className="whitespace-nowrap tabular-nums text-muted">{left}</span>
      </div>
      <div role="progressbar" aria-label="Overall progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}
        className="h-1.5 overflow-hidden rounded-full bg-raised">
        <div className="h-full rounded-full bg-accent transition-[width] duration-900 ease-linear" style={{ width: pct + "%" }} />
      </div>
    </div>
  );
}

function Activity() {
  const { log, running } = useStore(s => s.state);
  const pre = useRef<HTMLPreElement>(null);
  useEffect(() => { if (pre.current) pre.current.scrollTop = pre.current.scrollHeight; }, [log]);
  // while working, or when the last run ended with a problem worth reading
  if (!log.length || (!running && log[log.length - 1] === "Done." && !log.some(l => /Skipped|failed|isn't|error|Could not/i.test(l)))) return null;
  return (
    <details className="mb-1">
      <summary className="flex cursor-pointer list-none items-center gap-2.5 py-2 text-[0.85rem] text-muted [&::-webkit-details-marker]:hidden">
        <span role="status" className="flex-1 truncate">{log[log.length - 1]}</span>
        <span className="text-[0.8rem] text-faint underline-offset-2 hover:underline">Details</span>
      </summary>
      <pre ref={pre} className="m-0 mb-2 max-h-[180px] overflow-auto whitespace-pre-wrap rounded-lg bg-surface px-3.5 py-2.5 font-mono text-xs leading-relaxed text-muted">
        {log.join("\n")}
      </pre>
    </details>
  );
}

function RemoveBtn({ src }: { src: Source }) {
  const { load, showToast } = useStore();
  const name = src.title || src.url;
  return (
    <button className="icon-btn relative z-10" aria-label={"Remove " + name} title="Remove" onClick={async e => {
      e.preventDefault(); e.stopPropagation();
      if (!(await ask(`Remove "${name}" and its saved summaries?`, { title: "Remove", kind: "warning" }))) return;
      const err = await act("/api/remove", { url: src.url });
      if (err) return showToast(err);
      load();
    }}><Icon d={X} /></button>
  );
}

/** The line bullets of the playlists a summary is filed in; grey "Unsorted" when in none. */
function Lines({ v }: { v: Video }) {
  const lists = useStore(s => s.state.lists);
  const mine = lists.filter(l => l.video_ids.includes(v.id));
  if (!v.ai) return null;
  if (!mine.length) return <Bullet name="Unsorted" color={UNSORTED} title="Unsorted" />;
  return <>{mine.slice(0, 3).map(l => <Bullet key={l.id} name={l.name} color={lineColor(lists, l.id)} title={l.name} />)}</>;
}

/** Video length as a bar: a full bar is 20 minutes or more. Dashed while queued, solid and amber while summarizing. */
function Length({ v, state: st }: { v: Video; state?: "queued" | "live" }) {
  const pct = Math.min(100, Math.max(4, ((v.duration ?? 0) / 1200) * 100));
  return (
    <div className="pt-0.5 text-right text-[0.8rem] text-muted">
      {dur(v.duration) || "–"}
      <div className="mt-1.5 h-[5px] rounded-full bg-raised">
        <div style={{ width: pct + "%" }} className={`h-full rounded-full ${st === "queued"
          ? "bg-[repeating-linear-gradient(90deg,#80858d_0_4px,transparent_4px_7px)]" : st === "live" ? "bg-accent" : "bg-[#737982]"}`} />
      </div>
    </div>
  );
}

const Meta = ({ v, views }: { v: Video; views?: boolean }) => {
  const lists = useStore(s => s.state.lists).filter(l => l.video_ids.includes(v.id));
  return (
    <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[0.8rem] text-faint">
      {v.new && <span className="rounded bg-accent px-1.5 text-[0.68rem] font-bold leading-[1.35rem] text-[#1a1203]">New</span>}
      <span>{join(v.channel, ago(v.upload_date), views && v.view_count != null && compact.format(v.view_count) + " views")}</span>
      {lists.map(l => <span key={l.id} className="text-muted">· {l.name}</span>)}
    </div>
  );
};

const rowCls = "group relative -mx-3 grid grid-cols-[22px_minmax(0,1fr)_112px_32px] items-start gap-x-4 rounded-lg px-3 py-4 transition-colors duration-150 hover:bg-[#131519]";

/** A finished summary as a stop on its lines: bullets, title, the summary's first lines, and the video's length. */
export function Entry({ v, list }: { v: Video; list?: List }) {
  const { openDetail, load, showToast } = useStore();
  const remove = async () => {
    if (!list && !(await ask(`Delete the summary of "${v.title || v.id}"?`, { title: "Delete", kind: "warning" }))) return;
    const err = list ? await act("/api/lists", { op: "remove", id: list.id, video: v.id }) : await act("/api/delete", { id: v.id });
    if (err) showToast(err);
    load();
  };
  return (
    <article data-row className={rowCls}>
      <div className="grid gap-1 pt-0.5"><Lines v={v} /></div>
      <div>
        <h3 className="text-[1rem] font-semibold leading-snug">
          <button onClick={() => openDetail(v)} className="text-left outline-offset-4 after:absolute after:inset-0 after:rounded-lg group-hover:text-accent">
            {v.title || v.id}
          </button>
        </h3>
        <Meta v={v} />
        <p className="mt-1.5 line-clamp-2 text-[0.9rem] leading-relaxed text-body">
          {v.ai?.summary ?? "No captions on this video, so there's nothing to summarize."}
        </p>
      </div>
      <Length v={v} />
      <div className="relative z-10 grid gap-1 opacity-0 transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100 has-[:popover-open]:opacity-100">
        {v.ai && <PlaylistMenu v={v} />}
        <button className="icon-btn" onClick={remove} title={list ? "Remove from this playlist" : "Delete summary"}
          aria-label={(list ? "Remove from playlist: " : "Delete: ") + (v.title || v.id)}><Icon d={X} /></button>
      </div>
    </article>
  );
}

/** Compact row: videos waiting for a summary, and not-yet-summarized videos on a playlist or creator page. */
export function Row({ v, src }: { v: Video; src?: Source }) {
  const { state, openDetail } = useStore();
  const live = v.id === state.current;
  const label = !v.has_transcript ? "No captions" : live ? "Summarizing" : state.running ? "Queued" : "Waiting for the next check";
  return (
    <div className={rowCls}>
      <div className="pt-1">{live ? <span className="spin text-accent" /> : <span className="block size-2.5 translate-x-1.5 translate-y-1 rounded-full border-2 border-faint" />}</div>
      <div>
        <button onClick={() => openDetail(v)} className="block w-full truncate text-left font-semibold after:absolute after:inset-0 group-hover:text-accent">
          {v.title || v.id}
        </button>
        <div className="mt-0.5 text-[0.8rem] text-faint">{join(label, v.channel, ago(v.upload_date))}</div>
      </div>
      <Length v={v} state={live ? "live" : v.has_transcript ? "queued" : undefined} />
      <div className="relative z-10">{src && <RemoveBtn src={src} />}</div>
    </div>
  );
}

/** Home's board: what the library holds and what's running, readable from across the room. */
function Board() {
  const { videos, running, progress: p } = useStore(s => s.state);
  const done = videos.filter(v => v.ai);
  const week = done.filter(v => (v.done_at ?? 0) * 1000 > Date.now() - 7 * 864e5).length;
  const cell = "bg-surface px-5 py-4";
  const now = running ? (p.phase === "summarizing" ? `${p.step + 1} of ${p.steps}` : "Checking") : "Idle";
  return (
    <dl className="mt-7 grid grid-cols-4 gap-px overflow-hidden rounded-xl border border-line bg-line max-md:grid-cols-2">
      <div className={cell}><dt className="label">Summaries</dt><dd className="mt-1 text-[1.9rem] font-semibold leading-none tracking-tight">{done.length}</dd></div>
      <div className={cell}><dt className="label">Video you didn't have to watch</dt><dd className="mt-1 text-[1.9rem] font-semibold leading-none tracking-tight">{hours(done.reduce((n, v) => n + (v.duration ?? 0), 0))}</dd></div>
      <div className={cell}><dt className="label">This week</dt><dd className="mt-1 text-[1.9rem] font-semibold leading-none tracking-tight">{week}</dd></div>
      <div className={cell}><dt className="label">Now</dt><dd className={`mt-1 text-[1.9rem] font-semibold leading-none tracking-tight ${running ? "text-accent" : "text-faint"}`}>{now}</dd></div>
    </dl>
  );
}

function PendingRow({ src }: { src: Source }) {
  const running = useStore(s => s.state.running);
  return (
    <div className={rowCls}>
      <div className="pt-1">{running ? <span className="spin text-accent" /> : <span className="block size-2.5 translate-x-1.5 translate-y-1 rounded-full border-2 border-faint" />}</div>
      <div>
        <b className="block truncate font-semibold">{src.url}</b>
        <div className="mt-0.5 text-[0.8rem] text-faint">{running ? "Fetching from YouTube…" : 'Not fetched yet. Use "Check for updates".'}</div>
      </div>
      <div />
      <div className="relative z-10"><RemoveBtn src={src} /></div>
    </div>
  );
}
