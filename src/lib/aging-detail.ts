import * as XLSX from "xlsx";
import type { Account, Invoice, PropertyCode } from "./types";
import { bucketForAge, bucketForBillingAge, bucketLabel, bucketLabelForAge } from "./data.ts";
import type { BucketKey } from "./types.ts";
import { isOneFm, revenueType } from "./revenue-rules.ts";
/* round2 lives in money.ts and is re-exported here, where most callers
   have always imported it from. */
import { round2, round6 } from "./money.ts";
export { round2 };

/**
 * Custom A/R Aging Detail - With Description.
 *
 * This is the export MES settled on in September, and it replaces the pair of
 * files the app was built against. Three things make it a different shape
 * rather than a new version of the old one:
 *
 *   1. There is no per dormitory summary tab. The old AR Report carried one
 *      tab per dormitory with the five aging buckets already added up. This
 *      file has invoice lines only, so the buckets have to be built here.
 *   2. There is no Status column, so Live/Terminated cannot come from this
 *      file at all. It comes from the contact list, or it is unknown.
 *   3. There is a Categories column. MES tag every line with what it is for,
 *      which until now had to be guessed from the description text.
 *
 * The header sits at row 7 rather than row 1, with the entity, the report
 * title and the as-of date above it, and a note MES typed into G2:I2
 * explaining how to spot a 1FM line. All of that is read rather than skipped.
 */

/* ------------------------------------------------------------------ types */

export interface ParseProblem {
  sheet: string;
  row: number | null;
  message: string;
  severity: "error" | "warning";
}

export interface DetailInvoice extends Omit<Invoice, "id"> {
  /** MES's own Categories value, or "" where the cell was blank. */
  category: string;
  /** Which dormitory the invoice belongs to, from its document number. */
  property: PropertyCode;
  customerCode: string;
}

/**
 * A charge line left out because a date it must carry is missing.
 *
 * MES, 18 December 2026: they blanked one line's Due Date to see what the
 * system would do, and it counted the line anyway - 7,740.34 owed, the same
 * as before the edit, with nothing on screen to say a date had gone. A line
 * with no billing date cannot be placed in the chase, and one with no due date
 * cannot be judged late, so neither can honestly sit in a total that letters
 * and late fees are built from.
 *
 * So it is held out of every figure, and named, so somebody fixes the date and
 * uploads the report again. Every real export MES have sent - some sixteen
 * thousand lines across eight files, credit notes included - dates every
 * line, so this only ever catches a damaged or hand-edited file.
 */
export interface HeldLine {
  sheet: string;
  /** The spreadsheet row, counted from 1 as Excel shows it. */
  row: number;
  customerCode: string;
  companyName: string;
  property: PropertyCode;
  transactionType: string;
  documentNumber: string;
  description: string;
  amount: number;
  /** The columns that were blank or could not be read as a date. */
  missing: ("Date" | "Due Date")[];
}

export interface ParsedAgingDetail {
  kind: "ar-aging-detail";
  /** From "As of 17 August 2026" in column A. The pivot for everything. */
  asOf: string | null;
  /** The last segment of "Consol : ... : KT Mesdorm Pte Ltd". */
  entity: string | null;
  sheets: string[];
  invoices: DetailInvoice[];
  accounts: Account[];
  /** MES's own "Total - DORM-x" lines, kept so ours can be checked against them. */
  subtotals: { customerCode: string; companyName: string; total: number }[];
  /** Lines left out of every figure because a date is missing. See HeldLine. */
  held: HeldLine[];
  problems: ParseProblem[];
}

/* -------------------------------------------------------------- utilities */

const PROPERTY_NAMES: Record<PropertyCode, string> = {
  JPD1: "Jurong Penjuru Dormitory 1",
  JPD2: "Jurong Penjuru Dormitory 2",
  BSD: "Blue Stars Dormitory",
  LEO: "The Leo",
};

const clean = (s: unknown) => String(s ?? "").trim();
const norm = (s: unknown) =>
  clean(s).replace(/\s+/g, " ").replace(/\.$/, "").toUpperCase();

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * Calendar dates, never instants. Reading a spreadsheet date through
 * toISOString() shifts it a day west of the date line, and Singapore is
 * UTC+8, so every due date would move and invoices would change bucket.
 */
