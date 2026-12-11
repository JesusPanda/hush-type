import type { CSSProperties } from "react";
import { pigmentFor, type DictationProfile, type HistoryItem } from "../types";

export type SaveState = "idle" | "saving" | "saved" | "error";
export type UpdateStatus = "idle" | "checking" | "installing" | "installed" | "error";

export const isMac = navigator.platform.includes("Mac");

export const formatShortcut = (shortcut: string) =>
  shortcut
    .replace("CommandOrControl", isMac ? "⌘" : "Ctrl")
    .replaceAll("+", " + ");

export const keyLabel = (key: string) => ({
  CommandOrControl: isMac ? "⌘" : "Ctrl",
  Shift: isMac ? "⇧" : "Shift",
  Alt: isMac ? "⌥" : "Alt",
  Escape: "Esc",
  Space: "Space",
})[key] ?? key;

export const normalizeHistory = (item: HistoryItem): HistoryItem => ({
  ...item,
  profileId: item.profileId || item.mode || "legacy",
  profileName: item.profileName || (item.mode === "polish" ? "Polish my words" : "Raw dictation"),
  usedCleanup: item.profileId ? item.usedCleanup : item.mode === "polish",
});

export const countWords = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

/** Sets the mode's pigment as a CSS variable for everything inside. */
export const pig = (hex: string) => ({ "--pig": hex }) as CSSProperties;

export const pigmentOf = (profiles: DictationProfile[], id: string) => {
  const index = profiles.findIndex((item) => item.id === id);
  return index < 0 ? undefined : pigmentFor(profiles[index], index);
};

/** Keeps the newest words of a live transcript, trimmed at a word boundary. */
const LIVE_TEXT_LIMIT = 160;
export const liveTail = (text: string) => {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= LIVE_TEXT_LIMIT) return { text: clean, clipped: false };
  const slice = clean.slice(-LIVE_TEXT_LIMIT);
  const space = slice.indexOf(" ");
  return { text: `…${space > 0 && space < 24 ? slice.slice(space + 1) : slice}`, clipped: true };
};

export const clockTime = (timestamp: number) =>
  new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(timestamp);

export const shortTime = (timestamp: number) =>
  new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(timestamp);

export const fileStamp = (timestamp: number) => {
  const d = new Date(timestamp);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
};

export const dayLabel = (timestamp: number) => {
  const day = new Date(timestamp).toDateString();
  const now = new Date();
  if (day === now.toDateString()) return "Today";
  if (day === new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString()) return "Yesterday";
  return new Intl.DateTimeFormat(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: new Date(timestamp).getFullYear() === now.getFullYear() ? undefined : "numeric",
  }).format(timestamp);
};

export const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export const reduceMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export const jumpTo = (id: string) =>
  document.getElementById(id)?.scrollIntoView({ behavior: reduceMotion() ? "auto" : "smooth", block: "start" });

export const formatDuration = (ms: number) =>
  ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms % 1000 ? 1 : 0)} s`;
