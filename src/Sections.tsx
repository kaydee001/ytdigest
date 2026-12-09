import { useEffect, useRef, type ReactNode } from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import { act, type List, type Source, type Video } from "./api";
import { useStore } from "./store";
import { CHEVRON, Icon, X, ago, compact, dur, join } from "./ui";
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
      <Offers srcs={state.sources} />
      <Section title="In progress" count={fetching.length + queue.length}>
        <ProgressBar />
        <Activity />
        {fetching.length + queue.length ? <div>
          {fetching.map(s => <PendingRow key={s.url} src={s} />)}
          {queue.map(v => <Row key={v.id} v={v} src={videoSrc(v)} />)}
        </div> : <div className="none">Nothing in progress. Videos show up here while they're fetched and summarized.</div>}
      </Section>

      <Section title="Completed" count={done.length} collapsible="completed"
        action={state.videos.some(v => v.new) && <button className="btn btn-sm ml-auto" onClick={async e => { e.preventDefault(); await act("/api/seen", { all: true }); load(); }}>Mark all as read</button>}>
        {done.length ? <div className="mt-2">{done.map(v => <Entry key={v.id} v={v} />)}</div>
          : <div className="none">No summaries yet. Paste a link above to get started.</div>}
      </Section>

    </>
  );
}

/** `collapsible` names the section; its open/closed state is remembered across launches. */
export function Section({ title, count, action, collapsible, children }:
  { title: string; count: number; action?: ReactNode; collapsible?: string; children: ReactNode }) {
  const head = <>
    {collapsible && <Icon d={CHEVRON} className="flex-none self-center text-faint transition-transform group-open/sec:rotate-90" />}
    <h2 className="font-serif text-[1.4rem] font-bold">{title}</h2>
    <span className="text-[0.85rem] tabular-nums text-faint">{count || ""}</span>
    {action}
  </>;
  const row = "mb-2 flex items-baseline gap-2.5 border-b border-line pb-2";
  if (!collapsible) return <section className="mt-12"><div className={row}>{head}</div>{children}</section>;
  const key = "closed:" + collapsible;
  return (
    <details open={localStorage.getItem(key) !== "1"} className="group/sec mt-12"
      onToggle={e => localStorage.setItem(key, e.currentTarget.open ? "0" : "1")}>
      <summary className={`${row} cursor-pointer list-none hover:text-accent [&::-webkit-details-marker]:hidden`}>{head}</summary>
      {children}
    </details>
  );
}

function ProgressBar() {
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

const Meta = ({ v, views }: { v: Video; views?: boolean }) => (
  <div className="text-[0.8rem] text-faint">
    {v.new && <span className="mr-2 inline-block rounded bg-accent px-1.5 align-[1px] text-[0.68rem] font-bold text-[#1a1405]">NEW</span>}
    {join(v.channel, views && v.view_count != null && compact.format(v.view_count) + " views", ago(v.upload_date), dur(v.duration))}
  </div>
);

/** A finished video as a digest entry: summary first, top learnings inline. The title button covers the whole entry. */
export function Entry({ v, list }: { v: Video; list?: List }) {
  const { openDetail, load, showToast } = useStore();
  const remove = async () => {
    if (!list && !(await ask(`Delete the summary of "${v.title || v.id}"?`, { title: "Delete", kind: "warning" }))) return;
    const err = list ? await act("/api/lists", { op: "remove", id: list.id, video: v.id }) : await act("/api/delete", { id: v.id });
    if (err) showToast(err);
    load();
  };
  return (
    <article className="group relative -mx-3 flex gap-5 rounded-xl px-3 py-5 hover:bg-surface">
      <div className="mt-1 aspect-video w-[150px] flex-none self-start overflow-hidden rounded-md bg-raised max-sm:w-24">
        {v.thumbnail && <img src={v.thumbnail} alt="" loading="lazy" className="block size-full object-cover" />}
      </div>
      <div className="min-w-0 flex-1">
        <Meta v={v} />
        <h3 className="mt-0.5 font-serif text-[1.2rem] font-bold leading-snug">
          <button onClick={() => openDetail(v)} className="text-left after:absolute after:inset-0 after:rounded-xl group-hover:text-accent">
            {v.title || v.id}
          </button>
        </h3>
        {v.ai ? <>
          <p className="mt-1.5 line-clamp-3 text-[0.95rem] leading-relaxed text-body">{v.ai.summary}</p>
          {!!v.ai.learnings?.length && (
            <ul className="mt-2.5 grid gap-1 text-[0.86rem] text-muted">
              {v.ai.learnings.slice(0, 3).map((x, i) => (
                <li key={i} className="flex gap-2.5"><span aria-hidden="true" className="text-accent">—</span><span className="line-clamp-1">{x}</span></li>
              ))}
            </ul>
          )}
        </> : <p className="mt-1.5 text-[0.9rem] text-faint">No captions on this video, so there's nothing to summarize.</p>}
      </div>
      <div className="flex flex-none flex-col">
        <button className="icon-btn relative z-10" onClick={remove} title={list ? "Remove from this playlist" : "Delete"}
          aria-label={(list ? "Remove from playlist: " : "Delete: ") + (v.title || v.id)}><Icon d={X} /></button>
        {v.ai && <PlaylistMenu v={v} />}
      </div>
    </article>
  );
}

/** Compact row: queued videos and the videos inside a creator/playlist. */
export function Row({ v, src }: { v: Video; src?: Source }) {
  const { state, openDetail } = useStore();
  const plain = "bg-raised text-muted";
  const [label, cls] = v.ai ? ["Summary", "bg-accent/12 text-accent"] : !v.has_transcript ? ["No transcript", plain]
    : v.id === state.current ? ["Summarizing", "bg-raised text-text"] : state.running ? ["Queued", plain] : ["Waiting", plain];
  return (
    <div className="group relative -mx-3 flex items-center gap-3.5 rounded-lg px-3 py-2.5 hover:bg-surface">
      <div className="relative aspect-video w-24 flex-none overflow-hidden rounded bg-raised">
        {v.thumbnail && <img src={v.thumbnail} alt="" loading="lazy" className="block size-full object-cover" />}
      </div>
      <div className="min-w-0 flex-1">
        <button onClick={() => openDetail(v)} className="block w-full truncate text-left font-semibold after:absolute after:inset-0 group-hover:text-accent">
          {v.title || v.id}
        </button>
        <Meta v={v} views />
      </div>
      <span className={`inline-flex flex-none items-center gap-1.5 whitespace-nowrap rounded-full px-2 text-[0.72rem] ${cls}`}>
        {label === "Summarizing" && <span className="spin size-2.5 border-[1.5px]" />}{label}
      </span>
      {src && <RemoveBtn src={src} />}
    </div>
  );
}

function PendingRow({ src }: { src: Source }) {
  const running = useStore(s => s.state.running);
  return (
    <div className="flex items-center gap-3.5 py-2.5">
      <div className="aspect-video w-24 flex-none rounded bg-raised" />
      <div className="min-w-0 flex-1">
        <b className="block truncate font-semibold">{src.url}</b>
        <div className="text-[0.8rem] text-faint">{running ? "Fetching…" : 'Not fetched yet. Click "Check for updates".'}</div>
      </div>
      <RemoveBtn src={src} />
    </div>
  );
}