function excelDate(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) {
    return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
  }
  if (typeof v === "number") {
    const d = XLSX.SSF.parse_date_code(v);
    return d ? `${d.y}-${pad(d.m)}-${pad(d.d)}` : null;
  }
  const parsed = new Date(clean(v));
  if (Number.isNaN(parsed.getTime())) return null;
  return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}`;
}

/** Whole days between two calendar dates, for reporting a disagreement. */
function diffDays(from: string, to: string): number {
  const a = /^(\d{4})-(\d{2})-(\d{2})$/.exec(from);
  const b = /^(\d{4})-(\d{2})-(\d{2})$/.exec(to);
  if (!a || !b) return 0;
  const at = new Date(Number(a[1]), Number(a[2]) - 1, Number(a[3]), 12).getTime();
  const bt = new Date(Number(b[1]), Number(b[2]) - 1, Number(b[3]), 12).getTime();
  return Math.round((bt - at) / 86400000);
}

/** Calendar arithmetic, at local noon, for the same reason excelDate is. */
function addDays(iso: string, days: number): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * A currency symbol in front of the amount.
 *
 * MES's own export mixes the two styles inside one file: most lines write
 * "  650.00 " and a few write "S$650.00", with credit memos as "-S$500.00".
 * Refusing the second kind cost real money on the DUMMY BALANCES upload - a
 * whole customer's credit note of -609.00 vanished, and 1,300.00 went missing
 * from another. Dropping a credit is the dangerous direction: it makes a
 * customer look like they owe more than they do.
 */
const SYMBOL = /^(?:SGD|S\$|US\$|\$)/i;

function money(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return 0;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  let s = clean(v).replace(/[,\s]/g, "");
  if (s === "" || s === "-" || s === "–") return 0;

  let sign = 1;
  // Accounting style negatives: (123.45)
  const paren = /^\((.*)\)$/.exec(s);
  if (paren) {
    sign = -1;
    s = paren[1];
  }

  // The minus sits on either side of the symbol depending on who exported
  // the sheet, so both orders are unwound: "-S$45.00" and "S$-45.00".
  s = s.replace(SYMBOL, "");
  if (/^[-–]/.test(s)) {
    sign = -sign;
    s = s.slice(1).replace(SYMBOL, "");
  }

  // A symbol with nothing after it is not zero, it is unreadable.
  if (s === "") return null;

  const n = Number(s);
  return Number.isFinite(n) ? sign * n : null;
}

/*
 * Any prefix, not only DORM.
 *
 * MES's September Custom A/R Aging Detail carries LIVON-, SOPHIA-, LT- and
 * MINI- customers beside the DORM- ones: other properties under the same
 * entity. The pattern only knew DORM, so those customers were not refused or
 * reported - their headings simply did not look like headings, and every
 * charge under them was dropped with nothing on screen to say so.
 */
/*
 * And spaces around the hyphen. The same export writes LIVON-415 on one
 * customer and "LIVON - 625" on the next. Five customers and 14,977.69 were
 * skipped as rows outside any block until this allowed it.
 */
const CUSTOMER_CODE = "[A-Z][A-Z0-9]*\\s*-\\s*\\d+";

/*
 * The code exactly as MES wrote it, spaces included - only runs of spaces
 * collapsed and the case made upper.
 *
 * This first removed the spaces, on the theory that "LIVON - 625" and
 * "LIVON-625" were one customer written two ways. In MES's September export
 * they are two people: ALYZA OSAMI FEBRIANA under "LIVON - 625" and CHERKASOV
 * IVAN under "LIVON-625". Removing the spaces merged them into one account,
 * named after Cherkasov, owing both balances - which is a letter to the wrong
 * person for somebody else's debt. The subtotal check could not see it,
 * because no money went missing; it was simply under the wrong name.
 *
 * Kept as written, they stay two customers. The contact list is read the
 * same way, so an address for "LIVON - 625" reaches that customer and no
 * other.
 */
const tidyCode = (raw: string) => raw.replace(/\s+/g, " ").trim().toUpperCase();

function splitCustomer(cell: unknown): { code: string; name: string } | null {
  const m = new RegExp(`^(${CUSTOMER_CODE})\\s+(.+)$`, "i").exec(clean(cell));
  if (!m) return null;
  return { code: tidyCode(m[1]), name: clean(m[2]).replace(/\.$/, "") };
}

/**
 * The company name without the customer code in front of it.
 *
 * Finance AR Download puts the code in its own Customer column *and* at the
 * front of the name on many rows, so a report that prints "code name" got
 * "DORM-1600 DORM-1600 MODERN WELLNESS PTE. LTD". Six of the seven tenants in
 * MES's sample read that way on the manager sheet, which is the sheet their
 * managers actually open.
 *
 * Stripped here, at the point the name is read, rather than at each place one
 * is printed: there are four of those and they would not stay in step.
 */
export function withoutCode(name: string, code: string): string {
  const trimmed = name.trim();
  if (!code) return trimmed;
  // Plain prefix test rather than a built regular expression: the code comes
  // from the file, and interpolating file content into a pattern is how a
  // stray character becomes a parse error on somebody else's upload.
  if (!trimmed.toUpperCase().startsWith(code.toUpperCase())) return trimmed;
  const rest = trimmed.slice(code.length);
  if (!/^\s/.test(rest)) return trimmed;
  return rest.trim() || trimmed;
}

function rowsOf(wb: XLSX.WorkBook, sheetName: string): unknown[][] {
  const ws = wb.Sheets[sheetName];
  if (!ws) return [];
  return XLSX.utils.sheet_to_json(ws, {
    header: 1,
    raw: true,
    blankrows: true,
    defval: null,
  }) as unknown[][];
}

function columnsOf(headerRow: unknown[]): Map<string, number> {
  const m = new Map<string, number>();
  headerRow.forEach((cell, i) => {
    const name = norm(cell);
    if (name !== "" && !m.has(name)) m.set(name, i);
  });
  return m;
}

/* --------------------------------------------------------- the columns we read */

/**
 * Every column this reader uses, what it is for, and whether the file is
 * usable without it.
 *
 * Positions are never assumed. MES have two exports in use and they do not
 * agree: Open Balance is column 12 in the Custom A/R Aging Detail and column
 * 13 in the Finance AR Download, where column 12 holds the word "30 days".
 * A reader that fell back to a position would one day read that label as an
 * amount and carry on without a word, which is the worst way for this to
 * fail - the figures would simply be wrong.
 *
 * So a column is found by name or it is not found, and either way the screen
 * says so. `purpose` is written to be shown to whoever uploaded the file,
 * which is why it reads as a sentence rather than a field note.
 */
interface ColumnSpec {
  /** Accepted headings. The first is the one shown in a message. */
  names: string[];
  /** Said on screen when it is missing. Plain words, complete sentence. */
  purpose: string;
}

const COLUMNS = {
  customer: {
    names: ["Customer"],
    purpose:
      "It is the column that marks where one company's charges start and the " +
      "next begin, so without it there are no customers at all.",
  },
  balance: {
    names: ["Open Balance", "Balance"],
    purpose:
      "It holds the amount still owed, and every figure in the system is " +
      "built from it.",
  },
  dueDate: {
    names: ["Due Date"],
    purpose:
      "Everything is measured from the due date: how overdue a charge is, " +
      "who gets chased, and who is charged the late payment fee.",
  },
  txType: {
    names: ["Transaction Type"],
    purpose: "Credit notes cannot be told apart from invoices.",
  },
  company: {
    names: ["Company Name"],
    purpose:
      "Company names are taken from the block heading instead, which is " +
      "usually the same answer.",
  },
  date: {
    names: ["Date"],
    purpose:
      "It is the billing date, and reminders are counted from it: without " +
      "it no client can be placed in the chase at all, and the balance " +
      "cannot be split by billing run.",
  },
  description: {
    names: ["Description"],
    purpose:
      "Charge types cannot be worked out, so the revenue reports will be empty.",
  },
  category: {
    names: ["Categories", "Category"],
    purpose:
      "Charge types will be worked out from the description text alone, " +
      "which is less reliable.",
  },
  document: {
    names: ["Document Number"],
    purpose:
      "The dormitory a charge belongs to is read from the document number, " +
      "so every charge will be filed under one dormitory.",
  },
  contract: {
    names: ["Linked Contract"],
    purpose: "Charges cannot be tied back to a contract.",
  },
  age: {
    names: ["Age"],
    purpose:
      "Age is worked out from the due date instead, which gives the same " +
      "answer in almost every case.",
  },
  rep: {
    names: ["Primary Sales Rep"],
    purpose:
      "Nobody is assigned to a relationship manager, so the manager reports " +
      "cannot be built.",
  },
  industry: {
    names: ["End User: Industry Type", "Industry"],
    purpose: "Reports will not group clients by line of business.",
  },
  status: {
    names: ["Status"],
    purpose: "Every client is assumed to be still renting.",
  },
} as const satisfies Record<string, ColumnSpec>;

type ColumnKey = keyof typeof COLUMNS;

/** Without one of these the file cannot be read at all. */
/*
 * "Date" joined these on 4 October.
 *
 * It was optional while reminders went out on the 7th and the 21st: losing it
 * cost the per-billing-run breakdown and nothing else. Reminders are now
 * counted from the billing date, so a file without that column would import
 * cleanly and quietly drop every tenant out of the chase - no error, nobody
 * written to, and no way to tell from the screens that anything was wrong.
 *
 * A column the whole chase depends on is not optional.
 */
const ESSENTIAL: ColumnKey[] = ["customer", "balance", "dueDate", "date"];

/** Missing one of these costs something, and the screen says what. */
const OPTIONAL: ColumnKey[] = [
  "txType", "company", "description", "category",
  "document", "contract", "age", "rep", "industry", "status",
];

/** Where a column sits in this file, or -1 if its heading is not there. */
function whereIs(spec: ColumnSpec, cols: Map<string, number>): number {
  for (const n of spec.names) {
    const at = cols.get(norm(n));
    if (at !== undefined) return at;
  }
  return -1;
}

/* ------------------------------------------------- dormitory from a number */

/**
 * Which dormitory an invoice belongs to.
 *
 * The file has no property column. It does not need one, because MES number
 * every document with the dormitory in front of it. Every shape in the August
 * export:
 *
 *   BSD-786/002070   regular invoice          -> BSD
 *   BSD786/44140     the older numbering      -> BSD
 *   BSDFM/1598       raised through 1FM       -> BSD
 *   BSDCN/017        credit note              -> BSD
 *   REC-BSD367       a receipt                -> BSD
 *   JPD1-786/002429  regular invoice          -> JPD1
 *   JP1FM/2705       1FM, abbreviated         -> JPD1
 *   KTM-1444         entity level journal     -> falls back to the file's entity
 *
 * KTM is KT Mesdorm, the company, not a dormitory: those rows are opening
 * balances, credit memos and write offs raised against the entity rather than
 * against a block. They inherit the property the workbook header names, which
 * is why `fallback` is required rather than optional.
 */
export function propertyFromDocument(
  documentNumber: string,
  fallback: PropertyCode,
): PropertyCode {
  const doc = norm(documentNumber).replace(/^REC-/, "");

  // MES drop letters out of the Jurong Penjuru codes in two different ways,
  // and both are in their own exports:
  //
  //   JP1FM/2705      1FM, with the D dropped
  //   J1-786/51056    an ordinary invoice, with the PD dropped
  //
  // The second was found by the warning below about numbers that name no
  // dormitory: fifteen lines of it, filed under the entity's block instead of
  // under JPD1. A line in the wrong block is a tenant chased by the wrong
  // manager, so both shapes are matched. The lookahead stops this swallowing
  // a number like JP12, which would be a dormitory nobody has mentioned.
  const short = /^JP?(\d)(?![0-9])/.exec(doc);
  if (short) {
    const code = `JPD${short[1]}` as PropertyCode;
    if (code in PROPERTY_NAMES) return code;
  }

  for (const code of ["JPD1", "JPD2", "BSD", "LEO"] as PropertyCode[]) {
    if (doc.startsWith(code)) return code;
  }
  return fallback;
}

/**
 * Does this document number say which dormitory it belongs to?
 *
 * Every line has to land in a dormitory, so one whose number names none falls
 * back to the entity's. That is correct for MES's KTM- journals, which are
 * raised against the company rather than a block, and it is the only prefix in
 * their export that does it: 28 lines, all KTM-.
 *
 * Anything else landing in the fallback is a number nobody here recognises,
 * and it goes into a dormitory silently, which is the part worth saying out
 * loud. A line in the wrong block is a tenant chased by the wrong manager.
 */
export function namesADormitory(documentNumber: string): boolean {
  const doc = norm(documentNumber).replace(/^REC-/, "");
  if (/^JP?(\d)(?![0-9])/.test(doc)) return true;
  if (/^KTM/.test(doc)) return true; // their entity journals, expected
  return ["JPD1", "JPD2", "BSD", "LEO"].some((c) => doc.startsWith(c));
}

/**
 * The dormitory a legal entity operates, for the rows numbered by entity.
 *
 * Taken from the headers of MES's own contact list, which names the entity on
 * each dormitory's tab.
 */
export const ENTITY_PROPERTY: { match: RegExp; property: PropertyCode }[] = [
  { match: /KT\s*MESDORM/i, property: "BSD" },
  { match: /KAKI\s*BUKIT/i, property: "LEO" },
  { match: /MES\s*&\s*JPD\s*HOUSING/i, property: "JPD1" },
];

export function propertyForEntity(entity: string | null): PropertyCode | null {
  if (!entity) return null;
  for (const e of ENTITY_PROPERTY) if (e.match.test(entity)) return e.property;
  return null;
}

/* ------------------------------------------------------------- detection */

/**
 * True when this workbook carries a flat invoice-line export we can read.
 *
 * Two shapes qualify, because MES treat them as the same report:
 *
 *   Custom A/R Aging Detail   Customer + Open Balance + Categories
 *   Finance AR Download       Customer + Open Balance + Primary Sales Rep
 *
 * Both are one row per invoice line, grouped by a customer heading and closed
 * by a "Total - DORM-x" row, so one parser reads both. Only the columns
 * differ, and those are read by name.
 *
 * Raman named the second on 14 September: the Aging Detail is a reference
 * sheet explaining what the columns mean, and Finance AR Download is what
 * gets uploaded. It lives inside a workbook that also has JPD1, JPD2, BSD and
 * LEO tabs, so before this it fell through to the summary parser, which read
 * those four stale May tabs and reported 53 accounts owing $98.58 with no
 * error at all. detectKind checks this function first for that reason.
 *
 * The third column is what keeps the shapes apart. The older Detailed Full
 * Report also has Customer and Open Balance, but a Bucket column and neither
 * of these two, so it still goes to the parser written for it.
 */
export function isAgingDetail(wb: XLSX.WorkBook): boolean {
  for (const name of wb.SheetNames) {
    const rows = rowsOf(wb, name);
    for (let i = 0; i < Math.min(rows.length, 25); i += 1) {
      if (norm(rows[i]?.[0]) !== "CUSTOMER") continue;
      const cols = columnsOf(rows[i] ?? []);
      if (!cols.has("OPEN BALANCE")) continue;
      if (cols.has("CATEGORIES")) return true;
      if (cols.has("PRIMARY SALES REP")) return true;
    }
  }
  return false;
}

/* ----------------------------------------------------------------- parse */

export function parseAgingDetail(wb: XLSX.WorkBook): ParsedAgingDetail {
  const problems: ParseProblem[] = [];
  const invoices: DetailInvoice[] = [];
  const subtotals: ParsedAgingDetail["subtotals"] = [];
  const held: HeldLine[] = [];

  let asOf: string | null = null;
  let entity: string | null = null;
  // Recovered from the rows when the file states no date of its own.
  let dataAsOf: string | null = null;
  /*
   * Lines whose document number names no dormitory and is not one of MES's
   * KTM entity journals. They still land somewhere, in the entity's block,
   * and a line in the wrong block is a tenant chased by the wrong manager.
   */
  const unplaced = new Map<string, number>();
  // Lines whose Open Balance cell was empty rather than zero.
  let blankBalances = 0;

  // The same signature isAgingDetail matches on, not merely a Customer
  // heading. Finance AR Download arrives in a workbook of thirteen tabs and
  // several of the others could grow a Customer column later; picking the
  // first that merely has one would then read the wrong sheet silently.
  const looksRight = (n: string) => {
    const rows = rowsOf(wb, n);
    for (let i = 0; i < Math.min(rows.length, 25); i += 1) {
      if (norm(rows[i]?.[0]) !== "CUSTOMER") continue;
      const cols = columnsOf(rows[i] ?? []);
      if (!cols.has("OPEN BALANCE")) continue;
      if (cols.has("CATEGORIES") || cols.has("PRIMARY SALES REP")) return true;
    }
    return false;
  };
  const sheetName =
    wb.SheetNames.find(looksRight) ??
    wb.SheetNames.find((n) => {
      const rows = rowsOf(wb, n);
      return rows.some((r, i) => i < 25 && norm(r?.[0]) === "CUSTOMER");
    }) ??
    wb.SheetNames[0];

  const rows = rowsOf(wb, sheetName);

  /* --------------------------------------------------- the header block */
  let headerAt = -1;
  for (let i = 0; i < Math.min(rows.length, 25); i += 1) {
    /*
     * The first filled cell, not column A. The September export moved the
     * title block one column right - "As of 15 September 2026" sits in B -
     * and reading only A left the report undated, which fails every check
     * that follows. A blank A is not a different file.
     */
    const first = clean((rows[i] ?? []).find((c) => clean(c) !== "") ?? "");
    /*
     * The whole row, not just the first cell. MES's two exports already put
     * the header in different places - row 1 in the Finance AR Download, row
     * 7 in the Custom A/R Aging Detail - and a column inserted to the left of
     * Customer would move it sideways as well. Looking only at column 0 meant
     * a file that was perfectly readable would be refused outright.
     */
    if ((rows[i] ?? []).some((c) => norm(c) === "CUSTOMER")) {
      headerAt = i;
      break;
    }
    // "Consol : Mini Environment Service Pte Ltd : KT Mesdorm Pte Ltd"
    if (/^consol\s*:/i.test(first) && !entity) {
      const parts = first.split(":").map((s) => s.trim()).filter(Boolean);
      entity = parts[parts.length - 1] ?? null;
    }
    const m = /^as of\s+(.+)$/i.exec(first);
    if (m && !asOf) asOf = excelDate(m[1]) ?? clean(m[1]);
  }

  if (headerAt === -1) {
    return {
      kind: "ar-aging-detail",
      asOf,
      entity,
      sheets: wb.SheetNames.map(clean),
      invoices: [],
      accounts: [],
      subtotals: [],
      held: [],
      problems: [
        {
          sheet: clean(sheetName),
          row: null,
          severity: "error",
          message:
            'No "Customer" header row in the first 25 rows, so this is not ' +
            "the Custom A/R Aging Detail export.",
        },
      ],
    };
  }

  // Which dormitory the rows that carry no dormitory in their number belong
  // to. Unresolvable entities fall back to BSD only after saying so, because
  // silently filing another dormitory's balances under Blue Stars would put
  // them on the wrong officer's screen.
  const entityProperty = propertyForEntity(entity);
  if (!entityProperty && entity) {
    problems.push({
      sheet: clean(sheetName),
      row: null,
      severity: "warning",
      message:
        `"${entity}" is not an entity we know, so invoices numbered without ` +
        "a dormitory in front of them cannot be placed. They are filed under " +
        "BSD. Add the entity to ENTITY_PROPERTY in aging-detail.ts.",
    });
  }
  const fallbackProperty: PropertyCode = entityProperty ?? "BSD";

  // The Aging Detail carries "As of 17 August 2026" above its header and the
  // Finance AR Download carries nothing at all, so a missing one cannot be an
  // error any more: it would refuse the export MES actually upload.
  //
  // It is not fatal because the report date is no longer what aging is keyed
  // off. Raman, 14 September: "the starting point is the billing date, plus
  // seven, plus 14, plus 21. In one report you may have several billing
  // dates." Each line carries its own Date and is measured from that. The
  // report date only stamps the period, and the upload screen asks the
  // officer for that outright.
  /* -------------------------------------------------------- the columns */
  const cols = columnsOf(rows[headerAt] ?? []);
  const COL = Object.fromEntries(
    (Object.keys(COLUMNS) as ColumnKey[]).map((k) => [k, whereIs(COLUMNS[k], cols)]),
  ) as Record<ColumnKey, number>;

  /*
   * Two columns called Customer, and only one of them marks the blocks.
   *
   * The September export has Customer in A and again in B. A is filled on
   * every line - the customer repeated down the page - and B only on the
   * heading and Total rows. The block structure lives in B. Taking the first
   * Customer column read every charge line as a heading carrying a charge,
   * refused all of them, and imported nobody from a 2.7 million file.
   *
   * So where there is more than one, take the one that is empty on charge
   * lines, which is what a block marker is. Measured rather than assumed to be
   * the last one, because the next export may order them the other way. With
   * a single Customer column this changes nothing.
   */
  const customerCols = (rows[headerAt] ?? [])
    .map((c, i) => (norm(c) === "CUSTOMER" ? i : -1))
    .filter((i) => i >= 0);
  if (customerCols.length > 1 && COL.txType >= 0) {
    let best = COL.customer;
    let fewest = Number.POSITIVE_INFINITY;
    for (const c of customerCols) {
      let filledOnCharges = 0;
      for (let r = headerAt + 1; r < rows.length; r += 1) {
        const row = rows[r] ?? [];
        if (clean(row[COL.txType]) !== "" && clean(row[c]) !== "") filledOnCharges += 1;
      }
      if (filledOnCharges < fewest) {
        fewest = filledOnCharges;
        best = c;
      }
    }
    COL.customer = best;
  }

  /** A cell, or "" where the column is not in this file. */
  const at = (row: unknown[], i: number) => (i < 0 ? "" : row[i]);

  /*
   * A column we need is missing. Refuse the file and name it.
   *
   * There is no sensible guess to make here. MES have two exports in use and
   * they do not agree on position: Open Balance is column 12 in the Custom A/R
   * Aging Detail and column 13 in the Finance AR Download, where 12 holds the
   * word "30 days". Falling back to a position would one day read a label as
   * an amount and say nothing.
   */
  const absent = ESSENTIAL.filter((k) => COL[k] < 0);
  if (absent.length > 0) {
    return {
      kind: "ar-aging-detail",
      asOf,
      entity,
      sheets: wb.SheetNames.map(clean),
      invoices: [],
      accounts: [],
      subtotals: [],
      held: [],
      problems: absent.map((k) => ({
        sheet: clean(sheetName),
        row: headerAt + 1,
        severity: "error" as const,
        message:
          `The "${COLUMNS[k].names[0]}" column is not in this file. ` +
          `${COLUMNS[k].purpose} Nothing was imported. The header row was ` +
          `read on row ${headerAt + 1}; check the export includes this column.`,
      })),
    };
  }

  /* The rest are optional, but what each one costs is said out loud. */
  for (const k of OPTIONAL) {
    if (COL[k] >= 0) continue;
    problems.push({
      sheet: clean(sheetName),
      row: null,
      severity: "warning",
      message: `No "${COLUMNS[k].names[0]}" column. ${COLUMNS[k].purpose}`,
    });
  }

  /* ---------------------------------------------------------- the rows */
  let current: { code: string; name: string } | null = null;

  /*
   * Two layouts, and the difference decides what a filled Customer cell means.
   *
   * Blocked: a heading row opens each customer, the charge lines beneath it
   * leave the Customer cell empty, and a "Total -" line closes it. A filled
   * Customer cell is a heading.
   *
   * Flat: no headings and no totals at all. The Customer cell is filled on
   * every charge line, the customer repeated down the page. The September
   * Custom A/R Aging Detail - With Description arrived this way. Read as the
   * blocked layout every line looked like a heading, every charge was dropped,
   * and the system reported "no outstanding charges" for a file with 5,157
   * lines and SGD 10 million open - which says every tenant has paid.
   *
   * It is the flat layout only when there is no heading-shaped row anywhere (a
   * filled Customer cell with no document number or amount) and at least one
   * charge line carries the customer. A blocked file always has headings, so
   * it can never be mistaken for this, and nothing changes for it.
   */
  let flatCharges = 0;
  let headingRows = 0;
  for (let r = headerAt + 1; r < rows.length; r += 1) {
    const row = rows[r] ?? [];
    if (!splitCustomer(clean(at(row, COL.customer)))) continue;
    const hasDocument = clean(at(row, COL.document)) !== "";
    const hasAmount = clean(at(row, COL.balance)) !== "" && money(at(row, COL.balance)) !== null;
    if (hasDocument && hasAmount) flatCharges += 1;
    else headingRows += 1;
  }
  const flat = flatCharges > 0 && headingRows === 0;

  /*
   * Who each customer code actually is, taken from the two places that state
   * it outright: the heading that opens the block, and the "Total -" line
   * that closes it. Both put the code and the name in the same cell, so they
   * cannot be crossed the way the Company Name column can.
   *
   * The Company Name column is not trustworthy on its own. MES's DUMMY
   * BALANCES export has two rows inside DORM-1744's block carrying
   * "DORM-979 PIANO TECHNICIAN PTE. LTD." - a paste that landed a row out.
   * Naming the account from the first line it happened to meet put Thomas
   * Edison's 59,800 on screen under Piano Technician's name, which is not
   * merely a wrong label: that name goes on the reminder letter.
   */
  const blockNames = new Map<string, string>();

  /** Names that contradict the heading, and how many lines carried each. */
  const nameConflicts = new Map<string, Map<string, number>>();

  const lineReps = new Map<string, Set<string>>();
  const lineIndustries = new Map<string, string>();
  const lineStatus = new Map<string, string>();

  for (let i = headerAt + 1; i < rows.length; i += 1) {
    const row = rows[i] ?? [];
    // The Customer column, wherever it sits, rather than column 0. This cell
    // carries the shape of the file: a heading opens a block, a "Total -"
    // closes one, and a blank means the row is a charge inside the block above.
    const first = clean(at(row, COL.customer));

    // "Total - DORM-10 A STAR TECHNICAL SERVICES PTE. LTD."
    const totalMatch = new RegExp(`^total\\s*-\\s*(${CUSTOMER_CODE})\\s+(.+)$`, "i").exec(first);
    if (totalMatch) {
      const total = money(row[COL.balance]);
      const totalCode = tidyCode(totalMatch[1]);
      const totalName = clean(totalMatch[2]).replace(/\.$/, "");
      subtotals.push({ customerCode: totalCode, companyName: totalName, total: total ?? 0 });
      // Only where no heading was seen, so a block that opened properly keeps
      // the name it opened with.
      if (!blockNames.has(totalCode)) blockNames.set(totalCode, totalName);
      current = null;
      continue;
    }

    // A customer heading opens the block of invoices beneath it. The code
    // appears here and nowhere else: the invoice rows leave column A empty,
    // which is why it has to be carried down.
    const heading = splitCustomer(first);
    if (heading) {
      current = heading;
      /*
       * The same code opening a second block under a different name. MES's
       * September export did this once with codes that differed only in
       * spacing; the same thing with identical codes would merge two people
       * into one account and nothing else would notice, because the money
       * still adds up. Said out loud rather than guessed at.
       */
      const named = blockNames.get(heading.code);
      if (named !== undefined && named !== heading.name) {
        problems.push({
          sheet: clean(sheetName),
          row: i + 1,
          severity: "warning",
          message:
            `${heading.code} appears twice under different names: "${named}" ` +
            `and "${heading.name}". They are treated as one customer and the ` +
            "name on letters will be the last one. Check this code with MES.",
        });
      }
      blockNames.set(heading.code, heading.name);
      /*
       * A heading names the block and nothing else. Where one also carries a
       * transaction and an amount the row is two things at once, and the
       * charge on it is dropped by this `continue`. That is the right call -
       * guessing which customer it belongs to would be worse - but dropping
       * money without saying so is not, and this is exactly how the DUMMY
       * BALANCES export lost a line.
       */
      const strayAmount = money(at(row, COL.balance));
      if (!flat && clean(at(row, COL.txType)) !== "" && strayAmount !== null && strayAmount !== 0) {
        problems.push({
          sheet: clean(sheetName),
          row: i + 1,
          severity: "error",
          message:
            `${heading.code} ${heading.name}: the heading row also carries a ` +
            `charge of ${strayAmount.toFixed(2)}. A heading cannot be an ` +
            "invoice as well, so the charge was not imported. The export " +
            "looks damaged - check this customer against the source.",
        });
      }
      // In the flat layout the line IS a charge for this customer: carry on and
      // import it. Anywhere else a heading is only a heading.
      if (!flat) continue;
    } else if (first !== "") {
      continue; // grand totals and stray labels
    }

    const txType = clean(row[COL.txType]);
    const company = clean(row[COL.company]);
    if (txType === "" && company === "") continue;

    if (!current) {
      problems.push({
        sheet: clean(sheetName),
        row: i + 1,
        severity: "warning",
        message:
          `A ${txType || "data"} row for "${company || "an unnamed company"}" ` +
          "sits outside any customer block, so it has no customer code. Skipped.",
      });
      continue;
    }

    // Blank is not zero, and money() cannot tell them apart: it returns 0 for
    // an empty cell so a line still lands in the totals. Counted here so the
    // difference can be said out loud.
    //
    // Raman, 14 September, on the amounts missing from the Finance AR
    // Download: "the open balance will probably be filled. If there's no data
    // there, then you can't display, so you just put some kind of note that
    // this data not available." Without that, 169 of its 173 lines read as $0
    // owed, which does not look like missing data. It looks like paid up.
    const rawBalance = row[COL.balance];
    if (rawBalance === null || rawBalance === undefined || clean(rawBalance) === "")
      blankBalances += 1;

    const balance = money(row[COL.balance]);
    if (balance === null) {
      problems.push({
        sheet: clean(sheetName),
        row: i + 1,
        severity: "error",
        message: `${current.name}: could not read the open balance. Row skipped rather than imported as zero.`,
      });
      continue;
    }

    const ageRaw = row[COL.age];
    const age =
      typeof ageRaw === "number"
        ? Math.round(ageRaw)
        : clean(ageRaw) !== "" && Number.isFinite(Number(clean(ageRaw)))
          ? Math.round(Number(clean(ageRaw)))
          : null;

    if (age === null) {
      problems.push({
        sheet: clean(sheetName),
        row: i + 1,
        severity: "warning",
        message:
          `${current.name}: no age on this line, so it cannot be placed in ` +
          "an aging bucket. Counted in the total but not in any column.",
      });
    }

    const description = clean(row[COL.description]);
    const documentNumber = clean(row[COL.document]);
    const category = clean(at(row, COL.category));

    const repCell = clean(at(row, COL.rep));
    if (repCell !== "") {
      const key = norm(current.code);
      const seen = lineReps.get(key) ?? new Set<string>();
      seen.add(repCell);
      lineReps.set(key, seen);
    }
    const industryCell = clean(at(row, COL.industry));
    if (industryCell !== "") lineIndustries.set(norm(current.code), industryCell);
    const statusCell = clean(at(row, COL.status));
    if (statusCell !== "") lineStatus.set(norm(current.code), statusCell);

    const dueIso = excelDate(row[COL.dueDate]);

    // Recover the report date from the data when the file does not state one.
    // Age is days past the due date, so due date plus age is the day the
    // export was run. Finance AR Download carries no "As of" row and all 173
    // of its lines agree on 17 August, so this is the only way to date it.
    // Without it every billing run reads as "within credit", including one
    // from March.
    if (dataAsOf === null && age !== null && dueIso !== null)
      dataAsOf = addDays(dueIso, age);

    if (documentNumber && !namesADormitory(documentNumber)) {
      const prefix = norm(documentNumber).match(/^[A-Z-]+/)?.[0] ?? documentNumber;
      unplaced.set(prefix, (unplaced.get(prefix) ?? 0) + 1);
    }

    const lineName = withoutCode(company || current.name, current.code).replace(/\.$/, "");
    const blockName = blockNames.get(current.code);
    if (blockName && company && norm(lineName) !== norm(blockName)) {
      const seen = nameConflicts.get(current.code) ?? new Map<string, number>();
      seen.set(lineName, (seen.get(lineName) ?? 0) + 1);
      nameConflicts.set(current.code, seen);
    }

    /*
     * A line with no billing date or no due date is held out of every figure.
     * See HeldLine. Both columns are essential, so they are always present by
     * here: what is being caught is one blank or unreadable cell.
     */
    const billedIso = excelDate(row[COL.date]);
    const missing: HeldLine["missing"] = [];
    if (!billedIso) missing.push("Date");
    if (!dueIso) missing.push("Due Date");
    if (missing.length > 0) {
      const unreadable = missing
        .map((m) => ({ m, raw: clean(row[m === "Date" ? COL.date : COL.dueDate]) }))
        .filter((x) => x.raw !== "");
      held.push({
        sheet: clean(sheetName),
        row: i + 1,
        customerCode: current.code,
        companyName: blockNames.get(current.code) ?? lineName,
        property: propertyFromDocument(documentNumber, fallbackProperty),
        transactionType: txType,
        documentNumber,
        description: description.slice(0, 200),
        amount: balance,
        missing,
      });
      problems.push({
        sheet: clean(sheetName),
        row: i + 1,
        severity: "error",
        message:
          `${current.name}: ${documentNumber || "a charge"}` +
          `${description ? ` (${description.slice(0, 60)})` : ""} has no ` +
          `${missing.join(" and no ")}` +
          (unreadable.length > 0
            ? `, or one that cannot be read as a date ("${unreadable[0]!.raw.slice(0, 30)}")`
            : "") +
          `. Its ${balance.toFixed(2)} is left out of every total. Fix the date ` +
          "and upload the AR report again.",
      });
      continue;
    }

    invoices.push({
      customerCode: current.code,
      companyName: lineName,
      transactionType: txType,
      date: billedIso,
      dueDate: dueIso,
      description: description.slice(0, 400),
      documentNumber,
      linkedContract: clean(row[COL.contract]) || null,
      age,
      bucket: age === null ? "" : bucketLabelForAge(age),
      openBalance: balance,
      category,
      property: propertyFromDocument(documentNumber, fallbackProperty),
      revenueType: revenueType(description, documentNumber, category),
      isOneFm: isOneFm(description, documentNumber, category),
    });
  }

  /* ------------------------------------------------- amounts not supplied */
  if (blankBalances > 0) {
    problems.push({
      sheet: clean(sheetName),
      row: null,
      severity: "warning",
      message:
        `${blankBalances} of ${blankBalances + invoices.length - blankBalances} ` +
        `line${blankBalances === 1 ? " has" : "s have"} no amount in the Open ` +
        "Balance column, so what those clients owe is not known rather than " +
        "nil. They are counted as 0 in every total on every screen, which " +
        "makes the figures below a floor and not the answer. MES's sample " +
        "export is deliberately incomplete here.",
    });
  }

  /* -------------------------------------------------------- the report date */
  // The Aging Detail states one above its header. Finance AR Download states
  // nothing, so it is recovered from the rows: age is days past the due date,
  // so due date plus age is the day the export was run. All 173 of its lines
  // agree on 17 August.
  //
  // Not fatal either way, because the report date is no longer what aging is
  // keyed off. Raman, 14 September: "the starting point is the billing date,
  // plus seven, plus 14, plus 21. In one report you may have several billing
  // dates." Each line is measured from its own. The report date says how far
  // through each billing run's credit period we are, and stamps the period.
  /*
   * The header date and the lines can disagree, and on MES's own August
   * export they do: the title says 17 August, and every one of the 3,117
   * lines puts the run 11 days later, at 28 August. Due date plus age is
   * arithmetic NetSuite did; the title is a sentence somebody typed, and it
   * was evidently typed before the export was finally pulled.
   *
   * Eleven days is not cosmetic. It is most of a credit period, so a billing
   * run that is really past its 14 days reads as still inside it, and the
   * reader has no way of knowing. Until now nothing said a word: when the
   * header existed it won, silently.
   *
   * The lines win, because 3,117 of them agree and the title is one cell. But
   * the disagreement is reported either way, naming both dates, because a
   * report silently dated differently from its own title is exactly the kind
   * of thing somebody needs to take up with MES rather than discover later.
   */
  if (asOf && dataAsOf && asOf !== dataAsOf) {
    problems.push({
      sheet: clean(sheetName),
      row: null,
      severity: "warning",
      message:
        `This report is titled "as of ${asOf}", but its own lines put it at ` +
        `${dataAsOf}: every line's due date plus its age lands there. Dated ` +
        `${dataAsOf}, because that is what the data says, and ${diffDays(asOf, dataAsOf)} ` +
        "days is enough to move a billing run in or out of its credit period. " +
        "Worth asking MES which is right.",
    });
    asOf = dataAsOf;
  } else if (!asOf && dataAsOf) {
    asOf = dataAsOf;
    problems.push({
      sheet: clean(sheetName),
      row: null,
      severity: "warning",
      message:
        `No "As of ..." row, which the Finance AR Download does not carry. ` +
        `Read as ${dataAsOf} from the due dates and ages on the lines ` +
        "themselves, which all agree.",
    });
  } else if (!asOf) {
    problems.push({
      sheet: clean(sheetName),
      row: null,
      severity: "warning",
      message:
        'No "As of ..." row and no line carrying both a due date and an age, ' +
        "so the report cannot be dated. Aging still works, because each line " +
        "is measured from its own billing date, but how far through its " +
        "credit period each billing run is cannot be shown.",
    });
  }

  /* ----------------------------------------- ages, from the dates themselves */

  /*
   * MES, 14 October: ignore the Age and Aging columns and count from the
   * billing date. Their screenshot had lines aged -1 in Current: the columns
   * are typed or formula-filled and can disagree with the dates beside them.
   *
   * Once the report is dated, every line is measured from its own dates:
   *
   *   the age group     report date minus the billing date. This is what
   *                     Outstanding Balances, the overdue figures and the Call
   *                     List are built from.
   *   days past due     report date minus the due date. Kept for the late fee
   *                     rule (14 days past due), which has not changed.
   *
   * The Age column is read only where a line carries no date to count from.
   */
  const groupOf = new Map<DetailInvoice, BucketKey>();
  for (const inv of invoices) {
    if (asOf && inv.dueDate) inv.age = diffDays(inv.dueDate, asOf);
    const key =
      asOf && inv.date
        ? bucketForBillingAge(diffDays(inv.date, asOf))
        : inv.age !== null
          ? bucketForAge(inv.age)
          : null;
    if (key) groupOf.set(inv, key);
    inv.bucket = key ? bucketLabel(key) : "";
  }

  /* ------------------------------------------------ roll up into accounts */

  // An account is company + dormitory. The same company renting at two
  // dormitories owes two separate balances under two separate contracts to
  // two separate legal entities, so it is two accounts and always has been.
  const byAccount = new Map<string, Account>();

  for (const inv of invoices) {
    const id = `${inv.customerCode}-${inv.property}`.toLowerCase();
    let acct = byAccount.get(id);
    if (!acct) {
      acct = {
        id,
        customerCode: inv.customerCode,
        // The heading, not the line. See blockNames above: the Company Name
        // column can carry another customer's name entirely.
        companyName: blockNames.get(inv.customerCode) ?? inv.companyName,
        property: inv.property,
        propertyName: PROPERTY_NAMES[inv.property],
        // No Status column in this export. "Live" is the assumption, and the
        // contact list overwrites it on import. Guessing Terminated from an
        // absence would stop reminders going to tenants who are still here.
        status: (lineStatus.get(norm(inv.customerCode)) ?? "")
          .toUpperCase()
          .startsWith("TERM")
          ? "Terminated"
          : "Live",
        buckets: { current: 0, d30: 0, d60: 0, d90: 0, d90plus: 0 },
        total: 0,
        legacyNote: null,
        emails: [],
        hasContact: false,
        industry: lineIndustries.get(norm(inv.customerCode)) ?? null,
        entity,
        invoiceCount: 0,
        isOneFm: false,
        revenueTypes: [],
        lateFeeCount: 0,
      };
      byAccount.set(id, acct);
    }

    acct.total += inv.openBalance;
    acct.invoiceCount += 1;
    if (inv.isOneFm) acct.isOneFm = true;
    if (inv.revenueType === "Late Payment Fee") acct.lateFeeCount += 1;
    const group = groupOf.get(inv);
    if (group) acct.buckets[group] += inv.openBalance;
  }

  for (const acct of Array.from(byAccount.values())) {
    const mine = invoices.filter(
      (i) => i.customerCode === acct.customerCode && i.property === acct.property,
    );
    acct.revenueTypes = Array.from(new Set(mine.map((i) => i.revenueType))).sort();
    /*
     * The exact figures, kept before rounding. MES's own totals add the raw
     * amounts; adding our rounded ones instead drifted by cents. See money.ts.
     */
    acct.exact = {
      total: round6(acct.total),
      buckets: {
        current: round6(acct.buckets.current),
        d30: round6(acct.buckets.d30),
        d60: round6(acct.buckets.d60),
        d90: round6(acct.buckets.d90),
        d90plus: round6(acct.buckets.d90plus),
      },
    };
    acct.total = round2(acct.total);
    acct.buckets = {
      current: round2(acct.buckets.current),
      d30: round2(acct.buckets.d30),
      d60: round2(acct.buckets.d60),
      d90: round2(acct.buckets.d90),
      d90plus: round2(acct.buckets.d90plus),
    };
    const reps = Array.from(lineReps.get(norm(acct.customerCode)) ?? []).sort();
    if (reps.length > 1) {
      // Real case in MES's own export: one customer's lines carry two
      // different sales reps. Taking whichever came last would put the whole
      // balance on one manager's report and leave it off the other's, with
      // nothing to say so. The first is used and the split is named.
      problems.push({
        sheet: clean(sheetName),
        row: null,
        severity: "warning",
        message:
          `${acct.companyName} appears under more than one sales rep ` +
          `(${reps.join(", ")}). Assigned to the first. If the account really ` +
          "is shared, one manager's report will understate it.",
      });
    }
    if (reps.length > 0) (acct as Account & { rm?: string }).rm = reps[0];

    const conflicts = nameConflicts.get(acct.customerCode);
    const wrongNames = Array.from(conflicts?.keys() ?? []).sort();
    const wrongLines = Array.from(conflicts?.values() ?? []).reduce((a, b) => a + b, 0);
    if (wrongNames.length > 0) {
      problems.push({
        sheet: clean(sheetName),
        row: null,
        severity: "warning",
        message:
          `${acct.customerCode} ${acct.companyName}: ${wrongLines} ` +
          `line${wrongLines === 1 ? "" : "s"} name a different company ` +
          `(${wrongNames.join(", ")}). The heading was used, so the balance ` +
          "and any letter carry the right name, but the export looks damaged.",
      });
    }
  }

  const accounts = Array.from(byAccount.values()).sort(
    (a, b) => b.total - a.total || a.companyName.localeCompare(b.companyName),
  );

  /* ------------------------------------- check ours against MES's own totals */

  // MES print a subtotal under every customer. Ours is built from the lines
  // above it, so the two should agree exactly. Where they do not, the export
  // is inconsistent or we have mis-read a row, and either way somebody needs
  // to look rather than trust the screen.
  const oursByCode = new Map<string, number>();
  for (const a of accounts) {
    oursByCode.set(
      a.customerCode,
      round2((oursByCode.get(a.customerCode) ?? 0) + a.total),
    );
  }
  /*
   * Compared per customer across all of their total lines, not one line at a
   * time.
   *
   * A company renting at two dormitories gets two total lines under the same
   * code, one for each, and our accounts are split the same way. Checking each
   * total line on its own asked whether one dormitory's subtotal equalled the
   * company's whole balance, which it never does, so both dormitories were
   * reported as disagreeing when the file was perfectly consistent. MES's own
   * export does this: Thomas Edison has two total lines in the Finance AR
   * Download.
   *
   * Added together per code, the question is the right one again, and it still
   * catches a genuinely mis-read row because that changes the sum.
   */
  const theirsByCode = new Map<string, { total: number; name: string; lines: number }>();
  for (const s of subtotals) {
    const at = theirsByCode.get(s.customerCode) ??
      { total: 0, name: s.companyName, lines: 0 };
    at.total = round2(at.total + s.total);
    at.lines += 1;
    theirsByCode.set(s.customerCode, at);
  }

  /*
   * Lines held out for a missing date are still in MES's total. Each already
   * has its own error saying so, so the difference they make is not reported
   * a second time as the two totals disagreeing.
   */
  const heldByCode = new Map<string, number>();
  for (const h of held) heldByCode.set(h.customerCode, round2((heldByCode.get(h.customerCode) ?? 0) + h.amount));

  for (const [code, theirs] of Array.from(theirsByCode)) {
    const heldOut = heldByCode.get(code) ?? 0;
    const ours = oursByCode.get(code) ?? (heldOut !== 0 ? 0 : undefined);
    if (ours === undefined) {
      problems.push({
        sheet: clean(sheetName),
        row: null,
        severity: "warning",
        message: `${theirs.name} has a total line of ${theirs.total.toFixed(2)} but no invoice rows above it.`,
      });
      continue;
    }
    if (Math.abs(ours + heldOut - theirs.total) > 0.02) {
      problems.push({
        sheet: clean(sheetName),
        row: null,
        severity: "warning",
        message:
          `${theirs.name}: the lines add to ${ours.toFixed(2)}` +
          (heldOut !== 0 ? ` (${heldOut.toFixed(2)} more with no date)` : "") +
          ` but MES's ` +
          `own total${theirs.lines > 1 ? "s say" : " says"} ${theirs.total.toFixed(2)}.`,
      });
    }
  }

  if (unplaced.size > 0) {
    const named = Array.from(unplaced)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([p, n]) => `${p} (${n})`)
      .join(", ");
    const total = Array.from(unplaced.values()).reduce((a, b) => a + b, 0);
    problems.push({
      sheet: clean(sheetName),
      row: null,
      severity: "warning",
      message:
        `${total} ${total === 1 ? "line carries" : "lines carry"} a ` +
        "document number that " +
        `names no dormitory: ${named}. They have been put under ` +
        `${PROPERTY_NAMES[fallbackProperty]} because every line has to sit ` +
        "somewhere, but nothing in the number says so. MES's own exports use " +
        "KTM- for entity level journals and those are expected; anything else " +
        "is worth checking, because a line in the wrong block is a client " +
        "chased by the wrong manager.",
    });
  }

  if (invoices.length === 0) {
    /*
     * A report with no charge lines is two completely different things, and
     * they need opposite responses.
     *
     * It is the wrong file, or an export that failed, in which case importing
     * it would replace a month of real figures with nothing.
     *
     * Or every tenant has paid, which is the best outcome MES's whole process
     * is aiming at, and the system used to refuse to record it. That is worse
     * than it sounds: the month they finally collect everything would be the
     * one month they could not upload.
     *
     * The two are told apart by whether the file looks like an AR export at
     * all. A header row we recognised and a date we could read mean somebody
     * ran the right report and it came back empty. Anything else is a file
     * that was never this report, and stays an error.
     */
    const looksLikeAnArExport = headerAt !== -1 && asOf !== null;

    problems.push({
      sheet: clean(sheetName),
      row: null,
      severity: looksLikeAnArExport ? "warning" : "error",
      message: looksLikeAnArExport
        ? "This report has no outstanding charges in it. If that is right, " +
          "every client has paid and there is nothing to chase. If it is not, " +
          "check the export ran over the right period before applying it, " +
          "because storing this will replace whatever is on screen now."
        : "No invoice rows were found, and this does not look like an AR " +
          "export: the header row or the report date is missing. Check the file.",
    });
  }

  return {
    kind: "ar-aging-detail",
    asOf,
    entity,
    sheets: wb.SheetNames.map(clean),
    invoices,
    accounts,
    subtotals,
    held,
    problems,
  };
}

