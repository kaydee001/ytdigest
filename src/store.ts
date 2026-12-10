import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import { act, get, type AppState, type Health, type Model, type Settings, type Video } from "./api";

type Store = {
  state: AppState;
  health: Health | null;
  models: { current: string; models: Model[] } | null;
  cfg: Settings | null;
  detail: Video | null;          // video open in the side drawer
  settingsOpen: boolean;
  notes: Video[];                // "Summary ready" cards
  toast: string;
  view: string | null;           // main area: a playlist id or a creator url; null = home
  offerNotes: string[];          // sources with new uploads to show a corner card for
  pendingToggle: boolean | null; // Ollama starting (true) / stopping (false)
  load: () => Promise<void>;
  checkHealth: () => Promise<void>;
  loadModels: () => Promise<void>;
  loadSettings: () => Promise<void>;
  showToast: (msg: string) => void;
  openDetail: (v: Video) => void;
};

let timer = 0, toastTimer = 0, loaded = false;

export const useStore = create<Store>((set, getS) => ({
  state: { videos: [], sources: [], lists: [], current: null, progress: { phase: null, step: 0, steps: 0, started: 0, est: 0 }, now: 0, running: false, log: [] },
  health: null, models: null, cfg: null, detail: null, settingsOpen: false, notes: [], toast: "",
  view: null, offerNotes: [], pendingToggle: null,

  async load() {
    const state = await get<AppState>("/api/state");
    const prev = getS().state;  // compared after the fetch, so two loads at once don't both count a video as new
    const before = new Set(prev.videos.filter(v => v.ai).map(v => v.id));
    const fresh = loaded ? state.videos.filter(v => v.ai && !before.has(v.id)) : [];
    // a card per creator/playlist with uploads it didn't have offered before (at startup too: that's when checks run)
    const offered = new Set(prev.sources.flatMap(s => (s.offers ?? []).map(o => s.url + " " + o.id)));
    const asking = state.sources.filter(s => s.offers?.some(o => !offered.has(s.url + " " + o.id))).map(s => s.url);
    loaded = true;
    set(s => ({ state, notes: [...fresh, ...s.notes].slice(0, 3), offerNotes: [...new Set([...asking, ...s.offerNotes])] }));
    if (prev.running && !state.running) getS().showToast("All caught up");
    invoke("set_status", { text: trayText(state) });
    clearTimeout(timer);
    if (state.running) timer = window.setTimeout(() => getS().load(), 1000);
  },

  async checkHealth() {
    let h: Health = { ollama: "off", model: "", gpu: null, warnings: [] };
    try { h = await get<Health>("/api/health"); } catch { /* engine busy: show as off */ }
    const on = h.ollama !== "off";
    const { pendingToggle, models } = getS();
    if (pendingToggle === on) set({ pendingToggle: null }); // don't flip back while starting/stopping
    set({ health: h });
    if (on && !models) getS().loadModels();
    if (!on && models) set({ models: null });
  },

  async loadModels() {
    set({ models: await get("/api/models") });
  },

  async loadSettings() {
    const cfg = await get<Settings>("/api/settings");
    set({ cfg });
    if (cfg.move.running) setTimeout(() => getS().loadSettings(), 1500); // follow a models-folder move
    else if (cfg.move.msg) { set({ models: null }); getS().checkHealth(); }
  },

  showToast(toast) {
    set({ toast });
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => set({ toast: "" }), 2200);
  },

  openDetail(v) {
    if (v.new) {
      act("/api/seen", { id: v.id });
      set(s => ({ state: { ...s.state, videos: s.state.videos.map(x => (x.id === v.id ? { ...x, new: false } : x)) } }));
    }
    set({ detail: { ...v, new: false } });
  },
}));

/** Hover text for the tray icon. */
function trayText({ running, progress: p, sources }: AppState) {
  const offers = sources.reduce((n, s) => n + (s.offers?.length ?? 0), 0);
  const work = !running ? "All caught up" : p.phase === "summarizing" ? `Summarizing ${p.step + 1} of ${p.steps}` : "Checking links";
  return `YT Digest · ${work}` + (offers ? ` · ${offers} new waiting` : "");
}
