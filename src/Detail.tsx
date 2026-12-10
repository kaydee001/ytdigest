import { openUrl } from "@tauri-apps/plugin-opener";
import { useStore } from "./store";
import { Drawer, ago, compact, dur, join } from "./ui";
import { PlaylistMenu } from "./Library";

const H4 = ({ children }: { children: string }) => <h4 className="label mb-3 mt-8 text-[0.8rem]">{children}</h4>;

export function Detail() {
  const v = useStore(s => s.detail);
  const close = () => useStore.setState({ detail: null });
  const url = v && "https://www.youtube.com/watch?v=" + v.id;
  const ai = v?.ai;
  return (
    <Drawer open={!!v} onClose={close} label="Video details">
      {v && <>
        <button onClick={() => openUrl(url!)} aria-label="Watch on YouTube"
          className="mb-4 block aspect-video w-full overflow-hidden rounded-[10px] bg-raised">
          {v.thumbnail && <img src={v.thumbnail} alt="" className="block size-full object-cover" />}
        </button>
        <h2 className="mb-1.5 text-[1.5rem] font-semibold leading-tight">{v.title || v.id}</h2>
        <div className="text-[0.8rem] text-muted">
          {join(v.channel, v.view_count != null && compact.format(v.view_count) + " views", ago(v.upload_date), dur(v.duration))}
        </div>
        <div className="mt-4 flex items-center gap-2">
          <button className="btn btn-primary" onClick={() => openUrl(url!)}>Watch on YouTube ↗</button>
          {ai && <span className="flex items-center gap-1 text-[0.85rem] text-muted"><PlaylistMenu v={v} />Add to playlist</span>}
        </div>
        {!ai ? (
          <p className="mt-6 text-[0.82rem] text-faint">
            {v.has_transcript ? "Not summarized yet. It will be on the next check while Ollama is running."
              : "This video has no captions, so it can't be summarized."}
          </p>
        ) : <>
          <H4>Summary</H4>
          <p className="whitespace-pre-line text-[1.02rem] leading-relaxed text-body">{ai.summary}</p>
          {!!ai.learnings?.length && <>
            <H4>Key learnings</H4>
            <ol className="grid gap-2.5">
              {ai.learnings.map((x, i) => (
                <li key={i} className="flex gap-3 leading-relaxed text-body">
                  <span aria-hidden="true" className="w-5 flex-none text-right font-semibold text-accent">{i + 1}</span>
                  {x}
                </li>
              ))}
            </ol>
          </>}
          {!!ai.suggestions?.length && <>
            <H4>Try this</H4>
            <ul className="grid gap-2">
              {ai.suggestions.map((x, i) => (
                <li key={i} className="flex gap-3 rounded-lg bg-ok/8 px-3.5 py-2.5 text-body">
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true" className="mt-1 flex-none text-ok"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>{x}
                </li>
              ))}
            </ul>
          </>}
          {ai.partial && <p className="mt-6 text-[0.82rem] text-faint">Long video: this summary covers the first part only.</p>}
        </>}
      </>}
    </Drawer>
  );
}
