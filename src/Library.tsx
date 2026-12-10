import { useId, useState, type CSSProperties, type FormEvent } from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import { act, type List, type Source, type Video } from "./api";
import { useStore } from "./store";
import { Bullet, Icon, UNSORTED, X, lineColor } from "./ui";
import { Entry, Row, Section } from "./Sections";

const HUES = [28, 200, 140, 330, 260, 90, 0, 170];
const hue = (s: string) => HUES[[...s].reduce((a, c) => a + c.charCodeAt(0), 0) % HUES.length];
const PLUS = "M12 5v14M5 12h14";
const thumb = (id: string) => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;

/** A creator's mark: a rounded square in a colour from its name (playlists are round line bullets). */
function Avatar({ name, small }: { name: string; small?: boolean }) {
  return (
    <span aria-hidden="true" style={{ background: `hsl(${hue(name)} 55% 62%)` }}
      className={`grid flex-none place-items-center rounded-md font-bold text-[#0e0f11] ${small ? "size-[22px] text-[0.72rem]" : "size-10 text-[1.1rem]"}`}>
      {name.replace("@", "")[0].toUpperCase()}
    </span>
  );
}

const offersOf = (srcs: Source[]) => srcs.reduce((n, s) => n + (s.offers?.length ?? 0), 0);

/** Sidebar: home, your playlists, the creators you follow. One click away however long Completed gets. */
export function Library() {
  const { state, view } = useStore();
  const [naming, setNaming] = useState(false);
  const creators = state.sources.filter(s => s.type === "creator");
  const item = (active: boolean) =>
    `flex w-full items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-left text-[0.88rem] transition-colors duration-150 ${active ? "bg-raised text-text" : "text-muted hover:bg-[#1c1f23] hover:text-text"}`;
  const count = (n: number) => <span className="text-[0.78rem] text-faint">{n}</span>;
  const go = (v: string | null) => useStore.setState({ view: v });
  const badge = (n: number) => !!n && <span className="rounded-full bg-accent px-1.5 text-[0.7rem] font-bold text-[#1a1203]" aria-label={`${n} new`}>{n}</span>;
  const create = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const name = new FormData(e.currentTarget).get("name")?.toString().trim();
    setNaming(false);
    if (!name) return;
    const r = await act("/api/lists", { op: "create", name });
    if (r) return useStore.getState().showToast(r);
    await useStore.getState().load();
    const ls = useStore.getState().state.lists, made = ls[ls.length - 1];
    if (made) go(made.id);
  };
  return (
    <nav aria-label="Library" className="-mx-2.5 grid gap-5">
      <button className={item(view === null)} aria-current={view === null ? "page" : undefined} onClick={() => go(null)}>
        <span className="flex-1">Home</span>{badge(offersOf(state.sources))}
      </button>
      <div>
        <div className="mb-1 flex items-center px-2.5">
          <h3 className="label flex-1">Playlists</h3>
          <button className="icon-btn size-6" aria-label="New playlist" title="New playlist" onClick={() => setNaming(true)}><Icon d={PLUS} size={14} /></button>
        </div>
        {naming && (
          <form onSubmit={create} className="px-1.5 pb-1">
            <input name="name" autoFocus placeholder="Playlist name" aria-label="New playlist name" onBlur={e => !e.target.value && setNaming(false)}
              onKeyDown={e => e.key === "Escape" && setNaming(false)}
              className="w-full rounded-md border border-line bg-bg px-2 py-1 text-[0.85rem] outline-none focus:border-accent/70" />
          </form>
        )}
        {state.lists.map(l => (
          <button key={l.id} className={item(view === l.id)} aria-current={view === l.id ? "page" : undefined} onClick={() => go(l.id)}>
            <Bullet name={l.name} color={lineColor(state.lists, l.id)} /><span className="min-w-0 flex-1 truncate">{l.name}</span>
            {badge(offersOf(state.sources.filter(s => s.target === l.id))) || count(l.video_ids.length)}
          </button>
        ))}
        {unsorted(state).length > 0 && (
          <button className={item(view === "unsorted")} aria-current={view === "unsorted" ? "page" : undefined} onClick={() => go("unsorted")}>
            <Bullet name="Unsorted" color={UNSORTED} /><span className="min-w-0 flex-1 truncate">Unsorted</span>{count(unsorted(state).length)}
          </button>
        )}
        {!state.lists.length && !naming && <p className="px-2.5 text-[0.8rem] text-faint">Make one with +, then file summaries into it from their + button.</p>}
      </div>
      <div>
        <h3 className="label mb-1 px-2.5">Creators</h3>
        {creators.map(s => (
          <button key={s.url} className={item(view === s.url)} aria-current={view === s.url ? "page" : undefined} onClick={() => go(s.url)}>
            <Avatar name={s.title || s.url} small /><span className="min-w-0 flex-1 truncate">{s.title || "Reading channel…"}</span>
            {badge(s.offers?.length ?? 0)}
          </button>
        ))}
        {!creators.length && <p className="px-2.5 text-[0.8rem] text-faint">Paste a channel link to follow a creator. Their new uploads ask before they're summarized.</p>}
      </div>
    </nav>
  );
}

