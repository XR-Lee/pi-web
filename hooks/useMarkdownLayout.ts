"use client";

import { useSyncExternalStore } from "react";

/** Reading preferences for Markdown blocks, toggled from any block and shared by all (per browser). */
export type MarkdownLayoutKey = "codeWrap" | "tableFit";

const STORAGE_KEYS: Record<MarkdownLayoutKey, string> = {
  codeWrap: "pi-markdown-code-wrap",
  tableFit: "pi-markdown-table-fit",
};
// CSS keys the layout on these <html> attributes, so remounted blocks need no state.
const ATTRIBUTES: Record<MarkdownLayoutKey, string> = {
  codeWrap: "data-code-wrap",
  tableFit: "data-table-fit",
};

const values: Partial<Record<MarkdownLayoutKey, boolean>> = {};
const listeners = new Set<() => void>();

function read(key: MarkdownLayoutKey): boolean {
  if (typeof window === "undefined") return false;
  if (values[key] === undefined) {
    try { values[key] = window.localStorage.getItem(STORAGE_KEYS[key]) === "1"; } catch { values[key] = false; }
    document.documentElement.toggleAttribute(ATTRIBUTES[key], values[key]);
  }
  return values[key]!;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function toggle(key: MarkdownLayoutKey): void {
  const next = !read(key);
  values[key] = next;
  document.documentElement.toggleAttribute(ATTRIBUTES[key], next);
  try { window.localStorage.setItem(STORAGE_KEYS[key], next ? "1" : "0"); } catch { /* best effort */ }
  listeners.forEach((listener) => listener());
}

export function useMarkdownLayout(key: MarkdownLayoutKey): [boolean, () => void] {
  const value = useSyncExternalStore(subscribe, () => read(key), () => false);
  return [value, () => toggle(key)];
}
