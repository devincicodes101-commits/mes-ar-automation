import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { LetterId } from "./letters.ts";
import { STANDARD_WORDING, wordingFromJson, type LetterWording, type Wording } from "./letter-wording.ts";

/**
 * The reminder wording, as the database holds it.
 *
 * Same table and same shape of read as the reminder days (reminder-window.ts),
 * for the same reason: the run and the Settings screen read one place, so the
 * screen can never show wording the run does not send.
 */

const KEY = "letter_wording";

export interface StoredWording {
  wording: LetterWording;
  /** "default": nothing saved yet, so MES's standard letters are in use. */
  source: "database" | "default";
  updatedAt: string | null;
  /** Set when the read failed for a reason other than the table being absent. */
  problem: string | null;
}

/**
 * Never throws, and never returns nothing.
 *
 * A failed read sends MES's standard letters rather than stopping the run. A
 * missing setting must not be the reason a tenant is not chased; the problem
 * is returned so the run's notes can say so.
 */
export async function readLetterWording(db: SupabaseClient): Promise<StoredWording> {
  const r = await db
    .from("app_settings")
    .select("value, updated_at")
    .eq("key", KEY)
    .maybeSingle();

  if (r.error) {
    const absent = /does not exist|schema cache/i.test(r.error.message);
    return { wording: STANDARD_WORDING, source: "default", updatedAt: null, problem: absent ? null : r.error.message };
  }

  const parsed = r.data ? wordingFromJson((r.data as { value: unknown }).value) : null;
  if (!parsed) return { wording: STANDARD_WORDING, source: "default", updatedAt: null, problem: null };

  return {
    wording: parsed,
    source: "database",
    updatedAt: (r.data as { updated_at: string | null }).updated_at ?? null,
    problem: null,
  };
}

/** Saves one letter's wording, keeping the other as it was. */
export async function writeLetterWording(
  db: SupabaseClient,
  stage: LetterId,
  next: Wording,
  actor: { userId: string; name: string },
): Promise<{ ok: true; wording: LetterWording } | { ok: false; error: string }> {
  const current = await readLetterWording(db);
  if (current.problem) return { ok: false, error: current.problem };
  const wording: LetterWording = { ...current.wording, [stage]: { subject: next.subject, body: next.body } };

  const w = await db.from("app_settings").upsert(
    { key: KEY, value: wording, updated_by: actor.userId, updated_at: new Date().toISOString() },
    { onConflict: "key" },
  );
  if (w.error) {
    return {
      ok: false,
      error: /does not exist|schema cache/i.test(w.error.message)
        ? "This database does not have 0022_reminder_window.sql applied yet, so the wording has nowhere to go."
        : w.error.message,
    };
  }

  /* It changes what every tenant is told about money, so it is recorded. */
  await db.from("audit_log").insert({
    actor: actor.userId,
    actor_name: actor.name,
    action: "settings.letter_wording",
    subject: stage === "final-notice" ? "Final notice wording" : "First reminder wording",
    meta: { stage, subject: next.subject },
  });

  return { ok: true, wording };
}