/** "New videos" waiting for a yes/no, from the given followed creators/playlists. */
export function Offers({ srcs }: { srcs: Source[] }) {
  const load = useStore(s => s.load);
  const answer = async (url: string, id: string, action: "summarize" | "skip") => {
    const err = await act("/api/offer", { url, id, action });
    if (err) useStore.getState().showToast(err);
    load();
  };
  const all = srcs.flatMap(s => (s.offers ?? []).map(o => ({ ...o, src: s })));
  if (!all.length) return null;
  return (
    <Section title="New videos" count={all.length}
      action={<span className="ml-auto flex gap-2">
        <button className="btn btn-sm" onClick={() => srcs.forEach(s => s.offers?.length && answer(s.url, "all", "skip"))}>Skip all</button>
        <button className="btn btn-sm btn-primary" onClick={() => srcs.forEach(s => s.offers?.length && answer(s.url, "all", "summarize"))}>Summarize all</button>
      </span>}>
      {all.map(o => (
        <div key={o.src.url + o.id} className="flex items-center gap-4 border-b border-line py-3 last:border-0">
          <img src={thumb(o.id)} alt="" loading="lazy" className="aspect-video w-[88px] flex-none rounded-md bg-raised object-cover" />
          <div className="min-w-0 flex-1">
            <b className="block truncate font-semibold">{o.title}</b>
            <div className="mt-0.5 text-[0.8rem] text-faint">New from {o.src.title || o.src.url}</div>
          </div>
          <button className="btn btn-sm" onClick={() => answer(o.src.url, o.id, "skip")}>Skip</button>
          <button className="btn btn-sm btn-primary" onClick={() => answer(o.src.url, o.id, "summarize")}>Summarize</button>
        </div>
      ))}
    </Section>
  );
}

