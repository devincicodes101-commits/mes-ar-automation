/**
 * Where a client with no email address stands on the Manual send list.
 *
 * MES, 19 December: every client the system has no address for is listed;
 * an officer opens one, types the address, sends the letter, and the client
 * leaves the list for Sent, where the letter is filed under Manual send.
 *
 * "Leaves" has to end somewhere, or a client sent the first reminder by hand
 * would never be written the final notice. So a client is done once every
 * open bill has had a letter, and comes back when another one is needed:
 *
 *   - a new bill arrives, which no letter has covered yet; or
 *   - a bill that has had only the first reminder reaches its final notice
 *     day (Settings), the same day the 12pm run would send it to a client
 *     with an address.
 *
 * Any reminder that really went counts, whoever sent it: by hand from here,
 * marked as sent from Outlook, or by the 12pm run before the address was lost.
 */
import {
  letterCovers,
  reminderDatesFor,
  type BillRun,
  type ReminderStage,
  type ReminderWindow,
  type SentLetter,
} from "./reminder-timing.ts";

export interface ManualSendState {
  /** Every open bill has had the letter it needs. Shown in Sent, not here. */
  done: boolean;
  /** The letter to write next. */
  stage: ReminderStage;
  /** Its day has come (Settings). False: listed, but not due yet. */
  due: boolean;
  /** For "not due yet": the day the first reminder falls due. */
  dueOn: string | null;
  /** The newest letter that covered these bills, for "sent on". */
  lastSentAt: string | null;
}

const dayOf = (iso: string) => iso.slice(0, 10);

export function manualSendState(
  bills: readonly BillRun[],
  /** This client's letters only, really sent. See sentReminders. */
  sent: readonly SentLetter[],
  today: string,
  window: ReminderWindow,
  /** The billing month now, YYYY-MM-01, for a client with no dated bills. */
  period: string,
): ManualSendState {
  const lastSentAt =
    sent.map((s) => s.sentAt).sort().reverse()[0] ?? null;

  /* No dated bill to go by (an old balances-only report): done once any
     reminder has gone this billing month. */
  if (bills.length === 0) {
    const thisMonth = sent.some((s) => dayOf(s.sentAt) >= period);
    return { done: thisMonth, stage: "first-reminder", due: true, dueOn: null, lastSentAt };
  }

  let needFinal = false;
  let needFirst = false;
  let anyDue = false;
  let firstDueOn: string | null = null;

  for (const b of bills) {
    const about = sent.filter((s) => letterCovers(s, b.billedOn));
    if (about.some((s) => s.stage === "final-notice")) continue;

    const dates = reminderDatesFor(b.billedOn, window);
    const firsts = about.filter((s) => s.stage === "first-reminder").map((s) => dayOf(s.sentAt)).sort();

    if (firsts.length > 0) {
      /* Had the first reminder: needed again only once the final notice's day
         has come, and only if the first went before that day. A first
         reminder sent for a bill already past it was the officer's choice of
         letter, and is not undone the next morning. */
      const lastFirst = firsts[firsts.length - 1]!;
      if (dates && today >= dates.final && lastFirst < dates.final) {
        needFinal = true;
        anyDue = true;
      }
      continue;
    }

    /* Never written to about this bill. */
    if (dates && today >= dates.final) {
      needFinal = true;
      anyDue = true;
    } else {
      needFirst = true;
      if (!dates || today >= dates.first) anyDue = true;
      else if (firstDueOn === null || dates.first < firstDueOn) firstDueOn = dates.first;
    }
  }

  if (!needFinal && !needFirst) {
    return { done: true, stage: "first-reminder", due: false, dueOn: null, lastSentAt };
  }
  return {
    done: false,
    stage: needFinal ? "final-notice" : "first-reminder",
    due: anyDue,
    dueOn: anyDue ? null : firstDueOn,
    lastSentAt,
  };
}

/** A letter sent from the Manual send list, or marked as sent from Outlook. */
export function isManualSend(e: { templateName?: string | null }): boolean {
  return / \(by hand\)$/.test(e.templateName ?? "");
}
