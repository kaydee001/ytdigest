import { invoke } from "@tauri-apps/api/core";

export type Summary = { summary: string; learnings: string[]; suggestions: string[]; partial?: boolean };
export type Video = {
  id: string; sources?: string[]; new?: boolean; title?: string; channel?: string; upload_date?: string;
  view_count?: number; duration?: number; thumbnail?: string; has_transcript?: boolean; ai?: Summary; done_at?: number;
};
export type Offer = { id: string; title: string };
export type Source = {
  type: "video" | "playlist" | "creator"; url: string; video_id?: string; title?: string;
  followed_at?: number; baseline?: string[]; offers?: Offer[]; target?: string;  // creators/playlists you follow
};
export type List = { id: string; name: string; video_ids: string[] };  // your own playlist
export type Progress = { phase: "checking" | "summarizing" | null; step: number; steps: number; started: number; est: number };
export type AppState = {
  videos: Video[]; sources: Source[]; lists: List[]; current: string | null; progress: Progress; now: number; running: boolean; log: string[];
};
export type Gpu = { temp: number; util: number; mem_used: number; mem_total: number };
export type Health = { ollama: "ready" | "nomodel" | "off"; model: string; gpu: Gpu | null; warnings: string[] };
export type Model = { name: string; size_gb: number; params?: string; recommended: boolean; fits: boolean };
export type Settings = {
  export_dir: string; per_source: number; notifications: boolean; auto_check: boolean; start_with_windows: boolean; length: "short" | "medium" | "detailed";
  models_dir: string; models_gb: number; move: { running: boolean; msg: string };
};

let base = "", token = "";

/** Wait for Tauri to report the engine's port and token. Throws if the engine failed to start. */
export async function connect() {
  for (;;) {
    const e = await invoke<{ port: number; token: string } | null>("engine");
    if (e) {
      base = `http://127.0.0.1:${e.port}`;
      token = e.token;
      return;
    }
    await new Promise(r => setTimeout(r, 200));
  }
}

export const get = async <T,>(path: string): Promise<T> =>
  (await fetch(base + path, { headers: { "X-Token": token } })).json();

export const post = (path: string, body?: object) =>
  fetch(base + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Token": token },
    body: JSON.stringify(body ?? {}),
  });

/** POST and return the error message, or null when it worked. */
export async function act(path: string, body?: object): Promise<string | null> {
  const r = await post(path, body);
  return r.ok ? null : (await r.json()).error;
}
