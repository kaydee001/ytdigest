import { useEffect, useRef, type ReactNode } from "react";

export const compact = new Intl.NumberFormat("en", { notation: "compact" });

export function ago(d?: string) {
  if (!d) return "";
  const days = Math.floor((Date.now() - +new Date(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`)) / 864e5);
  if (days < 1) return "today";
  for (const [n, unit] of [[365, "year"], [30, "month"], [7, "week"], [1, "day"]] as const)
    if (days >= n) { const k = Math.floor(days / n); return `${k} ${unit}${k > 1 ? "s" : ""} ago`; }
}

export function dur(s?: number) {
  if (!s) return "";
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

export const join = (...parts: (string | false | undefined | null)[]) => parts.filter(Boolean).join(" · ");

export const Icon = ({ d, size = 16, className }: { d: string; size?: number; className?: string }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true" className={className}>
    <path d={d} />
  </svg>
);
export const X = "M6 6l12 12M18 6 6 18";
export const CHEVRON = "M9 6l6 6-6 6";

export function Switch({ on, onClick, label, disabled }: { on: boolean; onClick: () => void; label: string; disabled?: boolean }) {
  return (
    <button role="switch" aria-checked={on} aria-label={label} onClick={onClick} disabled={disabled}
      className="group inline-flex flex-none disabled:opacity-60">
      <span className="relative h-5 w-[34px] rounded-full bg-[#3a3a36] transition-colors group-aria-checked:bg-ok">
        <span className="absolute left-[3px] top-[3px] size-3.5 rounded-full bg-[#d8d7d0] transition-transform group-aria-checked:translate-x-3.5 group-aria-checked:bg-white" />
      </span>
    </button>
  );
}

/** Side drawer on a native <dialog>: focus trap, Esc and backdrop click to close. */
export function Drawer({ open, onClose, label, title, full, children }:
  { open: boolean; onClose: () => void; label: string; title?: string; full?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (open && !d.open) { d.showModal(); d.scrollTop = 0; }
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} aria-label={label} onClose={onClose} onClick={e => e.target === ref.current && onClose()}
      className={`m-0 h-screen max-h-screen p-0 ${full ? "w-screen max-w-none" : "ml-auto w-[min(560px,92vw)] border-l border-line open:animate-slide"}`}>
      <div className={`sticky top-0 flex justify-end bg-surface p-2.5 ${full ? "mx-auto max-w-[720px] pt-8" : ""}`}>
        {title && <h2 className={full ? "ml-3.5 mr-auto self-center text-[1.6rem] font-semibold" : "ml-4 mr-auto self-center text-[1.1rem] font-bold"}>{title}</h2>}
        <button className="icon-btn" onClick={onClose} aria-label={`Close ${label.toLowerCase()}`}><Icon d={X} size={20} /></button>
      </div>
      <div className={`px-6 pb-8 ${full ? "mx-auto max-w-[720px]" : ""}`}>{children}</div>
    </dialog>
  );
}

/** Transit-line colours: each playlist owns one, in creation order; Unsorted is grey. */
const LINES = ["#ffb000", "#2fa86f", "#4a8be0", "#e5534b", "#18a7a7", "#f0812f", "#d6519f", "#b08657"];
export const UNSORTED = "#5f646b";
export const lineColor = (lists: { id: string }[], id: string) => LINES[Math.max(0, lists.findIndex(l => l.id === id)) % LINES.length];
const initials = (name: string) => (name.match(/[\p{L}\p{N}]+/gu) ?? ["?"]).slice(0, 2).map(w => w[0]).join("").toUpperCase();

/** A playlist's line bullet: its colour and initials, like a metro line sign. */
export function Bullet({ name, color, size = 22, title }: { name: string; color: string; size?: number; title?: string }) {
  return (
    <span title={title} aria-hidden={title ? undefined : true} style={{ background: color, width: size, height: size, fontSize: size * 0.42 }}
      className="inline-grid flex-none place-items-center rounded-full font-bold leading-none tracking-tight text-[#0e0f11]">
      {initials(name)}
    </span>
  );
}

/** "6 h 12 min" for totals; "9 min" under an hour. */
export function hours(s: number) {
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
  return h ? `${h} h ${m} min` : `${m} min`;
}
