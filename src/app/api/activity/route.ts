import { NextResponse } from "next/server";

import { callerCan, callerMaySend, identify } from "@/lib/api-auth";
import { can, type Capability } from "@/lib/auth";
import { serverSupabase } from "@/lib/supabase-server";
import { hideRecipients, ownsTenant, visibleTenantIds } from "@/lib/scope-server";
import {
  callToRow,
  promiseToRow,
  emailToRow,
  callsFromRows,
  promisesFromRows,
  emailsFromRows,
  type CallRow,
  type PromiseRow,
  type EmailRow,
} from "@/lib/activity-db";
import { CAN_SEND_FOR_REAL } from "@/lib/sending";
import type { CallLog, PromiseRecord, SentEmail } from "@/lib/store";

/**
 * The activity log: calls made, promises taken, letters sent.
 *
 * This is the part of the system that cannot be rebuilt. Re-uploading a report
 * restores every balance in it; nothing restores a phone call. Until now it
 * lived in one browser's local storage, which meant it was one cleared cache
 * from gone and invisible to the officer sitting next to them.
 *
 * GET returns the whole log. POST appends one record.
 *
 * Append only, deliberately. There is no PATCH and no DELETE here, matching
 * audit_log in 0002_security.sql: a call logged wrongly is corrected by
 * logging what actually happened next, not by editing the history so that it
 * reads as though the first call never occurred.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const WITH_NAME = "tenants(company_name)";

export async function GET(request: Request) {
  const who = await identify(request);
  if (!who.ok) {
    return NextResponse.json({ ok: false, error: who.error }, { status: who.status });
  }

  let db;
  try {
    db = serverSupabase();
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }

  /*
   * Which tenants this caller may see. Null for everyone but a relationship
   * manager, who gets their own book and nobody else's.
   *
   * This route returns calls, promises, the full body of every letter sent and
   * every fee raised, for every tenant. The database would have refused an RM
   * most of it — can_see_account() is on all four of these tables — but this
   * route holds the service role key, which bypasses every policy, and sent
   * the lot. The screens then showed a manager only their own, which looked
   * right and was not.
   *
   * A failed lookup stops the read rather than falling back to everything.
   */
  const allowed = await visibleTenantIds(db, who.caller);
  if (!allowed.ok) {
    return NextResponse.json({ ok: false, error: allowed.error }, { status: 502 });
  }
  const only = allowed.ids;
  /*
   * The dormitories this caller was given, if an administrator narrowed them
   * (0029). Filtered through the tenant each row belongs to, inside the
   * query, rather than as a list of tenant ids: a dormitory can hold hundreds
   * of tenants, and that many ids in a URL is a request the gateway may
   * refuse. A manager's book is small, so theirs stays a list of ids.
   */
  const dorms = who.caller.access.dorms;
  const withName = dorms === null ? WITH_NAME : "tenants!inner(company_name,property_code)";
  /* Applied in the query rather than after it, so the rows never leave the
     database. Filtering afterwards would still read them, and at MES's size
     would still meet PostgREST's thousand-row ceiling on somebody else's
     tenants before reaching this manager's. */
  /* Typed loosely on purpose. supabase-js builders carry a deep generic and
     a faithful signature here makes the compiler give up with "type
     instantiation is excessively deep"; the shape is proved by the four call
     sites below rather than by the type. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mine = (q: any) => {
    let out = q;
    if (only !== null && who.caller.role === "RM") out = out.in("tenant_id", Array.from(only));
    if (dorms !== null) out = out.in("tenants.property_code", dorms);
    return out;
  };

  /*
   * Read in pages, because PostgREST stops at a thousand rows and says
   * nothing about it.
   *
   * The request succeeds and the array is simply short. read-report.ts learned
   * this the hard way: MES's August export has 3,117 charge lines and the
   * aging board was summing under a third of them, showing the result as the
   * total. Plausible figures, no error, and the only way to notice was to know
   * what the total should have been.
   *
   * The same cliff was here. At 190 tenants this route passes a thousand
   * letters in about two and a half months and a thousand fees in five.
   * Ordered newest first, so what silently disappears is history — and the
   * repeat-defaulter rule counts a tenant's fees out of that history, so it
   * would have quietly stopped firing.
   *
   * The builder is rebuilt per page rather than reused: a supabase-js query
   * can only be awaited once.
   */
  const PAGE = 1000;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const everything = async (build: () => any) => {
    const rows: Record<string, unknown>[] = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await build().range(from, from + PAGE - 1);
      if (error) return { data: rows, error };
      const got = (data ?? []) as Record<string, unknown>[];
      rows.push(...got);
      if (got.length < PAGE) return { data: rows, error: null };
    }
  };

  const [calls, promises, emails, fees] = await Promise.all([
    everything(() => mine(db
      .from("calls")
      .select(
        "id,tenant_id,period,called_at,reached,outcome,promised_amount," +
          `promised_date,next_action_date,aging_bucket,deduction_fail_date,notes,${withName}`,
      )
      .order("called_at", { ascending: false }).order("id", { ascending: true }))),
    everything(() => mine(db
      .from("promises")
      .select(
        `id,tenant_id,amount,promised_for,source,created_at,confirmation_sent_at,${withName}`,
      )
      .order("created_at", { ascending: false }).order("id", { ascending: true }))),
    everything(() => mine(db
      .from("emails_sent")
      .select(
        "id,tenant_id,template_id,template_name,subject,body,recipients," +
          `sent_at,was_simulated,period,billed_on,${withName}`,
      )
      .order("sent_at", { ascending: false }).order("id", { ascending: true }))),
    /*
     * The fees this system has raised, which is not the same question as the
     * fees MES have billed.
     *
     * The late fee screen counted only the Late Payment Fee lines in the
     * uploaded report — that is, what NetSuite carries. A fee raised here on
     * the 16th appears in neither until somebody at MES types it in, so every
     * tenant read as "first time" however many months running the system had
     * charged them. Two consequences, and the second is the worse one: the
     * screen offered to charge the same tenant again the next day, and the
     * repeat-defaulter rule, which fires at three fees, counted zero forever.
     */
    everything(() => mine(db
      .from("late_fees")
      .select(`id,tenant_id,period,amount,raised_at,${withName}`)
      .order("raised_at", { ascending: false }).order("id", { ascending: true }))),
  ]);

  /*
   * The admin trail: uploads, settings, mailbox changes, days run by hand.
   * Only for roles that may read it, and the newest thousand, which is far
   * more than anyone scrolls. Calls, letters, promises and fees are already
   * above and the Activity Log builds its lines from those.
   */
  const audit = can(who.caller.role, "read-audit-log")
    ? await db
        .from("audit_log")
        .select("id,at,actor_name,action,subject")
        .order("at", { ascending: false })
        .limit(1000)
    : { data: [], error: null };

  const failed = [calls, promises, emails, fees].find((r) => r.error);
  if (failed?.error) {
    return NextResponse.json(
      {
        ok: false,
        error: "Could not read the activity log.",
        detail: failed.error.message,
        hint: /column|relation|does not exist/i.test(failed.error.message)
          ? "This database may not have 0012_activity_columns.sql applied yet."
          : null,
      },
      { status: 502 },
    );
  }

  const read = callsFromRows((calls.data ?? []) as unknown as CallRow[]);

  return NextResponse.json({
    ok: true,
    calls: read.calls,
    promises: promisesFromRows((promises.data ?? []) as unknown as PromiseRow[]),
    /* Who each letter went to is an address too. See hideRecipients. */
    emails: hideRecipients(emailsFromRows((emails.data ?? []) as unknown as EmailRow[]), who.caller),
    /*
     * Said out loud rather than left as a shorter list. A call whose outcome
     * this build cannot read is a real call, and a screen that silently showed
     * one fewer would be wrong in the direction nobody checks.
     */
    unreadableCalls: read.unreadable,
    /* A failed read of the trail leaves the rest of the log standing. */
    audit: audit.error
      ? undefined
      : ((audit.data ?? []) as Record<string, unknown>[]).map((a) => ({
          id: `audit-${a.id as number}`,
          at: a.at as string,
          actor: (a.actor_name as string) || "System",
          action: a.action as string,
          subject: a.subject as string,
        })),
    fees: ((fees.data ?? []) as Record<string, unknown>[]).map((f) => ({
      id: f.id as string,
      tenantId: f.tenant_id as string,
      companyName: (f.tenants as { company_name?: string } | null)?.company_name ?? undefined,
      period: f.period as string,
      amount: Number(f.amount),
      raisedAt: f.raised_at as string,
    })),
  });
}

