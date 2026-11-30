import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Caller } from "./api-auth.ts";
import { can } from "./auth.ts";
import { seesDorm } from "./access.ts";
import type { Account } from "./types.ts";

/**
 * Narrowing an API response to the book the caller is allowed to see.
 *
 * ---------------------------------------------------------------------------
 * The hole this closes
 *
 * 0002_security.sql puts row level security on all nineteen tables and
 * can_see_account() refuses a relationship manager every row whose rm_key is
 * not theirs. Signed in as Ray, the database hands over three tenants of ten
 * and twenty invoice lines of fifty-nine. That part works, and was verified
 * by signing in as him and asking.
 *
 * The API routes then went round it. They hold the service role key, which
 * bypasses every policy by design — a route has to be able to read a tenant
 * before deciding whether the caller may see it — and none of them narrowed
 * the result afterwards. So /api/dataset sent Ray all ten tenants and the
 * screen hid seven of them with scope(). Hidden in the browser is not the
 * same as not sent: the network tab has the rest.
 *
 * The comment in /api/dataset said as much and left it. This is that comment
 * being made true.
 *
 * ---------------------------------------------------------------------------
 * Only an RM is narrowed
 *
 * The same rule the policies use. CSD, admin, super-admin and management see
 * everything, because their work is the whole book: the aging board sums it,
 * the AR team raise fees across it, and management are sent the industry
 * breakdown. An RM sees their own tenants and nobody else's.
 *
 * A tenant with no manager is seen by no RM. That is 0002's reading of "only
 * their own tenants" and it is the safe one — an unassigned tenant belonging
 * to everybody would mean a manager reading a book they were never given.
 */

/*
 * ---------------------------------------------------------------------------
 * And by dormitory, for anybody an administrator narrowed (0029)
 *
 * The same question asked of a second key. An officer given JPD1 and JPD2 sees
 * the tenants in those two and nobody else, and an RM given one dormitory sees
 * their own tenants in it. Administrators are never narrowed: Caller.access is
 * already full for them, worked out in identify().
 */

export function isNarrowed(caller: Caller): boolean {
  return caller.role === "RM" || caller.access.dorms !== null;
}

/** Whether this caller sees a tenant with this manager, in this dormitory. */
function sees(caller: Caller, rmKey: string | null | undefined, property: string | null | undefined): boolean {
  if (caller.role === "RM" && (!caller.rmKey || rmKey !== caller.rmKey)) return false;
  return seesDorm(caller.role, caller.access, property);
}

/** The tenants this caller may see, or null when they may see all of them. */
export async function visibleTenantIds(
  db: SupabaseClient,
  caller: Caller,
): Promise<{ ok: true; ids: Set<string> | null } | { ok: false; error: string }> {
  if (!isNarrowed(caller)) return { ok: true, ids: null };

  /*
   * An RM with no key is not "an RM who sees everything". The check constraint
   * in 0001 forbids the state, and if it ever occurred, the safe reading is
   * that they have been given no book yet.
   */
  if (caller.role === "RM" && !caller.rmKey) return { ok: true, ids: new Set() };

  /*
   * Read in pages. A manager's book is a few dozen tenants, but a dormitory
   * can be hundreds, and PostgREST stops at a thousand rows without saying so
   * (see the note in activity/route.ts). A short list here would read as
   * tenants this caller may not see.
   */
  const PAGE = 1000;
  const ids = new Set<string>();
  for (let from = 0; ; from += PAGE) {
    /* Typed loosely for the reason activity/route.ts gives: a faithful
       supabase-js builder type is too deep for the compiler here. */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let query: any = db.from("tenants").select("id");
    if (caller.role === "RM") query = query.eq("rm_key", caller.rmKey);
    if (caller.access.dorms !== null) query = query.in("property_code", caller.access.dorms);
    const { data, error } = (await query.order("id").range(from, from + PAGE - 1)) as {
      data: { id: string }[] | null;
      error: { message: string } | null;
    };
    if (error) {
      return {
        ok: false,
        error: `Could not work out which clients this login may see: ${error.message}`,
      };
    }
    for (const r of data ?? []) ids.add(r.id);
    if ((data ?? []).length < PAGE) break;
  }

  return { ok: true, ids };
}

/**
 * The same question asked of an already-loaded report.
 *
 * Accounts carry their manager on `rm`, read back from tenants.rm_key, so this
 * needs no second query. Invoices do not carry it, and are matched on the
 * customer code and property that make up an account id instead — the same
 * pairing tenantId() uses when writing them.
 */
export function narrowReport<
  T extends {
    accounts: Account[];
    invoices: { customerCode?: string; property?: string; companyName: string }[];
  },
