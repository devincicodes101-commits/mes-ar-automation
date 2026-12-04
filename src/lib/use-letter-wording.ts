"use client";

import { useEffect, useState } from "react";

import type { LetterId } from "./letters";
import { STANDARD_WORDING, type LetterWording, type Wording } from "./letter-wording";

/**
 * The reminder wording as the 12pm run will send it.
 *
 * Read from the server, never from the browser: the Settings templates once
 * lived in localStorage, and changing them changed nothing the run sent.
 */

export async function authHeader(): Promise<Record<string, string>> {
  try {
    const { supabase } = await import("./supabase");
    const token = (await supabase?.auth.getSession())?.data.session?.access_token;
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

export interface LetterWordingState {
  wording: LetterWording;
  /** "default" means nothing is saved yet and MES's standard letters are in use. */
  source: "database" | "default" | "loading";
  updatedAt: string | null;
  error: string | null;
  save: (stage: LetterId, next: Wording) => Promise<{ ok: true } | { ok: false; error: string }>;
}

/* One copy for the whole app, loaded once, as with the reminder days: until it
   arrives `source` says "loading", so no screen sends the standard letter
   while the saved one is still on its way. */
type Held = Omit<LetterWordingState, "save">;

let held: Held = { wording: STANDARD_WORDING, source: "loading", updatedAt: null, error: null };
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function set(next: Partial<Held>) {
  held = { ...held, ...next };
  listeners.forEach((l) => l());
}

function load(): Promise<void> {
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const r = await fetch("/api/settings/wording", { headers: await authHeader() });
      const j = await r.json();
      if (!j.ok) {
        set({ error: j.error ?? `The server said ${r.status}.`, source: "default" });
        return;
      }
      set({ wording: j.wording, source: j.source, updatedAt: j.updatedAt ?? null, error: j.problem ?? null });
    } catch (e) {
      set({ error: (e as Error).message, source: "default" });
      /* A failed read may be retried by the next screen that asks. */
      inflight = null;
    }
  })();
  return inflight;
}

async function save(stage: LetterId, next: Wording): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const r = await fetch("/api/settings/wording", {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...(await authHeader()) },
      body: JSON.stringify({ stage, ...next }),
    });
    const j = await r.json();
    if (!j.ok) return { ok: false as const, error: j.error ?? `The server said ${r.status}.` };
    set({ wording: j.wording, source: "database", updatedAt: new Date().toISOString(), error: null });
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, error: (e as Error).message };
  }
}

export function useLetterWording(): LetterWordingState {
  const [state, setState] = useState<Held>(held);

  useEffect(() => {
    const l = () => setState(held);
    listeners.add(l);
    l();
    void load();
    return () => {
      listeners.delete(l);
    };
  }, []);

  return { ...state, save };
}
