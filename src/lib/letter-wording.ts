import { LETTER_BODIES, fillWording, letterById, type LetterContext, type LetterId } from "./letters.ts";

/**
 * The wording of the two reminders, as an admin set it on Settings.
 *
 * One copy for the whole system. The 12pm run, a letter an officer sends from
 * Reminder Emails and the preview on Settings all render from it, so changing
 * the first reminder once changes it for every tenant, wherever it is sent.
 *
 * It replaced two other places wording used to live, both of which looked like
 * the answer and were not. The Settings templates were kept in the browser, so
 * the 12pm run never saw them. Edit letter changed one tenant's letter for one
 * bill, which made two hundred tenants two hundred things to keep in step.
 *
 * Saved with its {{placeholders}} still in it. The balance, the date on the
 * letter and the deadline are worked out on the day it goes, so the words are
 * the admin's and the figures are never frozen as typed.
 */

export interface Wording {
  subject: string;
  body: string;
}

export type LetterWording = Record<LetterId, Wording>;

export const LETTER_STAGES: readonly LetterId[] = ["first-reminder", "final-notice"];

/** MES's own letters, for a database nobody has saved wording to yet. */
export const STANDARD_WORDING: LetterWording = {
  "first-reminder": { subject: letterById("first-reminder").subject, body: LETTER_BODIES["first-reminder"] },
  "final-notice": { subject: letterById("final-notice").subject, body: LETTER_BODIES["final-notice"] },
};

/**
 * Words in double braces that get filled in. Anything else would go out as
 * typed. Only the four the 12pm run fills: it has no {{code}} or {{property}}
 * to give, so allowing them would send a letter with a gap in it.
 */
export const FILLED_IN = ["company", "amount", "today", "dueBy"] as const;

const MAX_LENGTH = 20_000;

/**
 * Whether wording may be saved, and if not, why - in words the person can act
 * on. Checked on the server, and on the screen so they hear it before pressing.
 */
export function checkWording(subject: string, body: string): string | null {
  if (subject.trim().length === 0) return "The subject is empty.";
  if (body.trim().length === 0) return "The letter is empty. A letter with no words would reach the client blank.";
  if (subject.length > 300) return "The subject is too long.";
  if (body.length > MAX_LENGTH) return "The letter is too long.";

  const unknown = Array.from((subject + body).matchAll(/\{\{\s*([\w]+)\s*\}\}/g))
    .map((m) => m[1]!)
    .filter((name) => !(FILLED_IN as readonly string[]).includes(name));
  if (unknown.length > 0) {
    return (
      `{{${unknown[0]}}} is not something the system fills in, so it would go to the client as typed. ` +
      `The ones it fills in are: ${FILLED_IN.map((n) => `{{${n}}}`).join(", ")}.`
    );
  }
  return null;
}

/** One letter's wording, filled for one tenant on the day it goes. */
export function renderWording(
  stage: LetterId,
  wording: Wording,
  c: LetterContext,
): { subject: string; body: string } {
  return {
    subject: fillWording(stage, wording.subject, c),
    body: fillWording(stage, wording.body, c),
  };
}

/**
 * Stored wording, read leniently.
 *
 * A letter missing from what is stored, or stored unreadable, is MES's
 * standard one rather than nothing: a tenant must never be sent a blank letter
 * because a setting was half written.
 */
export function wordingFromJson(value: unknown): LetterWording | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const one = (stage: LetterId): Wording => {
    const w = v[stage] as Partial<Wording> | undefined;
    return w && typeof w.subject === "string" && typeof w.body === "string" && checkWording(w.subject, w.body) === null
      ? { subject: w.subject, body: w.body }
      : STANDARD_WORDING[stage];
  };
  return { "first-reminder": one("first-reminder"), "final-notice": one("final-notice") };
}