function Header({ name, sub, color, children }: { name: string; sub: string; color?: string; children?: React.ReactNode }) {
  return (
    <header className="flex items-center gap-4 border-b border-line pb-5 pt-9">
      {color ? <Bullet name={name} color={color} size={40} /> : <Avatar name={name} />}
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-[1.6rem] font-semibold leading-tight">{name}</h2>
        <div className="mt-0.5 text-[0.82rem] text-faint">{sub}</div>
      </div>
      {children}
    </header>
  );
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** Videos split the way every page shows them: not summarized yet as rows, summaries as digest entries. */
function VideoList({ vs, list, empty }: { vs: Video[]; list?: List; empty: string }) {
  const done = vs.filter(v => v.ai), rest = vs.filter(v => !v.ai);
  if (!vs.length) return <div className="none mt-4">{empty}</div>;
  return <>
    {!!rest.length && <Section title="Not summarized yet" count={rest.length}>{rest.map(v => <Row key={v.id} v={v} />)}</Section>}
    {!!done.length && <Section title="Summaries" count={done.length}><div>{done.map(v => <Entry key={v.id} v={v} list={list} />)}</div></Section>}
  </>;
}

/** One of your playlists: its summaries, and the YouTube playlist feeding it, if any. */
/** Finished summaries that aren't in any playlist (the "Unsorted" export folder). */
const unsorted = (s: { videos: Video[]; lists: List[] }) => {
  const listed = new Set(s.lists.flatMap(l => l.video_ids));
  return s.videos.filter(v => v.ai && !listed.has(v.id)).sort((a, b) => (b.done_at ?? 0) - (a.done_at ?? 0));
};

export function UnsortedPage() {
  const vs = unsorted(useStore(s => s.state));
  return (
    <>
      <Header name="Unsorted" color={UNSORTED} sub={plural(vs.length, "summary").replace("summarys", "summaries") + " not in a playlist yet"} />
      <VideoList vs={vs} empty="Every summary is in a playlist." />
    </>
  );
}

export function ListPage({ list }: { list: List }) {
  const { state, load, showToast } = useStore();
  const [renaming, setRenaming] = useState(false);
  const feeds = state.sources.filter(s => s.target === list.id);
  const byId = new Map(state.videos.map(v => [v.id, v]));
  const vs = [...list.video_ids].reverse().map(id => byId.get(id)).filter((v): v is Video => !!v);  // last added first
  const rename = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const name = new FormData(e.currentTarget).get("name")?.toString().trim();
    setRenaming(false);
    if (name && name !== list.name) { const err = await act("/api/lists", { op: "rename", id: list.id, name }); if (err) showToast(err); load(); }
  };
  const del = async () => {
    const more = feeds.length ? ` It also stops watching the YouTube playlist "${feeds[0].title}".` : "";
    if (!(await ask(`Delete the playlist "${list.name}"? The summaries stay in Completed.${more}`, { title: "Delete playlist", kind: "warning" }))) return;
    const err = await act("/api/lists", { op: "delete", id: list.id });
    if (err) return showToast(err);
    useStore.setState({ view: null });
    load();
  };
  return (
    <>
      {renaming ? (
        <form onSubmit={rename} className="border-b border-line pb-5 pt-9">
          <input name="name" defaultValue={list.name} autoFocus aria-label="Playlist name" onBlur={e => e.currentTarget.form?.requestSubmit()}
            onKeyDown={e => e.key === "Escape" && setRenaming(false)}
            className="w-full rounded-lg border border-accent/70 bg-surface px-3 py-1.5 text-[1.6rem] font-semibold outline-none" />
        </form>
      ) : (
        <Header name={list.name} color={lineColor(state.lists, list.id)} sub={plural(vs.filter(v => v.ai).length, "summary").replace("summarys", "summaries")
          + (feeds.length ? ` · watching the YouTube playlist "${feeds[0].title}"` : "")}>
          {feeds.map(f => <button key={f.url} className="btn btn-sm" onClick={async () => {
            if (!(await ask(`Stop watching the YouTube playlist "${f.title}"? This playlist and its summaries stay.`, { title: "Stop watching", kind: "warning" }))) return;
            const err = await act("/api/remove", { url: f.url });
            if (err) showToast(err);
            load();
          }}>Stop watching</button>)}
          <button className="btn btn-sm" onClick={() => setRenaming(true)}>Rename</button>
          <button className="btn btn-sm" onClick={del}>Delete</button>
        </Header>
      )}
      <Offers srcs={feeds} />
      <VideoList vs={vs} list={list} empty="Nothing here yet. Use the + on any summary to add it to this playlist." />
    </>
  );
}

/** A creator you follow: new uploads waiting for a yes/no, then what you chose to summarize. */
export function CreatorPage({ src }: { src: Source }) {
  const { state, load, showToast } = useStore();
  const name = src.title || src.url;
  const vs = state.videos.filter(v => (v.sources || []).includes(src.url))
    .sort((a, b) => (b.upload_date || "").localeCompare(a.upload_date || ""));
  const since = src.followed_at ? new Date(src.followed_at * 1000).toLocaleDateString("en", { day: "numeric", month: "short", year: "numeric" }) : "";
  const unfollow = async () => {
    if (!(await ask(`Stop following "${name}"? Its summaries stay in Completed.`, { title: "Unfollow", kind: "warning" }))) return;
    const err = await act("/api/remove", { url: src.url });
    if (err) return showToast(err);
    useStore.setState({ view: null });
    load();
  };
  return (
    <>
      <Header name={name} sub={`Creator${since ? " · following since " + since : ""} · new uploads ask before summarizing`}>
        <button className="btn btn-sm" onClick={unfollow}>Unfollow</button>
      </Header>
      <Offers srcs={[src]} />
      <VideoList vs={vs} empty={src.baseline ? "No new uploads since you followed. New ones show up here after a check." : "Reading the channel…"} />
    </>
  );
}

