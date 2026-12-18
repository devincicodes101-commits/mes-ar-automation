/**
 * The checks that run on an upload.
 *
 *   npm run test:checks
 *
 * These are the faults that do not exist inside any one file: two exports that
 * each parsed perfectly and are wrong together. Every case below has actually
 * happened on this project.
 */
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as XLSX from "xlsx";
import { parseAgingDetail } from "../src/lib/aging-detail.ts";
import { parseContacts } from "../src/lib/parser.ts";
import { checkUpload, needsReupload, worst, type Finding } from "../src/lib/upload-checks.ts";
import { datasetFromResults } from "../src/lib/dataset.ts";
import type { ParseResult } from "../src/lib/parser.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const F = path.join(HERE, "..", "AR Automation-20260903T201835Z-1-001", "AR Automation");
const AGING = path.join(F, "3. CustomA_RAgingDetail-WithDescription.xlsx");
const CONTACTS = path.join(F, "4. Client Contact List", "R1 - 20260511.xlsx");

let failures = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const ok = Object.is(actual, expected);
  if (!ok) failures += 1;
  console.log(
    `  ${ok ? "PASS" : "FAIL"}  ${name.slice(0, 66).padEnd(66)} ` +
      (ok ? "" : `got ${String(actual)}, expected ${String(expected)}`),
  );
}
const section = (t: string) => console.log(`\n${t}\n`);
const has = (fs: Finding[], text: string) =>
  fs.some((f) => f.title.includes(text) || f.detail.includes(text));

if (!existsSync(AGING)) {
  console.error("MES's export is missing");
  process.exit(1);
}
const ar = parseAgingDetail(XLSX.read(readFileSync(AGING), { cellDates: true }));
const cl = parseContacts(XLSX.read(readFileSync(CONTACTS), { cellDates: true }));

/* ================================================= the real pair of files */

section("MES's own two files, uploaded together");

const both = checkUpload([ar, cl], null);
check("the upload is usable", worst(both) === "error", false);
check("it warns that most clients cannot be emailed",
  has(both, "of 190 clients can be emailed"), true);
check("and says the two files are about different dormitories",
  has(both, "different dormitories"), true);
check("it warns the contact list is out of date",
  has(both, "older than the AR report"), true);
check("and gives the gap in days", has(both, "109 days"), true);
check("it does not claim there is no AR report", has(both, "No AR report"), false);

/* ============================================== the AR report on its own */

section("The AR report with no contact list");

const alone = checkUpload([ar], null);
check("still usable", worst(alone) === "error", false);
check("but says reminders have nobody to send to",
  has(alone, "No contact list"), true);
check("and that existing addresses are kept",
  has(alone, "already in the system are kept"), true);

/* ============================================ the contact list on its own */

section("A contact list with no AR report");

/* Since 13 October a contact list on its own is saved by itself. It used to be
   an error - "No AR report in this upload" - above a list that could not be
   saved, while the Send By Hand screen told officers to upload exactly this. */
const noAr = checkUpload([cl], null);
check("it is not an error", worst(noAr) === "error", false);
check("it says the list can be saved on its own", has(noAr, "A contact list on its own"), true);
check("and that the report in use stays as it is",
  noAr.some((f) => /stays as it is/.test(f.detail)), true);
check("nothing else piles on", noAr.filter((f) => f.severity === "error").length, 0);

/* A file nobody can read is still an error, contact list or not. */
const junk = checkUpload([cl, { kind: "unreadable", problems: [] } as unknown as ParseResult], null);
check("an unreadable file alongside it is still an error", worst(junk), "error");

/* ================================================= going backwards in time */

section("Uploading an older report than the one in use");

const current = datasetFromResults([ar, cl] as ParseResult[], "2026-08");
const older = { ...ar, asOf: "2026-06-30" };
const back = checkUpload([older, cl], current);
check("it notices the step backwards",
  has(back, "older than the one currently loaded"), true);
check("and says how far", has(back, "59 days"), true);

const forward = checkUpload([{ ...ar, asOf: "2026-09-30" }, cl], current);
check("a newer report raises nothing",
  has(forward, "older than the one currently loaded"), false);

