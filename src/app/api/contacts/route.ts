import { NextResponse } from "next/server";

import { callerCan, identify, mayUpload, uploadRefusal } from "@/lib/api-auth";
import { newestReport } from "@/lib/read-report";
import { isNarrowed, mayReadAddresses, narrowReport } from "@/lib/scope-server";
import { serverSupabase } from "@/lib/supabase-server";
import { contactRows } from "@/lib/to-database";
import { badAddresses, cleanAddresses, MOST_ADDRESSES } from "@/lib/contact-address";

/**
 * Saves a contact list on its own, without an AR report.
 *
 * Addresses used to reach the database only inside import_ar_report, so a
 * contact list uploaded by itself was read, shown, and stored nowhere - and
 * the Send By Hand screen tells officers to do exactly that with the filled-in
 * exception list.
 *
 * Same rules as an address arriving with a report: one row per address,
 * lower-cased, keyed on (customer_code, email). Added, never removed, so a
 * partial list cannot wipe the addresses it leaves out. No upload row is
 * written: an upload is a report, and the newest upload's verdict is what the
 * 12pm run reads, so a contact list must not become "the newest upload".
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Incoming = { customerCode?: unknown; companyName?: unknown; emails?: unknown };

export async function POST(request: Request) {
  const who = await identify(request);
  if (!who.ok) {
    return NextResponse.json({ ok: false, error: who.error }, { status: who.status });
  }
  if (!mayUpload(who.caller)) {
    return NextResponse.json(
      { ok: false, error: uploadRefusal(who.caller, "Your role cannot upload contact lists.") },
      { status: 403 },
    );
  }

  let body: { contacts?: unknown; fileName?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "The request was not JSON." }, { status: 400 });
  }
  if (!Array.isArray(body.contacts)) {
    return NextResponse.json({ ok: false, error: "No contact list was sent." }, { status: 400 });
  }

  /* Only well-formed entries; a malformed one is skipped rather than guessed. */
  const contacts = (body.contacts as Incoming[])
    .filter(
      (c) =>
        typeof c?.customerCode === "string" &&
        c.customerCode.trim() !== "" &&
        Array.isArray(c.emails),
    )
    .map((c) => ({
      customerCode: String(c.customerCode).trim(),
      companyName: typeof c.companyName === "string" ? c.companyName : "",
      emails: (c.emails as unknown[]).filter((e): e is string => typeof e === "string"),
    }));

  const rows = contactRows(contacts);
  if (rows.length === 0) {
    return NextResponse.json(
      { ok: false, error: "The contact list has no email addresses in it." },
      { status: 400 },
    );
  }

  let db;
  try {
    db = serverSupabase();
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }

  /* Chunked: a whole contact list is a few hundred rows, and PostgREST has a
     request size to respect. */
  const CHUNK = 500;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const w = await db
      .from("contacts")
      .upsert(rows.slice(i, i + CHUNK), { onConflict: "customer_code,email" });
    if (w.error) {
      return NextResponse.json(
        {
          ok: false,
          error:
            i === 0
              ? `The addresses were not saved: ${w.error.message}`
              : `Only the first ${i} addresses were saved: ${w.error.message}`,
        },
        { status: 502 },
      );
    }
  }

  const companies = new Set(rows.map((r) => r.customer_code)).size;
  const fileName = typeof body.fileName === "string" ? body.fileName.slice(0, 200) : null;

  /* Said in the one place nobody can edit afterwards: these addresses decide
     who receives letters about money. */
  await db.from("audit_log").insert({
    actor: who.caller.userId,
    actor_name: who.caller.email ?? who.caller.role,
    action: "contacts.upload",
    subject: fileName ?? "contact list",
    meta: { addresses: rows.length, companies },
  });

  return NextResponse.json({ ok: true, addresses: rows.length, companies });
}

/* ------------------------------------------------- Client Contacts (Dec) */

/** A stored address, as Client Contacts lists it. */
interface StoredContact {
  customerCode: string;
  companyName: string;
  emails: string[];
  /** When the newest of its addresses was saved. */
  savedAt: string | null;
}

type Db = ReturnType<typeof serverSupabase>;

async function storedRows(db: Db) {
  const rows: { customer_code: string; company_name: string; email: string; created_at: string | null }[] = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const r = await db
      .from("contacts")
      .select("customer_code,company_name,email,created_at")
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (r.error) return { rows, error: r.error.message };
    rows.push(...((r.data ?? []) as typeof rows));
    if ((r.data ?? []).length < PAGE) return { rows, error: null };
  }
}

/**
 * Every address on record, one entry per client code.
 *
 * MES asked on 3 December 2026 to see what the system holds - which client
 * has which address - rather than find out from a letter that went to the
 * wrong place. Read from contacts, the same table the 12pm run reads, so what
 * this lists is what the letters go to.
 *
 * Addresses are personal data, so only a role that may read them gets them
 * (CSD, admin, super admin). A login narrowed to some dormitories gets only
 * the clients of those dormitories in the newest report; an address for a
 * client not in the report has no dormitory to check, so it is not theirs.
 */
