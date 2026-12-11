import { useState } from "react";
import { Check, Copy, Lock, Mic, Search, Sparkles, Trash2, X } from "lucide-react";
import type { DictationProfile, HistoryItem } from "../types";
import { countWords, dayLabel, pig, pigmentOf, shortTime } from "../ui/format";

function HistoryEntry({ item, color, onCopy, onDelete }: { item: HistoryItem; color?: string; onCopy: () => void; onDelete: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = () => { onCopy(); setCopied(true); window.setTimeout(() => setCopied(false), 1200); };
  const seconds = Math.max(1, Math.round(item.durationMs / 1000));
  return (
    <li className={`entry ${color ? "" : "is-orphan"}`} style={color ? pig(color) : undefined}>
      <time className="entry-time tnum" dateTime={new Date(item.createdAt).toISOString()} title={new Date(item.createdAt).toLocaleString()}>{shortTime(item.createdAt)}</time>
      <div className="entry-body">
        <p className="entry-text">{item.finalText}</p>
        <div className="entry-meta">
          <span className="entry-mode">
            {item.usedCleanup ? <Sparkles size={11} strokeWidth={2.2} /> : <Mic size={11} strokeWidth={2.2} />}
            {item.profileName}
          </span>
          <span className="tnum">{seconds} s of audio</span>
        </div>
      </div>
      <div className="entry-actions">
        <button type="button" className={`icon-btn ${copied ? "is-done" : ""}`} onClick={copy} title={copied ? "Copied" : "Copy text"} aria-label={copied ? "Copied" : "Copy text"}>
          {copied ? <Check size={15} strokeWidth={2.6} /> : <Copy size={15} />}
        </button>
        <button type="button" className="icon-btn danger" onClick={onDelete} title="Delete" aria-label="Delete"><Trash2 size={15} /></button>
      </div>
    </li>
  );
}

function EmptyHistory({ searching, onStart }: { searching: boolean; onStart: () => void }) {
  if (searching) {
    return (
      <div className="empty">
        <h3>Nothing matches that search</h3>
        <p>Try a different word, or the name of a mode.</p>
      </div>
    );
  }
  return (
    <div className="empty">
      <p className="empty-voice">“Say something, and it lands here.”</p>
      <h3>No dictations yet</h3>
      <p>Every dictation is kept on this device so you can copy it again later.</p>
      <button type="button" className="btn primary" onClick={onStart}><Mic size={14} /> Start dictating</button>
    </div>
  );
}

export function HistoryView({ history, profiles, onCopy, onDelete, onStart }: {
  history: HistoryItem[];
  profiles: DictationProfile[];
  onCopy: (text: string) => void;
  onDelete: (id: string) => void;
  onStart: () => void;
}) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const filtered = needle ? history.filter((item) => `${item.profileName} ${item.finalText}`.toLowerCase().includes(needle)) : history;
  const todayKey = new Date().toDateString();
  const today = history.filter((item) => new Date(item.createdAt).toDateString() === todayKey);
  const wordCount = today.reduce((sum, item) => sum + countWords(item.finalText), 0);
  const groups = filtered.reduce<Array<{ label: string; items: HistoryItem[] }>>((list, item) => {
    const label = dayLabel(item.createdAt);
    const last = list[list.length - 1];
    if (last?.label === label) last.items.push(item); else list.push({ label, items: [item] });
    return list;
  }, []);

  return (
    <main className="paper history-page">
      <header className="page-head">
        <h1>History</h1>
        <p className="tally">
          Today you dictated <strong className="tnum">{today.length.toLocaleString()}</strong> {today.length === 1 ? "time" : "times"}, <strong className="tnum">{wordCount.toLocaleString()}</strong> {wordCount === 1 ? "word" : "words"} in all.
        </p>
        <p className="privacy-note"><Lock size={12} strokeWidth={2.2} /> Kept only on this device. Nothing here is uploaded.</p>
      </header>
      <div className="search">
        <Search size={15} aria-hidden="true" />
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search your words or a mode name" aria-label="Search history" />
        {query && <button type="button" className="icon-btn" onClick={() => setQuery("")} aria-label="Clear search" title="Clear search"><X size={13} /></button>}
      </div>
      <div className="margin-ruled">
        {groups.length
          ? groups.map((group) => (
            <section className="day" key={group.label}>
              <h2 className="day-label">{group.label}</h2>
              <ol className="entries">
                {group.items.map((item) => (
                  <HistoryEntry key={item.id} item={item} color={pigmentOf(profiles, item.profileId)?.hex} onCopy={() => onCopy(item.finalText)} onDelete={() => onDelete(item.id)} />
                ))}
              </ol>
            </section>
          ))
          : <EmptyHistory searching={!!needle} onStart={onStart} />}
      </div>
    </main>
  );
}
