import { useState, type ReactNode } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { act, post, type Settings } from "./api";
import { useStore } from "./store";
import { Drawer, Switch } from "./ui";

const pickFolder = async () => (await open({ directory: true })) as string | null;
const H3 = ({ children }: { children: string }) => <h3 className="mb-3 mt-6 text-[0.8rem] font-semibold text-faint first:mt-1.5">{children}</h3>;
const Hint = ({ children }: { children: ReactNode }) => <div className="mt-1 text-[0.8rem] text-faint">{children}</div>;
const Field = ({ children }: { children: ReactNode }) => <div className="mb-2 rounded-[10px] bg-raised px-3.5 py-3">{children}</div>;
const Top = ({ children }: { children: ReactNode }) => <div className="flex items-center gap-3 [&>span:first-child]:flex-1">{children}</div>;
const LENGTHS = [["short", "Short"], ["medium", "Medium"], ["detailed", "Detailed"]] as const;

export function SettingsPanel() {
  const { settingsOpen, cfg, showToast, loadSettings } = useStore();
  const [newDir, setNewDir] = useState<string | null>(null);
  const [move, setMove] = useState(true);
  const close = () => { useStore.setState({ settingsOpen: false }); setNewDir(null); };

  const save = async (patch: Partial<Settings>) => {
    const err = await act("/api/settings", patch);
    if (err) { showToast(err); return loadSettings(); }
    useStore.setState(s => ({ cfg: { ...s.cfg!, ...patch } }));
    showToast("Saved");
  };
  const exportAll = async () => {
    const r = await post("/api/export-all");
    const res = await r.json();
    showToast(r.ok ? `Saved ${res.count} summaries as .md files` : res.error);
  };
  const applyModelsDir = async () => {
    const err = await act("/api/models-dir", { path: newDir, move });
    if (err) return showToast(err);
    setNewDir(null);
    loadSettings();
  };

  return (
    <Drawer open={settingsOpen} onClose={close} label="Settings" title="Settings" full>
      {cfg && <div>
        <H3>Summaries</H3>
        <Field>
          <Top>
            <span>Summary length</span>
            <span role="radiogroup" aria-label="Summary length" className="inline-flex rounded-lg border border-line bg-bg p-0.5">
              {LENGTHS.map(([value, text]) => (
                <label key={value} className="relative cursor-pointer rounded-md px-3 py-1 text-[0.82rem] text-muted has-checked:bg-raised has-checked:font-semibold has-checked:text-text has-focus-visible:outline-2 has-focus-visible:outline-accent">
                  <input type="radio" name="length" value={value} checked={cfg.length === value} onChange={() => save({ length: value })}
                    className="pointer-events-none absolute opacity-0" />
                  {text}
                </label>
              ))}
            </span>
          </Top>
          <Hint>Applies to new summaries. Detailed takes longer to write.</Hint>
        </Field>
        <Field>
          <Top>
            <span>Save summaries as files</span>
            <Switch on={!!cfg.export_dir} label="Save summaries as files" onClick={async () => {
              if (cfg.export_dir) return save({ export_dir: "" });
              const p = await pickFolder();
              if (p) save({ export_dir: p });
            }} />
          </Top>
          <Hint>Each finished summary is also saved as a Markdown (.md) file you can open in Notepad, Obsidian, etc., in a folder named after its playlist, or "Unsorted".</Hint>
          <div className="path">{cfg.export_dir || "Off"}</div>
          {cfg.export_dir && (
            <div className="mt-2.5 flex flex-wrap gap-2">
              <button className="btn btn-sm" onClick={async () => { const p = await pickFolder(); if (p) save({ export_dir: p }); }}>Change folder…</button>
              <button className="btn btn-sm" onClick={exportAll}>Export existing summaries</button>
            </div>
          )}
        </Field>

        <H3>Checking for videos</H3>
        <Field>
          <Top>
            <span><label htmlFor="s-per">Latest videos to take from a new playlist</label></span>
            <input id="s-per" type="number" min={1} max={50} key={cfg.per_source} defaultValue={cfg.per_source}
              onBlur={e => {
                const n = parseInt(e.target.value, 10);
                if (n === cfg.per_source) return;
                if (n >= 1 && n <= 50) save({ per_source: n });
                else { showToast("Pick a number from 1 to 50"); e.target.value = String(cfg.per_source); }
              }}
              onKeyDown={e => e.key === "Enter" && e.currentTarget.blur()}
              className="w-[70px] rounded-md border border-line bg-bg px-2 py-1" />
          </Top>
          <Hint>The starting number when you add a YouTube playlist and choose "latest". You can change it each time.</Hint>
        </Field>
        <Field>
          <Top><span>Check when the app opens</span>
            <Switch on={cfg.auto_check} label="Check when the app opens" onClick={() => save({ auto_check: !cfg.auto_check })} /></Top>
        </Field>
        <Field>
          <Top><span>Start with Windows</span>
            <Switch on={cfg.start_with_windows} label="Start with Windows" onClick={() => save({ start_with_windows: !cfg.start_with_windows })} /></Top>
          <Hint>Opens hidden in the tray when you sign in. Closing the window also keeps it in the tray; quit from the tray icon's menu.</Hint>
        </Field>

        <H3>Notifications</H3>
        <Field>
          <Top><span>Windows notification when a summary is ready</span>
            <Switch on={cfg.notifications} label="Windows notifications" onClick={() => save({ notifications: !cfg.notifications })} /></Top>
        </Field>

        <H3>AI models</H3>
        <Field>
          <Top><span>Model download folder</span></Top>
          <div className="path">{cfg.models_dir}</div>
          <Hint>{cfg.models_gb} GB of models in this folder</Hint>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <button className="btn btn-sm" disabled={cfg.move.running} onClick={async () => setNewDir(await pickFolder())}>Change folder…</button>
          </div>
          {newDir && <div>
            <div className="path">New folder: {newDir}</div>
            <label className="mt-2.5 flex items-center gap-2 text-[0.85rem] text-muted">
              <input type="checkbox" checked={move} onChange={e => setMove(e.target.checked)} />
              Move my existing models there ({cfg.models_gb} GB)
            </label>
            <Hint>Ollama restarts. Models you don't move stay in the old folder and won't show up in the app.</Hint>
            <div className="mt-2.5 flex flex-wrap gap-2">
              <button className="btn btn-sm btn-primary" onClick={applyModelsDir}>Apply</button>
              <button className="btn btn-sm" onClick={() => setNewDir(null)}>Cancel</button>
            </div>
          </div>}
          {cfg.move.msg && <div role="status" className="mt-2 text-[0.82rem] text-accent">{cfg.move.msg}</div>}
        </Field>
      </div>}
    </Drawer>
  );
}