/** "+" on a summary: tick the playlists it's in, or make a new one. */
export function PlaylistMenu({ v }: { v: Video }) {
  const { state, load, showToast } = useStore();
  const id = "pl" + useId().replace(/[^\w]/g, "");
  const toggle = async (l: List) => {
    const err = await act("/api/lists", { op: l.video_ids.includes(v.id) ? "remove" : "add", id: l.id, video: v.id });
    if (err) showToast(err);
    load();
  };
  const create = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const input = e.currentTarget.elements.namedItem("name") as HTMLInputElement;
    if (!input.value.trim()) return;
    const err = await act("/api/lists", { op: "create", name: input.value, video: v.id });
    if (err) return showToast(err);
    showToast(`Added to "${input.value.trim()}"`);
    input.value = "";
    load();
  };
  // anchored under the button; popover="auto" closes on outside click and Esc
  const pop = { positionAnchor: `--${id}`, inset: "auto", top: "anchor(bottom)", right: "anchor(right)", margin: "4px 0", positionTryFallbacks: "flip-block" } as CSSProperties;
  return (
    <>
      <button popoverTarget={id} style={{ anchorName: `--${id}` } as CSSProperties} className="icon-btn relative z-10"
        aria-label="Add to playlist" title="Add to playlist"><Icon d={PLUS} /></button>
      <div id={id} popover="auto" style={pop} className="w-64 rounded-xl border border-[#2c3035] bg-raised p-2 text-[0.88rem] text-text shadow-[0_12px_32px_rgb(0_0_0/.5)]">
        <div className="label px-2 pb-1.5 pt-1">File into playlist</div>
        {state.lists.map(l => (
          <label key={l.id} className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-hover">
            <input type="checkbox" checked={l.video_ids.includes(v.id)} onChange={() => toggle(l)} className="accent-accent" />
            <Bullet name={l.name} color={lineColor(state.lists, l.id)} size={18} /><span className="truncate">{l.name}</span>
          </label>
        ))}
        <form onSubmit={create} className="mt-1 px-1">
          <input name="name" placeholder="New playlist…" aria-label="New playlist name"
            className="w-full rounded-md border border-line bg-bg px-2 py-1.5 outline-none focus:border-accent/70" />
        </form>
      </div>
    </>
  );
}

/** Corner card when a check finds new uploads: one per creator/playlist, so a busy channel doesn't flood the screen. */
export function OfferCards() {
  const { state, offerNotes } = useStore();
  const dismiss = (url: string) => useStore.setState(s => ({ offerNotes: s.offerNotes.filter(u => u !== url) }));
  const srcs = offerNotes.map(u => state.sources.find(s => s.url === u)).filter((s): s is Source => !!s?.offers?.length);
  const yes = async (s: Source) => { dismiss(s.url); await act("/api/offer", { url: s.url, id: "all", action: "summarize" }); useStore.getState().load(); };
  const review = (s: Source) => { dismiss(s.url); useStore.setState({ view: s.type === "creator" ? s.url : s.target ?? null }); };
  return <>
    {srcs.map(s => (
      <div key={s.url} className="flex animate-notein items-start gap-3 rounded-xl border border-accent/40 bg-raised py-3 pl-3.5 pr-2 shadow-[0_12px_32px_rgb(0_0_0/.5)]">
        <div className="min-w-0 flex-1">
          <small className="text-[0.72rem] font-bold text-accent">{plural(s.offers!.length, "new video")} · {s.title}</small>
          {s.offers!.slice(0, 3).map(o => <div key={o.id} className="truncate leading-snug">{o.title}</div>)}
          {s.offers!.length > 3 && <div className="text-[0.8rem] text-muted">and {s.offers!.length - 3} more</div>}
          <div className="mt-2.5 flex gap-2">
            <button className="btn btn-sm btn-primary" onClick={() => yes(s)}>Summarize {s.offers!.length > 1 ? "all" : ""}</button>
            <button className="btn btn-sm" onClick={() => review(s)}>Review</button>
          </div>
        </div>
        <button className="icon-btn" aria-label="Dismiss" onClick={() => dismiss(s.url)}><Icon d={X} /></button>
      </div>
    ))}
  </>;
}