const same = checkUpload([ar, cl], current);
check("re-uploading the same report raises nothing either",
  has(same, "older than the one currently loaded"), false);

/* ========================================================= broken files */

section("Files that are wrong in themselves");

const undated = checkUpload([{ ...ar, asOf: null }], null);
check("no date is an error", worst(undated), "error");
check("and it says the figures must not be used",
  has(undated, "must not be used"), true);

const mismatched = checkUpload(
  [{ ...ar, subtotals: [{ customerCode: "DORM-1", companyName: "X", total: 999999 }] }],
  null,
);
check("a total that disagrees with MES's own is an error", worst(mismatched), "error");
check("and it says not to act on the figures",
  has(mismatched, "Do not act on these figures"), true);

/*
 * Nobody in the file.
 *
 * This asserted a flat error, and the flat error was the fault: it made the
 * month MES finally collect everything the one month they could not store, and
 * told them to go and check they had exported the right report.
 *
 * The distinction is not how many accounts came out. It is whether the file
 * was an AR export at all, which the reader has already decided on evidence
 * this check does not have: whether the header row and the report date are
 * there. So both branches are asserted, because the point was never that empty
 * is fine, it is that empty means two different things.
 */
const nobodyOwes = checkUpload([{ ...ar, accounts: [], subtotals: [] }], null);
check("a genuine export with nobody owing is not an error", worst(nobodyOwes), "warning");
check("and it says what applying it would do",
  has(nobodyOwes, "take every figure on every screen to zero"), true);

const notAnExport = checkUpload(
  [{
    ...ar,
    accounts: [],
    subtotals: [],
    problems: [{
      sheet: "Sheet1", row: null, severity: "error" as const,
      message: "No invoice rows were found, and this does not look like an AR export.",
    }],
  }],
  null,
);
check("but an empty file the reader rejected stays an error", worst(notAnExport), "error");
check("and it is not also called a month where everybody paid",
  has(notAnExport, "Nobody owes anything"), false);

const noAddresses = checkUpload([ar, { ...cl, contacts: [] }], null);
check("a contact list with no addresses is an error", worst(noAddresses), "error");
check("and it points at the combined sheet",
  has(noAddresses, "Only the combined sheet"), true);

const unreadable = checkUpload(
  [{ kind: "unreadable" as const, problems: [] }, ar],
  null,
);
check("an unreadable file is reported", has(unreadable, "could not be read at all"), true);

/* ===================================================== a line with no date */

/*
 * MES, 18 December 2026: one client, six lines, the Due Date deleted from the
 * last. It was counted - 7,740.34 - and nothing said a date had gone. Built
 * here rather than read from their file so the case does not depend on a
 * download folder.
 */
section("A charge line with its date deleted");

function oneClient(edit: (rows: unknown[][]) => void): XLSX.WorkBook {
  const H = ["Customer", "Transaction Type", "Company Name", "End User: Industry Type",
    "Industry Type: Name", "Date", "Description", "Document Number", "Linked Contract",
    "Contract Item Start Date", "Contract: Contract End Date", "Due Date", "Age",
    "Open Balance", "Primary Sales Rep"];
  const line = (desc: string, amt: number) =>
    ["", "Invoice", "SATHIKA CONSTRUCTION & ENGINEERING PTE. LTD.", "Services", "Services",
      46310, desc, "JPD1-786/004041", "JPD/3935/2025-JC", 46023, 46446, 46374, -80, amt, "1688 Jamie Tan"];
  const rows: unknown[][] = [
    ["Mini Environment Service Pte Ltd"],
    ["Consol : Mini Environment Service Pte Ltd : MES & JPD Housing Pte Ltd"],
    ["Custom A/R Aging Detail - With Description - AR"],
    ["As of 4 November 2026"],
    [], [],
    H,
    ["DORM-1089 SATHIKA CONSTRUCTION & ENGINEERING PTE. LTD."],
    line("Other Charges", 281.6),
    line("Occupancy Fee Charges", 4224),
    line("Furniture & Fittings Charges", 563.2),
    line("VAT", 290.34),
    line("CREAM Services Charges", 410),
    line("Service & Conservancy Charges", 1971.2),
    ["Total - DORM-1089 SATHIKA CONSTRUCTION & ENGINEERING PTE. LTD.", "", "", "", "", "", "", "",
      "", "", "", "", "", 7740.34, ""],
  ];
  edit(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), "Custom A_R Aging Detail - With");
  return wb;
}