>(report: T, caller: Caller): T {
  if (!isNarrowed(caller)) return report;

  const mine = report.accounts.filter((a) =>
    sees(caller, (a as Account & { rm?: string }).rm ?? null, a.property),
  );

  /* Matched on both, because a company renting at two dormitories is two
     accounts and may well have two different managers. Matching on the code
     alone would hand one manager the other's lines. */
  const pairs = new Set(mine.map((a) => `${a.customerCode}|${a.property}`));

  return {
    ...report,
    accounts: mine,
    invoices: report.invoices.filter((i) =>
      pairs.has(`${i.customerCode ?? ""}|${i.property ?? ""}`),
    ),
  };
}

/**
 * The accounts alone, for a route that has no invoices to go with them:
 * What Changed compares two reports' balances.
 */
export function narrowAccounts<A extends Pick<Account, "property"> & { rm?: string | null }>(
  accounts: A[],
  caller: Caller,
): A[] {
  if (!isNarrowed(caller)) return accounts;
  return accounts.filter((a) => sees(caller, a.rm ?? null, a.property));
}

/**
 * Whether this caller may write about this tenant.
 *
 * The screens already make it hard to get wrong: scope() narrows the list an
 * officer picks from, and the API now narrows what it hands over, so a
 * manager's browser never holds another manager's tenants to pick. This is
 * the same question asked once more at the point of writing, because that is
 * the only place it is enforced rather than merely made inconvenient.
 *
 * It costs one query and only for a manager. Everybody else may write about
 * any tenant, which is what their roles already mean.
 */
export async function ownsTenant(
  db: SupabaseClient,
  caller: Caller,
  tenantId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isNarrowed(caller)) return { ok: true };
  if (!tenantId) return { ok: false, error: "No client was named." };

  const { data, error } = await db
    .from("tenants")
    .select("rm_key, property_code")
    .eq("id", tenantId)
    .maybeSingle();

  if (error) {
    return { ok: false, error: `Could not check that client: ${error.message}` };
  }
  /*
   * A tenant that does not exist and one belonging to somebody else get the
   * same answer. The difference is only useful to somebody guessing which
   * tenant ids are real. "Somebody else" is another manager's tenant, or one
   * in a dormitory this caller was not given.
   */
  if (!data || !sees(caller, data.rm_key as string | null, data.property_code as string | null)) {
    return { ok: false, error: "That client is not on your list." };
  }
  return { ok: true };
}

/**
 * ownsTenant() for many tenants at once, for a route that writes to several:
 * the letters in one send. One query, and every id checked, so a batch with
 * one tenant from the wrong dormitory is refused before anything goes.
 */
export async function ownsTenants(
  db: SupabaseClient,
  caller: Caller,
  tenantIds: readonly string[],
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isNarrowed(caller)) return { ok: true };
  const visible = await visibleTenantIds(db, caller);
  if (!visible.ok) return visible;
  const outside = tenantIds.filter((id) => !visible.ids?.has(id));
  if (outside.length > 0) {
    return {
      ok: false,
      error:
        outside.length === 1
          ? "One of these clients is not on your list, so nothing was sent."
          : `${outside.length} of these clients are not on your list, so nothing was sent.`,
    };
  }
  return { ok: true };
}

/* --------------------------------------------- tenant email addresses ---- */

/** What an address is replaced with for a role that may not read it. */
export const HIDDEN_ADDRESS = "address hidden";

/**
 * Whether this caller may read tenants' email addresses.
 *
 * Addresses are personal data under the PDPA. The permission table gives them
 * to CSD, admin and super admin - who send the letters - and not to a
 * relationship manager or to Management. Checked 14 October: the screens
 * respected that, but /api/dataset and /api/activity hold the service role
 * key, which bypasses every database policy, and sent every address to every
 * signed-in role anyway. Hidden on screen is not the same as not sent.
 */
export function mayReadAddresses(caller: Caller): boolean {
  return can(caller.role, "view-tenant-emails");
}

/**
 * The report with every address replaced, for a caller who may not read them.
 *
 * Replaced rather than removed, so "has an address" still reads true: an RM's
 * Call List still knows which of their tenants can be written to, without
 * holding the address itself.
 */
export function hideAddresses<T extends { accounts: Account[] }>(report: T, caller: Caller): T {
  if (mayReadAddresses(caller)) return report;
  return {
    ...report,
    accounts: report.accounts.map((a) => ({
      ...a,
      emails: a.emails.map(() => HIDDEN_ADDRESS),
    })),
  };
}

/** The same, for the recipients of letters already sent. */
export function hideRecipients<T extends { to: string[] }>(letters: T[], caller: Caller): T[] {
  if (mayReadAddresses(caller)) return letters;
  return letters.map((l) => ({ ...l, to: l.to.map(() => HIDDEN_ADDRESS) }));
}