export async function GET(request: Request) {
  const who = await identify(request);
  if (!who.ok) {
    return NextResponse.json({ ok: false, error: who.error }, { status: who.status });
  }
  if (!mayReadAddresses(who.caller)) {
    return NextResponse.json(
      { ok: false, error: "Your role cannot see client email addresses." },
      { status: 403 },
    );
  }

  let db;
  try {
    db = serverSupabase();
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }

  const read = await storedRows(db);
  if (read.error) {
    return NextResponse.json(
      { ok: false, error: `The addresses could not be read: ${read.error}` },
      { status: 502 },
    );
  }

  let rows = read.rows;
  if (isNarrowed(who.caller)) {
    const newest = await newestReport(db);
    if (!newest.ok) {
      return NextResponse.json({ ok: false, error: newest.error }, { status: 502 });
    }
    const theirs = new Set(
      newest.report ? narrowReport(newest.report, who.caller).accounts.map((a) => a.customerCode) : [],
    );
    rows = rows.filter((r) => theirs.has(r.customer_code));
  }

  const byCode = new Map<string, StoredContact>();
  for (const r of rows) {
    const c = byCode.get(r.customer_code) ?? {
      customerCode: r.customer_code,
      companyName: r.company_name,
      emails: [],
      savedAt: null,
    };
    if (!c.emails.includes(r.email)) c.emails.push(r.email);
    if (r.created_at && (!c.savedAt || r.created_at > c.savedAt)) c.savedAt = r.created_at;
    byCode.set(r.customer_code, c);
  }

  return NextResponse.json({
    ok: true,
    contacts: Array.from(byCode.values()),
    addresses: rows.length,
    /* The screen offers Edit only where the route would accept it. */
    mayEdit: callerCan(who.caller, "edit-tenant-emails"),
  });
}

/**
 * Replaces one client's addresses: the ones given are kept or added, the rest
 * of that client's are removed.
 *
 * Administrators only (edit-tenant-emails). Unlike a contact list upload,
 * which only ever adds, this can take an address away, because "their email
 * changed" means the old one must stop receiving letters. An empty list is
 * allowed: the client then has no address and their letters go to Manual send.
 *
 * Added before removed, so a failure part way leaves an extra address rather
 * than none. Written to the audit log with what it was and what it became.
 */
export async function PUT(request: Request) {
  const who = await identify(request);
  if (!who.ok) {
    return NextResponse.json({ ok: false, error: who.error }, { status: who.status });
  }
  if (!callerCan(who.caller, "edit-tenant-emails")) {
    return NextResponse.json(
      { ok: false, error: "Only an administrator can change a client's email address." },
      { status: 403 },
    );
  }

  let body: { customerCode?: unknown; companyName?: unknown; emails?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "The request was not JSON." }, { status: 400 });
  }

  const code = typeof body.customerCode === "string" ? body.customerCode.trim() : "";
  if (code === "" || code.length > 64) {
    return NextResponse.json({ ok: false, error: "No client code was sent." }, { status: 400 });
  }
  if (!Array.isArray(body.emails) || body.emails.some((e) => typeof e !== "string")) {
    return NextResponse.json({ ok: false, error: "No list of addresses was sent." }, { status: 400 });
  }
  const emails = cleanAddresses(body.emails as string[]);
  const bad = badAddresses(emails);
  if (bad.length > 0) {
    return NextResponse.json(
      { ok: false, error: `${bad.map((e) => `"${e}"`).join(", ")} ${bad.length === 1 ? "is not an email address" : "are not email addresses"}.` },
      { status: 400 },
    );
  }
  if (emails.length > MOST_ADDRESSES) {
    return NextResponse.json(
      { ok: false, error: `At most ${MOST_ADDRESSES} addresses for one client.` },
      { status: 400 },
    );
  }

  let db;
  try {
    db = serverSupabase();
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }

  const before = await db.from("contacts").select("id,company_name,email").eq("customer_code", code);
  if (before.error) {
    return NextResponse.json(
      { ok: false, error: `The client's addresses could not be read: ${before.error.message}` },
      { status: 502 },
    );
  }
  const had = (before.data ?? []) as { id: string; company_name: string; email: string }[];
  const companyName =
    (typeof body.companyName === "string" && body.companyName.trim()) || had[0]?.company_name || code;

  const added = emails.filter((e) => !had.some((h) => h.email === e));
  const removed = had.filter((h) => !emails.includes(h.email));

  if (added.length > 0) {
    const w = await db
      .from("contacts")
      .upsert(
        added.map((email) => ({ customer_code: code, company_name: companyName, email })),
        { onConflict: "customer_code,email" },
      );
    if (w.error) {
      return NextResponse.json(
        { ok: false, error: `Nothing was changed: ${w.error.message}` },
        { status: 502 },
      );
    }
  }
  if (removed.length > 0) {
    const d = await db.from("contacts").delete().in("id", removed.map((r) => r.id));
    if (d.error) {
      return NextResponse.json(
        {
          ok: false,
          error:
            (added.length > 0 ? "The new address was saved, but the old one is still there: " : "The address was not removed: ") +
            d.error.message,
        },
        { status: 502 },
      );
    }
  }

  if (added.length + removed.length > 0) {
    await db.from("audit_log").insert({
      actor: who.caller.userId,
      actor_name: who.caller.email ?? who.caller.role,
      action: "contacts.edit",
      subject: `${code} ${companyName}`,
      meta: {
        code,
        company: companyName,
        before: had.map((h) => h.email),
        after: emails,
      },
    });
  }

  return NextResponse.json({
    ok: true,
    customerCode: code,
    emails,
    added: added.length,
    removed: removed.length,
  });
}