interface Body {
  kind?: "call" | "promise" | "email" | "late-fee";
  record?: unknown;
}

export async function POST(request: Request) {
  const who = await identify(request);
  if (!who.ok) {
    return NextResponse.json({ ok: false, error: who.error }, { status: who.status });
  }

  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json(
      { ok: false, error: "The request body was not readable JSON." },
      { status: 400 },
    );
  }

  /*
   * What this record needs, which the screens have always checked and this
   * route never did.
   *
   * Any signed-in account could POST here: a relationship manager, whose only
   * capability is view-own-tenants, or Management, who are read-only by
   * design and see the whole book. Either could have logged a call, recorded
   * a promise, written a letter into a tenant's history or raised a $100 fee.
   * The screens refused them and the API did not, which makes the permission
   * a matter of which door you came in by.
   *
   * The same capabilities the routes map to, so a role that may not open the
   * Calls screen may not write a call either.
   */
  const NEEDS: Record<string, Capability> = {
    call: "log-calls",
    promise: "record-promises",
    email: "send-reminders",
    "late-fee": "raise-late-fees",
  };
  const needed = body.kind ? NEEDS[body.kind] : undefined;
  /*
   * A promise taken on a call is part of the call. "Agreed to pay" on the
   * Call List writes the call and the promise together, so an officer given
   * Calls but not Payment promises may record the one their own call made,
   * and only that one: a promise from an email reply is the promises task.
   */
  const fromCall =
    body.kind === "promise" && (body.record as { source?: string } | null)?.source === "call";
  const permitted =
    !needed ||
    callerCan(who.caller, needed) ||
    (fromCall && can(who.caller.role, needed) && callerCan(who.caller, "log-calls"));
  /* The role, then the tasks an administrator gave this login (0029). */
  if (!permitted && needed) {
    return NextResponse.json(
      {
        ok: false,
        error: can(who.caller.role, needed)
          ? `Your login has not been given this task. Recording this needs the "${needed}" permission; ask an administrator.`
          : `A ${who.caller.role} may not do that. Recording this needs the ` +
            `"${needed}" permission.`,
      },
      { status: 403 },
    );
  }
  /*
   * A letter is one of two reminders, or a promise confirmation, and an
   * officer may have been given one and not the other: a first reminder
   * marked "sent by hand" by somebody given only the final notice is refused
   * here, whatever the screen offered.
   */
  if (body.kind === "email") {
    const templateId = (body.record as { templateId?: string } | null)?.templateId ?? null;
    if (!callerMaySend(who.caller, templateId)) {
      return NextResponse.json(
        { ok: false, error: "Your login has not been given this letter. Ask an administrator." },
        { status: 403 },
      );
    }
  }

  if (!body.kind || !body.record) {
    return NextResponse.json(
      { ok: false, error: "Send a kind of call, promise or email, and a record." },
      { status: 400 },
    );
  }

  let db;
  try {
    db = serverSupabase();
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }

  /*
   * And that it is their tenant, for a manager.
   *
   * The screens make this hard to get wrong already — scope() narrows the
   * list an officer picks from, and this route narrows what it hands over, so
   * a manager's browser never holds anybody else's tenants to choose. Asked
   * again here because that is the only place it is enforced rather than made
   * inconvenient, and because the id in this request came from the caller.
   */
  const about =
    (body.record as { accountId?: string; tenantId?: string } | null) ?? {};
  const subject = about.accountId ?? about.tenantId ?? "";
  const owns = await ownsTenant(db, who.caller, subject);
  if (!owns.ok) {
    return NextResponse.json({ ok: false, error: owns.error }, { status: 403 });
  }

  let table: string;
  let row: Record<string, unknown>;

  try {
    if (body.kind === "call") {
      table = "calls";
      row = { ...callToRow(body.record as CallLog), created_by: who.caller.userId };
    } else if (body.kind === "promise") {
      table = "promises";
      row = { ...promiseToRow(body.record as PromiseRecord), created_by: who.caller.userId };
    } else if (body.kind === "email") {
      table = "emails_sent";
      /*
       * Whether this was a real send is decided here, from the build's own
       * flag, and never from what the caller claims. A browser that said a dry
       * run was genuine would make the two indistinguishable afterwards, which
       * is the whole reason the column exists.
       */
      /*
       * One exception, and it is not the caller's claim about the mail: a
       * letter an officer marks "sent by hand" has no recipients - there was
       * no address - and went by post or another mailbox. It did reach the
       * tenant, so it is a real letter, and stored as simulated it showed as
       * "not delivered" and never counted as the bill's reminder (24 Oct).
       */
      const e = body.record as SentEmail;
      const byHand =
        Array.isArray(e.to) && e.to.length === 0 && / \(by hand\)$/.test(e.templateName ?? "");
      row = {
        ...emailToRow(e, byHand ? false : !CAN_SEND_FOR_REAL),
        sent_by: who.caller.userId,
      };
    } else if (body.kind === "late-fee") {
      table = "late_fees";
      /*
       * Built here, not taken from the caller.
       *
       * A fee is money on a tenant's account, so the amount, the basis and the
       * month it belongs to are all decided on the server from the rule and
       * the report date. A browser that could name its own figure could charge
       * a tenant anything.
       */
      const fee = body.record as { tenantId?: string; period?: string; amount?: number };
      if (!fee?.tenantId || !fee?.period) {
        return NextResponse.json(
          { ok: false, error: "A late fee needs a client and a period." },
          { status: 400 },
        );
      }
      const amount = Number(fee.amount);
      if (!Number.isFinite(amount) || amount <= 0 || amount > 1000) {
        return NextResponse.json(
          { ok: false, error: "That is not a plausible late fee." },
          { status: 422 },
        );
      }
      row = {
        tenant_id: fee.tenantId,
        period: fee.period,
        basis: "flat",
        rule_value: amount,
        amount,
        raised_by: who.caller.userId,
      };
    } else {
      return NextResponse.json(
        { ok: false, error: `Unknown kind: ${String(body.kind)}` },
        { status: 400 },
      );
    }
  } catch (e) {
    // A record the mapper refuses, such as an outcome it does not know.
    return NextResponse.json(
      { ok: false, error: (e as Error).message },
      { status: 422 },
    );
  }

  /*
   * Upsert on the id the browser generated, so a retry after a dropped
   * connection does not log the same call twice. The officer cannot tell
   * whether the first attempt landed, and asking them to check is asking them
   * to do the thing the system is for.
   */
  /*
   * A late fee conflicts on the tenant and the month, not on a row id.
   *
   * The browser does not generate an id for one, and the guarantee that
   * matters is MES's own: the 16th runs once per tenant per month, and a
   * second attempt must be ignored rather than charge them again. That is the
   * same constraint the scheduled run relies on, so pressing the button after
   * the schedule has already run cannot double charge.
   */
  const conflict = table === "late_fees" ? "tenant_id,period" : "id";
  let { error } = await db
    .from(table)
    .upsert(row, { onConflict: conflict, ignoreDuplicates: table === "late_fees" });

  /*
   * A letter that went out must leave a record, even if its template does not.
   *
   * emails_sent.template_id points at the templates table. An id the database
   * does not hold gets the whole insert rejected, and the send is then a thing
   * that happened with nothing to show for it. That is the wrong way round:
   * the tenant has the email either way, and template_name and body are stored
   * as plain text beside it, so dropping the link costs a join and loses
   * nothing anybody reads.
   *
   * Retried once, only on that constraint, and only for emails. Everything
   * else that fails a foreign key is a record naming a tenant who does not
   * exist, which is not something to paper over.
   */
  let templateLinkDropped = false;
  if (
    error &&
    table === "emails_sent" &&
    /emails_sent_template_id_fkey/.test(error.message)
  ) {
    templateLinkDropped = true;
    ({ error } = await db
      .from(table)
      .upsert({ ...row, template_id: null }, { onConflict: "id" }));
  }

  if (error) {
    const missingTenant = /foreign key|violates/i.test(error.message);
    return NextResponse.json(
      {
        ok: false,
        error: "The database refused this record, so it was not stored.",
        detail: error.message,
        hint: missingTenant
          ? "This client is not in the database yet. Upload the AR report " +
            "first, then log the call again."
          : null,
      },
      { status: 502 },
    );
  }

  return NextResponse.json({
    ok: true,
    kind: body.kind,
    /*
     * Said rather than left silent. The send is stored, so this is not a
     * failure, but a template the database does not hold is worth knowing
     * about: it means the app and the templates table have drifted apart.
     */
    ...(templateLinkDropped
      ? {
          note:
            `The template "${String((body.record as { templateId?: string }).templateId)}" ` +
            "is not in the database, so the letter was stored without a link " +
            "to it. Its name and full text were kept.",
        }
      : {}),
  });
}