const intact = parseAgingDetail(oneClient(() => {}));
check("with every date in place, all six lines count", intact.invoices.length, 6);
check("and the total is MES's own", intact.accounts[0]?.total, 7740.34);
check("and nothing is held", intact.held.length, 0);

const noDue = parseAgingDetail(oneClient((rows) => { rows[13]![11] = " "; }));
check("a line with no Due Date is left out", noDue.invoices.length, 5);
check("so the total drops by its 1,971.20", noDue.accounts[0]?.total, 5769.14);
check("and MES's own total is not reported as disagreeing: the held line explains it",
      noDue.problems.some((p) => /own totals? say/.test(p.message)), false);
check("it is held, by row", noDue.held[0]?.row, 14);
check("and says which date is missing", noDue.held[0]?.missing.join(","), "Due Date");
check("and the row is listed as one that could not be used",
  noDue.problems.some((p) => p.row === 14 && p.severity === "error" && /left out of every total/.test(p.message)), true);

const noDueChecks = checkUpload([noDue], null);
const again = noDueChecks.find((f) => f.reupload);
check("the checks ask for the report again", needsReupload(noDueChecks), true);
check("first in the list", noDueChecks[0]?.reupload, true);
check("naming the amount left out", Boolean(again?.detail.includes("SGD 1,971.20")), true);
check("and the client", Boolean(again?.detail.includes("DORM-1089")), true);
check("with the line attached for Report Warnings", again?.lines?.length, 1);
check("but it is not an error: the rest is used and the run may act",
  worst(noDueChecks) === "error", false);
check("MES's subtotal still counts the line, and that is not called a mis-read",
  has(noDueChecks, "does not match MES's own subtotals"), false);

const noBilled = parseAgingDetail(oneClient((rows) => { rows[9]![5] = ""; }));
check("a line with no billing date is left out too", noBilled.accounts[0]?.total, 7740.34 - 4224);
check("and says it is the Date column", noBilled.held[0]?.missing.join(","), "Date");
check("its finding says billing date",
  has(checkUpload([noBilled], null), "billing date (Date column)"), true);

const garbled = parseAgingDetail(oneClient((rows) => { rows[13]![11] = "TBC"; }));
check("a date that cannot be read is treated as missing", garbled.held.length, 1);
check("and the text is quoted back",
  garbled.problems.some((p) => p.message.includes('"TBC"')), true);

const allGone = parseAgingDetail(oneClient((rows) => { for (let r = 8; r <= 13; r += 1) rows[r]![11] = ""; }));
const allGoneChecks = checkUpload([allGone], null);
check("every line held: no client is left", allGone.accounts.length, 0);
check("and that is not called a month where nobody owes anything",
  has(allGoneChecks, "Nobody owes anything"), false);
check("it still asks for the report again", needsReupload(allGoneChecks), true);

check("MES's real export holds nothing back", ar.held.length, 0);
check("and raises no re-upload", needsReupload(both), false);

/* ============================================================ hygiene */

section("The findings are worth reading");

check("nothing is empty", both.every((f) => f.title && f.detail), true);
check("every one says what to do or what it means",
  both.every((f) => f.detail.length > 30), true);
// An empty upload has no AR report, and saying so is right. The screen never
// calls this with nothing, but the function should not pretend an empty set is
// fine either.
check("an empty upload reports the missing AR report",
  checkUpload([], null).length, 1);
check("as an error, not a shrug", worst(checkUpload([], null)), "error");
check("worst() of nothing is null", worst([]), null);

console.log(failures === 0 ? "\nALL CHECKS PASS\n" : `\n${failures} FAILED\n`);
process.exit(failures === 0 ? 0 : 1);
