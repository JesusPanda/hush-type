import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, type LucideIcon } from "lucide-react";

/**
 * Drill-in navigation for a settings page: an overview with rows you open, and one submenu
 * at a time. Leaving a submenu scrolls back to the row you came from and focuses it.
 */
export function useSubmenu<T extends string>() {
  const [sub, setSub] = useState<T | null>(null);
  const rootRef = useRef<HTMLElement | null>(null);
  const lastRef = useRef<T | null>(null);
  const open = useCallback((next: T) => { lastRef.current = next; setSub(next); }, []);
  const back = useCallback(() => setSub(null), []);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const row = sub === null && lastRef.current
      ? root.querySelector<HTMLButtonElement>(`[data-drill="${lastRef.current}"] .drill-open`)
      : null;
    if (row) {
      row.scrollIntoView({ block: "center" });
      row.focus({ preventScroll: true });
    } else {
      root.closest(".paper-shell")?.scrollTo({ top: 0, behavior: "auto" });
    }
  }, [sub]);

  return { sub, open, back, rootRef };
}

export interface DrillBadge {
  text: string;
  tone?: "warn" | "accent";
}

/**
 * One row that opens a submenu. The whole row is the button; a control (such as an on/off
 * switch) can sit on it and still be used without opening anything.
 */
export function DrillRow({ id, icon: Icon, title, summary, badge, control, node, off, onOpen }: {
  id: string;
  icon: LucideIcon;
  title: string;
  summary: ReactNode;
  badge?: DrillBadge | null;
  control?: ReactNode;
  /** A pipeline step number to hang on the margin rule. */
  node?: number;
  off?: boolean;
  onOpen: () => void;
}) {
  return (
    <div className={`drill ${off ? "is-off" : ""}`} data-drill={id}>
      {node !== undefined && <span className="stage-node drill-node" aria-hidden="true">{node}</span>}
      <span className="drill-icon" aria-hidden="true"><Icon size={16} strokeWidth={2} /></span>
      <span className="drill-text">
        <button type="button" className="drill-open" onClick={onOpen} aria-describedby={`drill-${id}-summary`}>{title}</button>
        <span className="drill-summary" id={`drill-${id}-summary`}>{summary}</span>
      </span>
      {badge && <span className={`drill-badge ${badge.tone ? `is-${badge.tone}` : ""}`}>{badge.text}</span>}
      {control && <span className="drill-control">{control}</span>}
      <ChevronRight className="drill-chevron" size={18} strokeWidth={2.2} aria-hidden="true" />
    </div>
  );
}

/** The top of a submenu: the way back, then the submenu's own title. */
export function SubmenuHead({ parent, title, lede, step, status, onBack }: {
  parent: string;
  title: string;
  lede?: ReactNode;
  step?: number;
  status?: ReactNode;
  onBack: () => void;
}) {
  const backRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { backRef.current?.focus({ preventScroll: true }); }, []);
  return (
    <header className="page-head sub-head">
      <button ref={backRef} type="button" className="back-key" onClick={onBack}>
        <ChevronLeft size={15} strokeWidth={2.4} aria-hidden="true" />
        <span>Back to <strong>{parent}</strong></span>
      </button>
      <div className="title-row sub-title">
        {step !== undefined && <span className="stage-node" aria-hidden="true">{step}</span>}
        <h1>{title}</h1>
        {status}
      </div>
      {lede && <p className="page-lede">{lede}</p>}
    </header>
  );
}
