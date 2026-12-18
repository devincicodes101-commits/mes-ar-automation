/**
 * Is the tested logic actually the logic the screens run?
 *
 *   npm run test:wiring
 *
 * Written after three faults of the same kind: logic built and covered by
 * tests that no screen ever called. The library being right is worth nothing
 * if the screen next to it runs an older copy.
 *
 * These checks read the page source. That is blunt, and it is the point: they
 * fail when a screen stops importing the thing it is supposed to use, which is
 * exactly how the GIRO exclusion came to be tested and simultaneously absent
 * from the only screen that needed it.
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.join(HERE, "..", "src", "app");
const LIB = path.join(HERE, "..", "src", "lib");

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

/*
 * Line endings normalised, because several checks here match across one.
 *
 * The repository stores LF and Windows checks out CRLF, so a guard written as
 * `includes("period,\n          subject:")` passed in CI and failed on the
 * developer's own machine - and `npm run build` gates on these, so the build
 * could not be run at all there. Three guards were failing that way, all of
 * them pointed at code that was correct.
 *
 * Normalising here rather than in each check: the question these ask is about
 * what the code says, and on Windows that is the same code.
 */
const read = (p: string) =>
  existsSync(p) ? readFileSync(p, "utf8").replace(/\r\n/g, "\n") : "";

/**
 * The same file with its comments taken out.
 *
 * Several checks here ask whether a word appears, and this codebase explains
 * itself at length, so the word usually appears in a comment saying why the
 * code does not do that thing. Twice now a guard has failed on the prose
 * written to justify it. Where the question is about what the code does, ask
 * the code.
 */
const code = (p: string) =>
  read(p)
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1 ");
const page = (route: string) => read(path.join(APP, route, "page.tsx"));
const lib = (name: string) => read(path.join(LIB, name));

/* ================================================== screens use the library */

section("Each screen runs the logic that was tested");

const lateFees = page("late-fees");
check("late fees imports the GIRO check", lateFees.includes("giroEnrolled"), true);
check("and actually calls it", /giroEnrolled\(/.test(lateFees), true);
check("it splits the listing in two", lateFees.includes("excluded"), true);
check("and shows who was held back, rather than only filtering",
  lateFees.includes("Left out: on GIRO"), true);

const upload = page("upload");
check("upload offers a drop zone for the AR report", upload.includes('title="AR report"'), true);
check("and one for the contact list", upload.includes('title="Client contact list"'), true);
check("both files are passed to the parser",
  /\[arFile, contactFile\]/.test(upload), true);
check("the apply prompt knows when it has already been applied",
  upload.includes("alreadyApplied"), true);
/* It used to hide itself here, and that was checked. The check was right about
   not asking twice and wrong about how: an empty space where a button was
   reads as a broken screen, not as a finished job. It now says so instead,
   which is asserted in full further down. */
check("and says so rather than asking twice",
  !/if \(alreadyApplied\) return null;/.test(upload) &&
    upload.includes("Already in use"), true);

const outbox = page("outbox");
const letterView = read(path.join(HERE, "..", "src", "components", "LetterView.tsx"));
check("the outbox exists", outbox.length > 0, true);
check("and lists who could not be reached",
  outbox.includes("Owe money, no email address"), true);

// The letter itself is one component, used by both screens that show a sent
// email. Two copies would drift, and the thing they would drift on is the
// warning about an unfilled merge field.
check("there is one letter view", letterView.length > 0, true);
check("it shows the body, not just the subject", letterView.includes("email.body"), true);
check("it flags anything left unmerged", letterView.includes("Unfilled"), true);
check("it tells a legacy record from a genuinely empty one",
  letterView.includes("notCaptured") && letterView.includes("sentEmpty"), true);
check("the outbox uses it", outbox.includes("<LetterView"), true);
check("and so does the reminders screen",
  page("reminders").includes("<LetterView"), true);
check("the sent list on reminders is clickable",
  page("reminders").includes("Read the letter"), true);
check("neither screen keeps its own copy of the letter markup",
  (outbox + page("reminders")).includes("this send predates letter capture"), false);

const defaulters = page("defaulters");
check("defaulters counts bounced deductions, not only late fees",
  defaulters.includes("recurringDefaulters"), true);
check("and names the months it bounced", defaulters.includes("bouncedMonths"), true);
check("it no longer counts lateFeeCount on its own",
  /months: a\.lateFeeCount/.test(defaulters), false);

const reports = page("reports");
check("reports can email a report on demand",
  reports.includes("simulateReportSend"), true);
check("to one or more chosen recipients", reports.includes("chosen"), true);

const settings = page("settings");
check("settings lets somebody fill in those addresses",
  settings.includes("Who reports can be emailed to"), true);

const reminders = page("reminders");
/* The merge moved inside letterFor() when the three senders were made to
   build one letter the same way. The rule is unchanged and so is this check:
   the date comes from the report being looked at, never from the clock. */
check("reminders dates letters from the report, not from today",
  /letterFor\([^)]*ds\.asOf/.test(reminders) &&
    /merge\([^)]*asOf/.test(reminders), true);
check("and never calls new Date() for a letter date",
  /const today = new Date\(\)/.test(reminders), false);

/* ============================================ one copy of the wording */

section("MES's letters exist once, not twice");

const letters = lib("letters.ts");
const store = lib("store.ts");
check("the wording lives in letters.ts", letters.includes("LETTER_BODIES"), true);
check("and the store takes it from there",
  store.includes('LETTER_BODIES["first-reminder"]'), true);
check("the store does not carry its own copy",
  store.includes("We hope this finds you well"), false);

/* ============================================== the gate is on every screen */

section("Nothing renders without a session");

const shell = read(path.join(HERE, "..", "src", "components", "Shell.tsx"));
check("the shell checks for a session", shell.includes("if (!session) return null;"), true);
check("it redirects when there is none", shell.includes('router.replace("/login")'), true);
/* Since 0029 the gate is the role narrowed by the login's tasks: mayOpen()
   from the session, which is canOpen() with the tasks applied. */
check("it checks the route against the role and the login's tasks", shell.includes("mayOpen(pathname)"), true);
check("and the nav only offers what this login can open",
  shell.includes("mayOpen(n.href)"), true);
check("and no screen asks the bare role any more",
  /canOpen\(role,/.test(shell), false);

/* ====================================== sending stays simulated */

section("Sending is still simulated");

const outboxLib = lib("outbox.ts");
// Declared in sending.ts, which carries no directive so that a server route
// can read the real value rather than a client reference proxy. See the
// client boundary section below: a proxy is truthy, and this flag is asked
// for by negation, so every dry run would have been logged as a real send.
check("there is no real transport", lib("sending.ts").includes("CAN_SEND_FOR_REAL = false"), true);
check("and the outbox still exposes it, so nothing imports it twice",
  outboxLib.includes("CAN_SEND_FOR_REAL"), true);
check("nothing imports a mailer",
  /nodemailer|sendgrid|smtp|resend/i.test(outboxLib + reminders + outbox), false);

/* ------------------------------------------ nothing is handed the raw set ---
 * A screen that scopes its accounts and then hands a component the unscoped
 * invoices leaks everything the tiles above it just hid. It happened: the
 * board showed a relationship manager "0 tenants shown" and, underneath, every
 * billing run in the file and $2.3m of it.
 *
 * Caught by reading the page rather than by calling a function, because the
 * fault was not in any function. Both of them were right.
 */
console.log("\nNo screen hands a component the unscoped data\n");

const BOARD = read("src/app/page.tsx");
check("the board scopes what it gives the billing runs",
      /BillingCycles\s+invoices=\{ds\.invoices\}/.test(BOARD), false);
check("and passes its own scoped list instead",
      /BillingCycles\s+invoices=\{myInvoices\}/.test(BOARD), true);
check("which is derived from scope()",
      /const myInvoices[\s\S]{0,400}scope\(ds\.accounts\)/.test(BOARD), true);

const SIM = read("src/app/simulation/page.tsx");
check("the dry run scopes the file it reads", /scope\(full\.accounts\)/.test(SIM), true);
check("and scopes the already-uploaded one too",
      /scope\(ds\.accounts\)/.test(SIM), true);

// view-tenant-emails was declared and checked nowhere, which reads as
// protection that is not there. Management can open this screen and it shows
// the addresses a reminder would go to.
check("the dry run asks whether addresses may be shown",
      /can\("view-tenant-emails"\)/.test(SIM), true);

// Downloading is generate-reports; sending is send-reminders. canAct is the
// latter, and gating the download on it left Management able to read every
// report and download none, including the one addressed to them.
const REPORTS = read("src/app/reports/page.tsx");
check("downloading a report asks the reports permission",
      /disabled=\{!can\("generate-reports"\)\}/.test(REPORTS), true);
/* Emailing one is email-reports. It rode on canAct, the reminder permission,
   which held the same roles until 0029 split the tasks: then an officer given
   only the first reminder could email every report. */
check("and emailing one asks the reports permission, not the reminder one",
      REPORTS.includes('const mayEmail = can("email-reports")') &&
        /disabled=\{!mayEmail\}/.test(REPORTS) && !/disabled=\{!canAct/.test(REPORTS), true);

/* --------------------------------- a described column is not a built one ---
 * Risk Exposure sat in the manager report for weeks as a column with a label,
 * a note explaining its absence, and `riskExposure: null` written into every
 * row by hand. It read as built. This fails if it goes back to that.
 */
console.log("\nRisk Exposure is computed, not hardcoded\n");

const reportsLib = lib("reports.ts");
check("the formula exists as a function",
      /export function riskExposure\(/.test(reportsLib), true);
check("and the manager report calls it",
      /riskExposure:\s*riskExposure\(/.test(reportsLib), true);
check("no row writes the value in by hand",
      /riskExposure:\s*null,/.test(reportsLib), false);
check("nor the deposit beside it",
      /securityDeposit:\s*null,/.test(reportsLib), false);
check("the builder takes a deposit source",
      /depositsHeld/.test(reportsLib), true);

/* ------------------------------ the dry run shows the whole of MES's cycle ---
 * Three things were in MES's workflow and absent from the walkthrough: the
 * billing runs the deadlines are counted from, the choice of which managers
 * get the 16th, and the fact that a report is uploaded three times a month
 * rather than once. All three were built elsewhere or described and not done,
 * which is exactly the failure this file exists to catch.
 */
console.log("\nThe dry run walks MES's whole cycle\n");

const SIMP = page("simulation");
const BILLING = read("src/components/BillingCycles.tsx");

check("the billing runs table is a shared component", BILLING.length > 0, true);
check("the board uses it", BOARD.includes("<BillingCycles"), true);
check("and so does the dry run", SIMP.includes("<BillingCycles"), true);
check("neither keeps its own copy of the table",
      /function BillingCycles\(/.test(BOARD + SIMP), false);
check("the dry run passes its own scoped lines, not the whole file",
      /<BillingCycles invoices=\{pipeline\.invoices\}/.test(SIMP), true);

check("the 16th offers the manager picker", SIMP.includes("<RmPicker"), true);
check("and only on the 16th", /nextDay === 16 && /.test(SIMP), true);
check("the choice reaches the plan", /planFor\(pipeline, state, nextDay, rms\)/.test(SIMP), true);
check("and reaches the run", /runDay\(pipeline, state, nextDay, rms\)/.test(SIMP), true);

const CYC = lib("cycle.ts");
check("the cycle resolves the choice in one place", /export function rmsFor\(/.test(CYC), true);
check("untouched still means everybody", /if \(rms === null\) return all;/.test(CYC), true);

// MES's row 28 names RM among the reports that can be emailed. The dropdown
// was built from the five charge tabs, so the manager sheets could be read and
// sent to nobody.
check("the report dropdown includes the manager sheets",
      /\.\.\.managerReports,/.test(REPORTS), true);

/* ------------------------ the deposit reaches the screens, not just a test ---
 * Risk Exposure has been described and not computed once already. The deposit
 * feeding it can fail the same way: a reader that works, called by nothing.
 */
console.log("\nThe deposit reaches the reports\n");

const reportsLib2 = lib("reports.ts");
check("the ledger reader exists",
      /export function depositsFromLedger\(/.test(reportsLib2), true);
check("a spent deposit is not counted as held",
      /if \(total > 0\) held\.set\(key, total\);/.test(reportsLib2), true);
check("the pipeline reads it", /depositsFromLedger\(invoices\)/.test(lib("pipeline.ts")), true);
check("and hands it to the manager reports",
      /depositsHeld,\n\s*\);/.test(lib("pipeline.ts")), true);
check("the reports screen reads it too",
      /depositsFromLedger\(ds\.invoices\)/.test(REPORTS), true);

// The notes on those two columns said no source existed. It does now, and a
// note claiming otherwise is worse than none.
check("the deposit column no longer says it has no source",
      /until MES name a source for it/.test(reportsLib2), false);
check("nor does risk exposure",
      /is in none of their files/.test(reportsLib2), false);

/* ------------------------- the checks screen runs the tested code, not a copy ---
 * The whole value of showing these to a client is that they are the same
 * cases the build runs. A second copy of the operations in the page would
 * agree until the day somebody moved a boundary in one of them.
 */
section("The checks screen and the build share one copy");

const CHECKS = lib("checks.ts");
const CHECKS_PAGE = page("checks");
const RUNNER = read("scripts/run-cases.mts");

check("the operations live in the library", /export const PURE_OPS/.test(CHECKS), true);
check("the screen runs them from there", CHECKS_PAGE.includes('from "@/lib/checks"'), true);
check("and the build runs the same ones",
      /PURE_OPS/.test(RUNNER) && RUNNER.includes("src/lib/checks.ts"), true);
check("the screen keeps no operations of its own",
      /const (ops|PURE_OPS)\s*[:=]/.test(CHECKS_PAGE), false);
// The generated report is the strongest evidence here, so it must not be the
// part that quietly stops running.
check("the generated report's cases live in the library too",
      /export function dataOps\(/.test(CHECKS), true);
check("the screen fetches that report and parses it",
      CHECKS_PAGE.includes("/test-data/AR Test Data.xlsx"), true);
check("through the same reader an upload goes through",
      CHECKS_PAGE.includes("parseAgingDetail("), true);
check("and the build answers them from the same factory",
      /\.\.\.dataOps\(/.test(RUNNER), true);
check("the runner keeps no second copy of them",
      /newBucketOn:/.test(RUNNER), false);

check("one case file, published so both can read it",
      RUNNER.includes('"public", "test-cases.csv"'), true);
check("the screen fetches that same file",
      CHECKS_PAGE.includes('fetch("/test-cases.csv")'), true);

// A screen that quietly counted what it could not run as a pass would be
// worse than no screen.
check("cases needing the workbook are named, not counted as passes",
      /export function needsTheFile\(/.test(CHECKS), true);
check("and the screen says so on its face",
      CHECKS_PAGE.includes("Needs the file"), true);
check("it does not claim to be the gate",
      CHECKS_PAGE.includes("npm run test:cases"), true);

/* ------------------ a screen must not contradict the panel beside it ---
 * Two faults of the same shape, both visible on the reports screen at once.
 *
 * The scheduled Security deposit report called depositReport without the
 * uploaded lines. That function falls back to the bundled sample data when it
 * is given none, so it did not fail: it looked for this month's deposits in
 * the demo file, found none, and said "0 rows". The panel directly beneath it
 * had passed the upload and was showing the deposit correctly.
 *
 * And the note under the manager reports counted MANAGER_UNAVAILABLE, a
 * constant, so it went on saying two columns "cannot be filled from any file
 * MES have sent" while the sheet beside it filled them.
 */
section("The reports screen reads the upload, not the sample data");

const REP = page("reports");
check("the scheduled report is built from the uploaded lines and managers",
      /buildReport\(r\.id, accounts, ds\.invoices, ds\.managers\)/.test(REP), true);
check("and so is the preview of it",
      /buildReport\(report\.id, accounts, invoices, managers\)/.test(REP), true);
check("buildReport requires them rather than defaulting",
      REP.includes("invoices: Invoice[],"), true);
check("no call is left without them",
      /buildReport\([^)]*accounts\)/.test(REP), false);

check("the empty-column note counts the rows that were built",
      /depositRows === 0/.test(REP), true);
check("and not a constant list of columns",
      /MANAGER_UNAVAILABLE\.length > 0/.test(REP), false);
check("it says how many rows were filled when some were",
      REP.includes("of {managerRowCount} rows"), true);

section("Chased to the end names the months, not just a count");

const CHASED_PAGE = page("chased");
const CHASED_LIB = lib("chased.ts");
check("the screen exists", CHASED_PAGE.length > 0, true);
check("it runs the shared logic", CHASED_PAGE.includes('from "@/lib/chased"'), true);
check("and scopes, so a manager sees only their own",
      CHASED_PAGE.includes("scope(ds.accounts)"), true);
check("the months are listed, not summed",
      CHASED_PAGE.includes("row.months.map"), true);
check("the unbroken run is worked out once, in the library",
      /export function longestStreak\(/.test(CHASED_LIB), true);
check("a client who has paid drops off rather than being closed by hand",
      CHASED_LIB.includes("if (outstanding <= 0) continue;"), true);
check("a cycle is recognised by the fee MES raise on the 16th",
      CHASED_LIB.includes('"Late Payment Fee"'), true);

/* -------------------------------- a screen nobody can reach is not shipped ---
 * Chased to the End was built, routed, permitted and tested, and had no link
 * in the navigation, because the script that was supposed to add one aborted
 * before it wrote that file. Every suite passed. The page simply did not
 * exist as far as anybody using the app was concerned.
 *
 * The auth suite already walks src/app to catch a route left unguarded. This
 * walks it to catch a route left unreachable, which is the same kind of fault
 * from the other side.
 */
section("Every screen has a way to reach it");

const SHELL_SRC = read("src/components/Shell.tsx");
const LINKED = new Set(
  Array.from(SHELL_SRC.matchAll(/href:\s*"([^"]+)"/g)).map((m) => m[1]),
);

// Reached by being signed out, so it is never in a navigation meant for
// somebody who is signed in.
const NOT_IN_NAV = new Set(["/login"]);

const appDirs = readdirSync(path.join(HERE, "..", "src", "app"), {
  withFileTypes: true,
})
  .filter((d) => d.isDirectory() &&
    existsSync(path.join(HERE, "..", "src", "app", d.name, "page.tsx")))
  .map((d) => `/${d.name}`);

const unreachable = appDirs.filter(
  (r) => !LINKED.has(r) && !NOT_IN_NAV.has(r),
);

check("no screen is left with no link to it",
      unreachable.join(", ") || "none", "none");
check("the board is linked", LINKED.has("/"), true);
check("and so is Chased to the End", LINKED.has("/chased"), true);

/* ------------------------------ the one secret that would actually matter ---
 * The service role key bypasses every policy in 0002_security.sql. A
 * relationship manager who got hold of it could read all 190 tenants, their
 * balances and their addresses.
 *
 * So the check is not "is it handled carefully" but "can it reach a browser at
 * all". Anything under src/app that is a client component, and anything in
 * src/lib without the server-only import, must never name it.
 */
section("The service role key cannot reach the browser");

const SERVER_CLIENT = lib("supabase-server.ts");
check("the server client declares itself server-only",
      /^import "server-only";/m.test(SERVER_CLIENT), true);
check("and it is the only place the service key is read",
      SERVER_CLIENT.includes("SUPABASE_SERVICE_ROLE_KEY"), true);

const BROWSER_CLIENT = lib("supabase.ts");
check("the browser client never names the service key",
      BROWSER_CLIENT.includes("SERVICE_ROLE"), false);

const appFiles = [];
(function walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full);
    else if (/\.tsx?$/.test(e.name)) appFiles.push(full);
  }
})(path.join(HERE, "..", "src"));

const leaks = appFiles.filter((f) => {
  const src = readFileSync(f, "utf8");
  if (!src.includes("SUPABASE_SERVICE_ROLE_KEY")) return false;
  if (f.endsWith("supabase-server.ts")) return false;
  /*
   * state.ts uses the key as an HMAC secret rather than to reach the database,
   * signing the value Google hands back so a stored refresh token cannot be
   * filed against somebody else's account. Allowed because it is server-only,
   * which is asserted just below rather than assumed: the danger this guard
   * exists for is the key reaching a browser, and a server-only file cannot.
   */
  if (f.endsWith(path.join("mail", "state.ts"))) return false;
  // A route or server component may use it, but only through the guarded
  // client, never by reading the variable itself.
  return true;
});
check("no other file reads the service key",
      leaks.map((f) => path.basename(f)).join(", ") || "none", "none");
check("and the one file allowed to borrow it is server-only",
      read("src/lib/mail/state.ts").startsWith('import "server-only"'), true);

const clientsImportingServer = appFiles.filter((f) => {
  const src = readFileSync(f, "utf8");
  return src.startsWith('"use client"') && src.includes("supabase-server");
});
check("no client component imports the server client",
      clientsImportingServer.map((f) => path.basename(f)).join(", ") || "none",
      "none");

// An import that half succeeded and said nothing is the failure this phase
// exists to avoid.
const ROUTE = read("src/app/api/upload/route.ts");
check("the upload route exists", ROUTE.length > 0, true);
check("it maps through the tested mapper", ROUTE.includes("toImportPayload"), true);
check("it refuses a report it cannot map completely",
      /if \(!payload\)/.test(ROUTE), true);
check("and calls the import function rather than writing tables itself",
      ROUTE.includes('rpc("import_ar_report"'), true);
check("it never inserts into a table directly",
      /\.from\(["']/.test(ROUTE), false);

/* ------------------------------------------------- the activity log ----- */

console.log("\nWhat an officer did reaches the database");

const STORE = read("src/lib/store.ts");
const ACTIVITY = read("src/app/api/activity/route.ts");
const SHELL = read("src/components/Shell.tsx");

check("the activity route exists", ACTIVITY.length > 0, true);
check("it maps through the tested mapper",
      ACTIVITY.includes("callToRow") && ACTIVITY.includes("callsFromRows"), true);
check("it establishes who is asking first",
      /identify\(request\)/.test(ACTIVITY), true);

/*
 * The one that would not show up as a broken screen. A store that keeps
 * writing to local storage and never posts looks completely normal: every
 * screen renders, the officer sees their own calls, and the database stays
 * empty. Only the colleague who cannot see them ever finds out.
 */
for (const fn of ["recordCall", "recordEmails", "recordPromise", "markPromiseConfirmed"]) {
  const from = STORE.indexOf(`export function ${fn}`);
  const rest = STORE.slice(from);
  const end = rest.indexOf("\nexport ", 1);
  check(`${fn} posts what it writes`,
        /mirror\(/.test(end > 0 ? rest.slice(0, end) : rest), true);
}

/* The counting moved from a bare increment to a set of ids, so that a record
   which turns out to have saved can stop being counted. The rule it enforces
   is unchanged: a failure is never silent. */
check("a record that did not reach the server is counted, not swallowed",
      STORE.includes("function noteUnsaved(") &&
        (STORE.match(/noteUnsaved\(/g) ?? []).length >= 3, true);
check("and the count is shown on every screen",
      SHELL.includes("useSync()") && SHELL.includes("sync.unsaved"), true);
check("the log is loaded when somebody signs in",
      SHELL.includes("hydrateActivity()"), true);

/*
 * Append only, the same rule audit_log follows. A call logged wrongly is
 * corrected by logging what happened next, not by editing history so that the
 * first call reads as though it never occurred.
 */
check("history cannot be rewritten through this route",
      /export async function (DELETE|PATCH|PUT)/.test(ACTIVITY), false);

/*
 * Whether a send was real is the build's fact, not the caller's claim. A
 * browser that could say a dry run was genuine would make the two
 * indistinguishable once CAN_SEND_FOR_REAL is finally turned on.
 */
check("a simulated send cannot be reported as a real one",
      ACTIVITY.includes("!CAN_SEND_FOR_REAL"), true);

/* ---------------------------------------- the client boundary ----------- */

console.log("\nServer code never reaches across the client boundary");

/*
 * The fault this was written for made every signed-in person a stranger.
 *
 * api-auth.ts imported ROLE_TO_DB from supabase-auth.ts, which begins
 * "use client". Next.js did exactly what that asks: it treated the module as a
 * client boundary and gave the server a reference proxy instead of the object.
 * Object.entries() on a proxy produced an empty map, every role read as one the
 * build did not know, and every request came back 403.
 *
 * Nothing caught it. The types were right, the values were right, and the
 * tests that talk to PostgREST with the service role key never pass through
 * identify() at all. It took signing in over HTTP to see it.
 */
const CLIENT_MODULES = new Set(
  readdirSync(LIB)
    .filter((f) => /\.tsx?$/.test(f))
    .filter((f) => readFileSync(path.join(LIB, f), "utf8").startsWith('"use client"'))
    .map((f) => f.replace(/\.tsx?$/, "")),
);

const serverFiles = appFiles.filter((f) => {
  const src = readFileSync(f, "utf8");
  return (
    src.includes('import "server-only"') ||
    /\/api\/[^/]+\/route\.ts$/.test(f.split("\\").join("/"))
  );
});

/*
 * Only what survives compilation counts. `import type` is erased, so a server
 * module naming a client module's types never reaches across anything at run
 * time, and flagging it would train people to ignore this check.
 */
const IMPORT = /\bimport\s+(type\s+)?([\s\S]*?)\s+from\s+"(?:@\/lib|\.)\/([\w-]+)(?:\.tsx?)?"/g;

const crossings: string[] = [];
for (const f of serverFiles) {
  const src = readFileSync(f, "utf8");
  for (const m of src.matchAll(IMPORT)) {
    const wholeImportIsTypes = Boolean(m[1]);
    const named = (m[2] ?? "").trim();

    /*
     * `import { type CallLog }` is erased too, but `import { type X, y }` is
     * not: y still crosses at run time. So an import counts as safe only when
     * every name in it is marked, not when any of them is.
     */
    const everyNameIsAType =
      wholeImportIsTypes ||
      (named.startsWith("{") &&
        named
          .replace(/[{}]/g, "")
          .split(",")
          .filter((x) => x.trim().length > 0)
          .every((x) => /^\s*type\s/.test(x)));

    if (everyNameIsAType) continue;
    if (CLIENT_MODULES.has(m[3])) crossings.push(`${path.basename(f)} -> ${m[3]}`);
  }
}

check("no server module imports a \"use client\" one",
      crossings.join(", ") || "none", "none");

/*
 * And the map itself lives somewhere both sides can have it, carrying neither
 * directive. A file that grew one would put the fault straight back.
 */
/*
 * The first line only. These files talk about "use client" at length in their
 * own comments, and an earlier version of this check read the whole file and
 * failed on its own prose.
 */
const firstLine = (p: string) => read(p).split(/\r?\n/)[0]?.trim() ?? "";

for (const shared of ["src/lib/roles.ts", "src/lib/sending.ts"]) {
  check(`${path.basename(shared)} carries no directive`,
        read(shared).length > 0 &&
          !/^"use client"|^"server-only"/.test(firstLine(shared)),
        true);
}

/* ------------------------------------------------ the schedule ---------- */

console.log("\nThe schedule runs the month, it does not reimplement it");

const CRON = read("src/app/api/cron/route.ts");

check("the cron route exists", CRON.length > 0, true);
check("it asks the tested library what the day does",
      CRON.includes("runDay(") && CRON.includes("planFor("), true);

/*
 * The fault this is here for would not look like a fault. A route that decided
 * for itself who gets charged on the 16th would run, write plausible rows, and
 * disagree with the simulation screen by some tenants nobody would think to
 * count. Both would look right on their own.
 */
check("it does not decide for itself who is overdue",
      /buildQueue\(|overdueTotal\(|\.filter\([^)]*bucket/.test(CRON), false);
check("and it does not carry its own fee amount",
      /(=|:)\s*100\b/.test(CRON), false);

/*
 * The whole reason the database had to come first. A cron job has no browser,
 * so anything reading local storage would work on a screen and silently do
 * nothing at 9am on the 16th.
 */
check("it never reaches for the browser",
      /localStorage|useStore|window\./.test(CRON), false);

// Same reader as the screens, so the month cannot run against figures nobody
// can see.
check("it reads the report through the shared reader",
      CRON.includes("newestReport("), true);
check("and /api/dataset reads it the same way",
      read("src/app/api/dataset/route.ts").includes("newestReport("), true);

check("the secret is checked before anything is read",
      CRON.indexOf("authorised(request)") < CRON.indexOf("newestReport("), true);
check("and a missing secret refuses rather than allows",
      /if \(!secret\) return false;/.test(CRON), true);

/*
 * Running twice must not charge twice. Vercel does not promise exactly once
 * and a person may call this by hand.
 */
check("a rerun cannot raise the fee twice",
      CRON.includes("ignoreDuplicates: true"), true);
check("and cannot write a second letter to the same tenant",
      CRON.includes("letterId("), true);

/*
 * A letter is written as a dry run and only becomes a real send once one has
 * genuinely left. The order matters: recorded first, attempted second, so a
 * letter that goes out and then fails to be written down is impossible. The
 * flag cannot be set optimistically, which is the direction that cannot be
 * checked afterwards.
 */
check("a letter is recorded as a dry run before anything is attempted",
      CRON.includes("was_simulated: true"), true);
check("and only becomes a real send once one has left",
      /if \(outcome\.sent\)[\s\S]{0,900}was_simulated: false/.test(CRON), true);
check("the schedule sends as nobody, so it uses the nominated account",
      /senderFor\(db, null\)/.test(CRON), true);

/* ------------------------------------------------------ the mailbox ----- */

console.log("\nNothing can send without going past the gate");

const GATE = read("src/lib/mail/connector.ts");
const GMAIL = read("src/lib/mail/gmail.ts");
const MAIL = read("src/lib/mail/index.ts");
const SEND = read("src/app/api/send/route.ts");

check("the connector interface exists", GATE.length > 0, true);
check("off is the default", GATE.includes('return "off";'), true);

/*
 * The one that would send real debt letters because somebody typed one
 * character wrong. A mode read as a boolean, or matched loosely, would turn
 * "eveyone" into everyone.
 */
check("a mode is matched exactly, not loosely",
      /v === "everyone"/.test(GATE) && /v === "allowed"/.test(GATE), true);

/*
 * The rails live at the bottom, in the one place every send passes through,
 * so a caller added later inherits them without having to know they exist.
 */
check("the gate is applied inside the connector, not by its callers",
      GMAIL.includes("mayLeave("), true);
check("and an unmerged field stops a letter",
      GATE.includes("did not merge"), true);
check("and an empty one does too", GATE.includes("came out empty"), true);

// The transport holds a password and opens sockets.
check("the transport declares itself server-only",
      GMAIL.startsWith('import "server-only"'), true);
check("and so does the chooser", MAIL.startsWith('import "server-only"'), true);

const mailFiles = appFiles.filter((f) => {
  const src = readFileSync(f, "utf8");
  return src.startsWith('"use client"') && /lib\/mail|nodemailer/.test(src);
});
check("no screen imports the mailbox",
      mailFiles.map((f) => path.basename(f)).join(", ") || "none", "none");

check("the App Password is never logged",
      /console\.(log|warn|error)\([^)]*appPassword/.test(GMAIL + MAIL), false);

// Sending is at least as consequential as replacing a month's figures.
/* The roles that may send reminders, which are the roles that may upload,
   and since 0029 only the letters and dormitories that login was given -
   checked for every letter before any of them goes. */
check("only the roles that may send reminders may send",
      SEND.includes('can(who.caller.role, "send-reminders")'), true);
check("each letter is checked against the login's tasks before any goes",
      SEND.includes("letters.find((l) => !callerMaySend(who.caller, l.templateId ?? null))"), true);
check("and against the login's dormitories",
      SEND.includes("await ownsTenants(db, who.caller, letters.map((l) => l.tenantId))"), true);
check("both before the first send",
      SEND.indexOf("ownsTenants(db, who.caller") < SEND.indexOf("for (const letter of letters)"), true);
check("a real send is recorded as real",
      SEND.includes("was_simulated: false"), true);
check("and a send that could not be recorded says so rather than passing quietly",
      SEND.includes("Sent, but not recorded"), true);

/*
 * Forty in parallel would hit Google's rate limit as one burst, which locks
 * sending for about a day rather than failing politely. On the 21st that is
 * the final notice reaching some tenants and not others.
 */
check("letters go one at a time", /for \(const letter of letters\)/.test(SEND), true);

/*
 * The wording saved on Settings is what the automatic run sends, to every
 * tenant. There is no per-tenant edit left for it to read.
 */
const CRON_SRC = read("src/app/api/cron/route.ts");
check("the 9am run reads the wording saved on Settings",
      CRON_SRC.includes("readLetterWording(db)") && CRON_SRC.includes("renderWording(plannedLetter.stage, wording[plannedLetter.stage], context)"), true);
check("and no longer reads per-tenant letter edits", CRON_SRC.includes("letter_edits") || CRON_SRC.includes("loadLetterEdits"), false);
const WORDING_ROUTE = read("src/app/api/settings/wording/route.ts");
check("changing the wording is limited to the roles that may edit it",
      WORDING_ROUTE.includes('can(who.caller.role, "edit-templates")'), true);
check("and is written to the audit log",
      read("src/lib/letter-wording-server.ts").includes('action: "settings.letter_wording"'), true);
check("a reminder sent by hand uses the same saved wording",
      read("src/app/reminders/page.tsx").includes('letterWording.wording["first-reminder"]'), true);
const COMPOSER = read("src/components/HandComposer.tsx");
check("a letter written by hand starts in the saved wording",
      COMPOSER.includes("renderWording(s, wording[s]"), true);
check("and is sent through the server, counted as that reminder for the tenant's bills",
      COMPOSER.includes("sendLetters([") && COMPOSER.includes('"final-21st" : "reminder-7th"') && COMPOSER.includes("billedOn: bills.map"), true);
check("the By hand tab offers it",
      read("src/components/ManualSend.tsx").includes("<HandComposer"), true);
check("Settings shows the Email wording tab",
      read("src/app/settings/page.tsx").includes('{ key: "wording", label: "Email wording" }'), true);

/* ---------------------------------------------- what changed ------------ */

console.log("\nComparison reads two reports the way MES read them");

const MOVE = read("src/lib/movement.ts");
const MOVE_ROUTE = read("src/app/api/movement/route.ts");
const MOVE_PAGE = read("src/app/movement/page.tsx");

check("the comparison library exists", MOVE.length > 0, true);
check("the screen runs it rather than its own copy",
      MOVE_ROUTE.includes("compareReports(") && MOVE_ROUTE.includes("chronic("), true);
check("and the screen asks the route rather than comparing in the browser",
      MOVE_PAGE.includes("/api/movement"), true);

/*
 * MES's rule, and the one that would be most embarrassing to get backwards: a
 * tenant absent from the newer report has paid in full. Read the other way
 * they stay on the call list and get rung about money already sent.
 */
check("a settled tenant is recognised, not treated as missing",
      MOVE.includes('"settled"'), true);

/*
 * Never cross-file arithmetic. A balance that fell by 2,000 does not mean
 * 2,000 arrived: they may have paid 5,000 and been billed 3,000 in between.
 * No field anywhere may claim an amount was paid.
 */
check("nothing claims to know an amount paid",
      /\b(amountPaid|paidAmount|payment)\b/i.test(code("src/lib/movement.ts")), false);
check("the change is named for what it is",
      MOVE.includes("changedBy"), true);

// Two reports the wrong way round turn every settlement into a new debt.
check("the route refuses a backwards comparison rather than swapping it",
      MOVE_ROUTE.includes("is newer than"), true);
check("and orders reports by report date, not upload time",
      MOVE_ROUTE.includes("reportDates("), true);

/*
 * "Nobody is stuck" and "not enough history to tell" look the same on screen
 * and mean opposite things.
 */
check("the screen says how much history it could see",
      MOVE_PAGE.includes("chronicAcross") && MOVE_PAGE.includes("Not enough history"), true);

// One report is a system used once, not a failure, and not everybody paying.
check("one stored report explains itself instead of showing an empty table",
      MOVE_ROUTE.includes("nothing to compare it with"), true);

check("the screen scopes what it shows",
      MOVE_PAGE.includes("scope(ds.accounts)"), true);


/*
 * The mailbox is reachable from where the question occurs.
 *
 * Sent Mail and Reminder Emails are where somebody first notices nothing has
 * gone out. Making them walk to Settings to find out why is how a system ends
 * up with people assuming it is broken.
 */
check("Sent Mail shows the mailbox state",
      page("outbox").includes("<MailboxStrip"), true);
check("and so does Reminder Emails",
      page("reminders").includes("<MailboxStrip"), true);
check("both read it from the one component, not their own copy",
      read("src/components/MailAccounts.tsx").includes("function useMailbox()"), true);
check("and the strip keeps quiet when there is nothing wrong",
      read("src/components/MailAccounts.tsx").includes("if (active && status.ready && !active.lastError) return null;"), true);


/*
 * The client secret goes in and never comes back.
 *
 * A form that showed it back would put it in a browser, in whatever that
 * browser remembers, and in any log that captures a response body. There is
 * no reading it once it is in: it is replaced, not edited.
 */
const CLIENT_ROUTE = code("src/app/api/mail/client/route.ts");

check("the client route exists", CLIENT_ROUTE.length > 0, true);
check("it never selects the secret",
      /select\([^)]*client_secret/.test(CLIENT_ROUTE), false);
/* The screen that set it (Settings > Advanced) was removed on 24 October: the
   client is set once, and the setup card only showed developer detail. */
check("and no screen asks for it back",
      existsSync(path.join(process.cwd(), "src/components/GoogleClient.tsx")), false);

// Swapping the client points every future sign in at a different Google
// project, so it is an administrator's decision and it leaves a trace.
check("only an administrator may change it",
      CLIENT_ROUTE.includes("admin(who.caller.role)"), true);
check("and the change is recorded",
      CLIENT_ROUTE.includes("Changed the Google sign in client"), true);

/*
 * The button and the callback must agree about which Google project they are
 * talking to. Disagreeing produces a sign in that starts and cannot finish,
 * with an error that explains nothing.
 */
check("the connect route and the callback ask for the client the same way",
      read("src/app/api/mail/connect/route.ts").includes("clientFor(") &&
        read("src/app/api/mail/callback/route.ts").includes("clientFor("), true);
check("and the stored client wins over the environment",
      read("src/lib/mail/google-oauth.ts").includes("const stored = await storedClient"), true);


/*
 * The contact list reaches the database.
 *
 * It did not, for a long time, and the omission looked like nothing: the
 * screen read the file, linked the addresses, showed them and reported
 * success. They lived in one browser until the next load, at which point the
 * screens fetched contacts from the server and the uploaded ones were gone.
 */
check("the upload screen sends the contact list it parsed",
      code("src/app/upload/page.tsx").includes('r.kind === "contact-list"') &&
        /storeDataset\([\s\S]{0,200}uploaded/.test(code("src/app/upload/page.tsx")), true);
check("storeDataset puts it in the request",
      /body: JSON\.stringify\(\{[\s\S]{0,260}contacts,/.test(code("src/lib/dataset.ts")), true);
check("the route passes it to the mapper",
      code("src/app/api/upload/route.ts").includes("body.contacts ?? null"), true);
check("and the mapper sends it to the import",
      code("src/lib/to-database.ts").includes("p_contacts"), true);

/*
 * Absent and empty mean different things. An upload with no contact list must
 * leave the stored addresses alone; an empty list would be a claim that MES
 * have no addresses at all, and there is no case where uploading an AR report
 * should mean that.
 */
check("no list given means null, not an empty list",
      code("src/lib/to-database.ts").includes("p_contacts: contacts"), true);


/*
 * An empty database must read as empty.
 *
 * The screens render from local storage first and are replaced only by a good
 * response, which is right when the server cannot be reached and was wrong
 * when it replied "nothing stored": the figures stayed up after the rows
 * behind them were gone. Somebody who clears the database and still sees
 * 2.78m has been told the opposite of the truth.
 */
const DS = code("src/lib/dataset.ts");

/*
 * Strengthened. This asked that a server holding no report cleared an
 * UPLOADED copy, which left the sample standing — and the sample is MES's own
 * August export, so somebody who cleared the database saw 190 tenants and
 * 2.78m and concluded the reset had failed. Now nothing is kept: a reachable
 * server saying "nothing stored" is the whole answer.
 */
check("a server holding no report clears whatever was on screen",
      /commit\(EMPTY\);\s*setState\(\{ loading: false, serverError: null, origin: "empty" \}\)/.test(DS),
      true);
check("not merely an uploaded copy, leaving the sample up",
      /if \(active\.source === "uploaded"\) commit\(EMPTY\)/.test(DS), false);
check("and empty is a state of its own, not a kind of sample",
      DS.includes('source: "empty"'), true);
check("neither sample nor empty is kept in the browser",
      /next\.source === "sample" \|\| next\.source === "empty"/.test(DS), true);

/*
 * The distinction that matters: a server that cannot be reached must still
 * leave the figures up, because two people working from their own copy is the
 * situation the database was introduced to end.
 */
/*
 * Checked as behaviour rather than as a literal, because the code reaches it
 * through a ternary and an earlier version of this test looked for a string
 * that was never written.
 *
 * A failure reports itself and leaves the figures alone. Only the explicit
 * "nothing stored" answer clears them, and EMPTY must appear exactly once for
 * that reason.
 */
check("a server that cannot be reached says so",
      /serverError: body\.error \?\? `The server answered/.test(DS), true);
check("and leaves the figures alone",
      (DS.match(/commit\(EMPTY\)/g) ?? []).length, 1);


/* ------------------------------------- one screen, one meaning of overdue - */

console.log("\nThe tiles and the billing runs agree about what is overdue");

/*
 * They did not. The tile counted money out of the Current bucket, and the
 * billing runs counted anything past fourteen days from its billing date. The
 * two disagree because MES issue due dates at fifteen days, not fourteen, so
 * the board said 47,100 needed chasing while the line beneath the same table
 * said 58,100 was past its credit period. A tenant billed on the 31st read as
 * Current in their own row and overdue in their billing run.
 *
 * Checked as arithmetic against a real file rather than by reading the source,
 * because the fault was two correct functions disagreeing, and nothing about
 * either one looks wrong on its own.
 */
{
  const XLSX = await import("xlsx");
  const { parseAgingDetail } = await import("../src/lib/aging-detail.ts");
  const { billingCycles } = await import("../src/lib/billing-cycles.ts");
  const { kpis } = await import("../src/lib/data.ts");
  const { buildPipeline } = await import("../src/lib/pipeline.ts");

  const sample = path.join(
    HERE, "..", "AR Automation-20260903T201835Z-1-001", "AR Automation",
    "3. CustomA_RAgingDetail-WithDescription.xlsx",
  );

  if (existsSync(sample)) {
    const ar = parseAgingDetail(XLSX.read(readFileSync(sample), { type: "buffer" }));
    const p = buildPipeline(ar.accounts, ar.invoices, ar.asOf, ar.entity, []);
    const tile = kpis(p.accounts).overdue;
    const runs = billingCycles(ar.invoices, ar.asOf).cycles.reduce((n, c) => n + c.overdue, 0);
    check("the two totals match on MES's own export",
          Math.abs(tile - runs) < 0.01, true);
    if (Math.abs(tile - runs) >= 0.01) {
      console.log(`        tile ${tile.toFixed(2)} vs runs ${runs.toFixed(2)}`);
    }
  } else {
    check("MES's export is present to check against", false, true);
  }
}

// Read off MES's own bucket rather than a threshold written here a second time.
check("a run reads the line's own bucket rather than recomputing the boundary",
      lib("billing-cycles.ts").includes('inv.bucket.trim().toLowerCase() !== "current"'), true);

// Simplified on 25 October to what is owed and when it is chased. The
// reminder days come from Settings, not from numbers written in the table.
check("the billing runs table shows each run's two reminder days, from Settings",
      read("src/components/BillingCycles.tsx").includes("reminderDatesFor(c.billedOn, days)") &&
        read("src/components/BillingCycles.tsx").includes("useReminderWindow()"), true);


/* -------------------------------------- a month where everybody paid ----- */

console.log("\nA report with nothing in it is not automatically a broken one");

/*
 * It used to be. A report with no charge lines was rejected outright, which
 * meant the one month MES finally collected everything would be the month they
 * could not upload. The best outcome their whole process aims at was the one
 * the system refused to record.
 *
 * It is still refused when the file does not look like an AR export at all,
 * because the other way to get an empty report is the wrong file or an export
 * that failed, and importing that would replace a month of real figures with
 * nothing.
 */
const AGING = lib("aging-detail.ts");

check("an empty report that looks like an AR export is a warning",
      AGING.includes("every client has paid and there is nothing to chase"), true);
check("and one that does not is still an error",
      AGING.includes("this does not look like an AR"), true);
check("the two are told apart by the header and the date",
      AGING.includes("headerAt !== -1 && asOf !== null"), true);


/* ------------------------------------- the server must not read a cache -- */

console.log("\nServer reads go to the database, not to Next's cache");

/*
 * The fault this guards against showed no error anywhere.
 *
 * Next.js replaces global fetch and caches GET responses in a store that
 * outlives the request and, on Vercel, outlives the deployment. supabase-js
 * reads through that fetch, so a select becomes a cached document. The
 * database was emptied for testing, the empty report list was cached, and
 * after that every upload saved and disappeared on the next load: the tables
 * held two months while /api/dataset kept replaying the empty answer.
 *
 * It survived a long look because counts still worked. A count is a HEAD
 * request and HEAD is not cached, so the same request could count eight rows
 * and list none. It cannot be reproduced in development either, because the
 * cache is per build and short lived there.
 *
 * Checked as text rather than by behaviour on purpose: the behaviour only
 * differs on Vercel, so a test that ran the code would pass everywhere and
 * catch nothing.
 */
const SERVER = lib("supabase-server.ts");

check("the server client is built with its own fetch",
      SERVER.includes("global: {") && SERVER.includes("fetch:"), true);
check("and that fetch refuses the cache",
      SERVER.includes('cache: "no-store"'), true);
check("the reason is written down, not just the flag",
      SERVER.includes("HEAD is not cached"), true);

/* --------------------------- reading a file always says what happened ---- */

console.log("\nReading a file that is already in use still answers");

/*
 * It used to answer with nothing.
 *
 * When the file just read matched the one on screen, the apply card returned
 * null: no button, no sentence, an empty space where the control had been. The
 * green banner further down did say the file was in use, but it is below the
 * fold on a laptop, so what the officer actually saw was a button that had
 * disappeared. Silence is the one response that cannot be told apart from a
 * broken screen, and it was read as one.
 *
 * It also removed the only way to send a report to the database. On screen and
 * stored are different things, and the file most likely to be on screen but
 * unstored is exactly the one this branch caught.
 */
const UPLOAD = read("src/app/upload/page.tsx");

check("an already-applied file is stated, not silently hidden",
      UPLOAD.includes("This is the file every screen is already using"), true);
check("and it no longer renders nothing",
      !UPLOAD.includes("if (alreadyApplied) return null;"), true);
check("saving it again is still possible",
      UPLOAD.includes("Save again"), true);
check("both paths save through one function",
      UPLOAD.includes("async function save(") &&
        UPLOAD.split("storeDataset(").length === 2, true);

/* ----------------------------- the screens say the number they act on ---- */

console.log("\nWhat the screens call overdue is when they start chasing");

/*
 * Five places said "past 30 days" about money the system chases from sixteen.
 *
 * Nothing was miscounted. The overdue total is every bucket outside Current,
 * and Current ends at fifteen days past the due date, so chasing begins at
 * sixteen. The words on top of that figure said thirty, which is a different
 * fortnight and a real one: a tenant twenty days late appeared in the count,
 * in the queue and in the reminder run under a label saying they were past
 * thirty days. Reading that screen to a client, the officer would have been
 * wrong.
 *
 * The boundary itself is asserted in test:behaviour, so that if the bucket
 * rule ever moves, the labels quoting fifteen fail with it rather than quietly
 * becoming the next wrong number.
 */
const HOME = read("src/app/page.tsx");
const COLLECT = read("src/app/collections/page.tsx");
const SETTINGS_PAGE = read("src/app/settings/page.tsx");
const CYCLES = read("src/components/BillingCycles.tsx");
const DATA_LIB = lib("data.ts");

check("the overdue tile does not claim 30 days",
      !HOME.includes("tenants past 30 days"), true);
check("nor does the tenant table's note",
      !HOME.includes("thick line is past 30 days"), true);
check("nor the collections filter",
      !COLLECT.includes("All overdue, past 30 days"), true);
check("nor the money-being-chased tile",
      !COLLECT.includes("Everything past 30 days"), true);
check("nor the automatic sending warning",
      !SETTINGS_PAGE.includes("balance\n            past 30 days"), true);
check("nor the reason shown against a queued tenant",
      !DATA_LIB.includes('"aging-30": "Overdue more than 30 days"'), true);

/*
 * The billing runs column is a separate fault with the same shape. It said
 * "past due" and printed a dash against a run five days past its due date,
 * two columns from the due date itself.
 */
check("the billing runs table no longer says past due",
      !CYCLES.includes("Of that, past due"), true);

check("the billing runs table has five columns, the reminder days among them",
      CYCLES.includes(">First reminder<") && CYCLES.includes(">Final notice<") &&
        !CYCLES.includes("Credit clock"), true);

/* ------------------- the month everybody paid, all the way to the screen -- */

console.log("\nAn empty report survives every layer, not just the first");

/*
 * This was refused five times over, by five separate pieces of code, each
 * written on its own reasonable assumption that a report with nobody in it was
 * a report that had failed to read. Fixing one moved the refusal to the next,
 * and each move looked like the fix had not worked:
 *
 *   the reader          called it an error           -> warning, if it is an AR export
 *   datasetFromResults  wanted at least one account  -> shape decides, not emptiness
 *   checkUpload         raised an error              -> warning, deferring to the reader
 *   toImportPayload     refused "No tenants"         -> allowed when the caller states it
 *   reportDates         only listed dates with rows  -> asks uploads as well
 *
 * They are checked together because that is the lesson: the same assumption
 * was made independently in five places, so a test on any one of them would
 * have passed while the feature stayed broken.
 */
const TO_DB = lib("to-database.ts");
const UPLOAD_ROUTE = read("src/app/api/upload/route.ts");
const DATASET = lib("dataset.ts");
const READ_REPORT = lib("read-report.ts");
const UPLOAD_CHECKS = lib("upload-checks.ts");

check("the mapper can be told a report is genuinely empty",
      TO_DB.includes("nothingOutstanding = false") &&
        TO_DB.includes("accounts.length === 0 && !nothingOutstanding"), true);
check("the route only believes it when nothing arrived",
      UPLOAD_ROUTE.includes("accounts.length === 0 && invoices.length === 0"), true);
check("and the browser says so when it sends one",
      DATASET.includes("nothingOutstanding: d.accounts.length === 0"), true);
check("the report list asks uploads as well as snapshots",
      READ_REPORT.includes('db.from("uploads").select("report_date")'), true);
check("and an empty month does not ask for the invoices of no snapshots",
      READ_REPORT.includes("ids.length === 0"), true);
check("the upload check defers to the reader rather than deciding again",
      UPLOAD_CHECKS.includes("readerRefusedIt"), true);
check("but still speaks up when the reader rejected the file",
      UPLOAD_CHECKS.includes("No client accounts were found"), true);

/* --------------------------- a screen that says "sent" has to have sent --- */

console.log("\nSending a letter means a mail server accepted it");

/*
 * Reminder Emails recorded sends and contacted nothing.
 *
 * It called recordEmails(), which writes "Sent the first reminder" into the
 * store, logs it, and counts it under "Sent so far". Every signal on the
 * screen said the letters had gone, and every one of those signals was the
 * browser describing its own behaviour. The mailbox was never touched. The
 * only place the truth showed was the Sent folder of the connected account,
 * which stayed empty, and the one person who thought to look there.
 *
 * The connector was finished and tested the whole time. /api/send was
 * reachable from exactly one place: the test button in Settings. The screen
 * the entire system exists to drive was the one screen not wired to it. That
 * is the third time in this project the same shape has appeared, so it is
 * guarded rather than fixed and trusted.
 */
const REMINDERS = read("src/app/reminders/page.tsx");
const SENDER = lib("send-letters.ts");

check("the reminders screen sends through the connector",
      REMINDERS.includes("sendLetters("), true);
/* Checked on the import rather than on the text, because the comment above
   the fix names the function it replaced and would otherwise fail this. */
check("and no longer records a send without one",
      !/^\s*recordEmails?,/m.test(REMINDERS) &&
        !/[^a-zA-Z.]recordEmails?\(/.test(REMINDERS.replace(/\/\*[\s\S]*?\*\//g, "")), true);
check("all three senders build the letter the same way",
      REMINDERS.includes("function letterFor("), true);
check("the edited wording is what goes, not the template",
      REMINDERS.includes("subject,\n        body,"), true);
check("the sender reports refusals rather than throwing them away",
      SENDER.includes("blocked") && SENDER.includes("results"), true);
check("and the browser re-reads the log instead of writing its own row",
      SENDER.includes("The server records it, not the browser"), true);
check("the log can be refreshed after a send",
      lib("store.ts").includes("hydrateActivity(force = false)"), true);

/*
 * The route is the only thing that knows whether a letter left, so it is the
 * only thing that may write the row saying one did.
 */
const SEND_ROUTE = read("src/app/api/send/route.ts");
check("only a letter that left is recorded as not simulated",
      SEND_ROUTE.includes("if (outcome.sent) {") && SEND_ROUTE.includes("was_simulated: false"), true);
check("and the record keeps which wording produced it",
      SEND_ROUTE.includes("letter.templateName ??"), true);

/* ------------------------- a fee raised here is a fee this system knows --- */

console.log("\nThe late fee screen knows what this system has raised");

/*
 * It knew only what NetSuite carried.
 *
 * "Fees already charged" counted the Late Payment Fee lines in the uploaded
 * report. A fee raised on the 16th does not reach that report until somebody
 * at MES enters it into NetSuite, so every tenant read "first time" however
 * many months running the system had charged them.
 *
 * Two consequences, and the second is the worse one. The screen offered to
 * charge the same tenant again the next day. And the repeat-defaulter rule,
 * which MES set at three fees, counted zero forever — a rule they asked for
 * that had never once fired.
 *
 * On top of that the button charged nobody: it called recordExport(), which
 * appends a line to the browser's own log, and reported three fees raised for
 * three hundred dollars.
 */
const FEES_PAGE = read("src/app/late-fees/page.tsx");
const RAISER = lib("raise-fees.ts");
const FEE_DATA = lib("data.ts");
const ACTIVITY_ROUTE = read("src/app/api/activity/route.ts");

check("the screen raises fees through the server",
      FEES_PAGE.includes("raiseFees("), true);
check("and no longer reports a raise it did not make",
      !/recordExport\(`Late payment fees[^`]*`\);\s*\n\s*notify/.test(FEES_PAGE), true);
check("the two counts are kept apart on screen",
      FEES_PAGE.includes("raised by us") && FEES_PAGE.includes("billed in NetSuite"), true);
check("a tenant charged this month is left out of the batch",
      FEES_PAGE.includes("!l.raisedThisPeriod"), true);
/*
 * The rule: a tenant already charged this month is kept out of the batch and
 * kept on the screen, with a badge saying why.
 *
 * This read `FEES_PAGE.includes("lines.map")`, which is the name of a variable
 * rather than the rule. Adding a search box to the table renamed it and the
 * guard failed while the behaviour it exists to protect had not moved. So ask
 * the question directly instead: find whatever list the table renders, and
 * require that it is not the batch and does not filter on raisedThisPeriod.
 * Any future rename passes; actually hiding a charged tenant does not.
 */
const feeTableAt = FEES_PAGE.indexOf("No fees would be charged");
const feeTableRendered =
  /\{([\w.]+)\.map\(\(l\) => \(/.exec(FEES_PAGE.slice(feeTableAt))?.[1] ?? "";
/* A paged table renders `x.shown`; the list behind it is what usePaged was given. */
const feeTableSource = feeTableRendered.endsWith(".shown")
  ? new RegExp(`const ${feeTableRendered.slice(0, -".shown".length)} = usePaged\\((\\w+)`)
      .exec(FEES_PAGE)?.[1] ?? ""
  : feeTableRendered;
const feeSourceDecl =
  /*
   * Ends at the dependency array. Ending it at a line reading "  );" overshot
   * the memo by twenty thousand characters and swallowed a raisedThisPeriod
   * belonging to something else entirely, so the guard failed while reporting
   * nothing about the code it was pointed at.
   */
  new RegExp(`const ${feeTableSource} = useMemo\\(([\\s\\S]*?)\\]\\);`)
    .exec(FEES_PAGE)?.[1] ?? "";

check("but is still shown, rather than vanishing from the month",
      FEES_PAGE.includes("chargeable") &&
        feeTableSource !== "" &&
        feeTableSource !== "chargeable" &&
        !feeSourceDecl.includes("raisedThisPeriod"), true);

check("the server builds the fee row itself",
      ACTIVITY_ROUTE.includes('kind === "late-fee"') && ACTIVITY_ROUTE.includes("not a plausible late fee"), true);
check("and a second attempt is ignored, not charged",
      ACTIVITY_ROUTE.includes('"tenant_id,period"') && ACTIVITY_ROUTE.includes("ignoreDuplicates"), true);

check("the repeat-defaulter rule counts both",
      FEE_DATA.includes("account.lateFeeCount + (raisedByUs.get(account.id) ?? 0)"), true);
check("and the fees are counted in one place, not per screen",
      lib("store.ts").includes("export function feeCountsByTenant"), true);
check("the raiser reports refusals rather than swallowing them",
      RAISER.includes("failed") && RAISER.includes("problems"), true);

/* ------------------------------ one tenant, everything done about them --- */

console.log("\nA tenant's whole history in one place");

/*
 * The record was complete and scattered. The letter was on Sent Mail, the call
 * that followed on the Call List, the promise on Payment Promises, the $100 on
 * Late Payment Fees — four screens, each sorted by its own thing, none of them
 * answering what anybody actually asks: what have we done about this company?
 *
 * It gets asked twice and both matter. An officer picking up the phone needs
 * to know what the tenant has already been told; a tenant ringing to dispute a
 * charge is the moment MES need the sequence with dates.
 */
const TENANT_PAGE = read("src/app/tenant/[id]/page.tsx");
const HISTORY = lib("tenant-history.ts");

check("there is a page for one tenant", TENANT_PAGE.length > 0, true);
check("it merges all four kinds into one order",
      HISTORY.includes('"letter"') && HISTORY.includes('"call"') &&
        HISTORY.includes('"promise"') && HISTORY.includes('"fee"'), true);
check("sorted by when it happened, and nothing else",
      HISTORY.includes("b.at.localeCompare(a.at)"), true);
check("and says which events the tenant holds too",
      HISTORY.includes("reachedTheTenant"), true);

/* A page is a URL, and a URL somebody can type is a door. */
check("a relationship manager cannot reach another manager's tenant",
      TENANT_PAGE.includes("scope(ds.accounts).find"), true);

check("the charge lines are joined the same way every other screen joins them",
      TENANT_PAGE.includes("invoicesForAccount("), true);
/*
 * On every screen that lists a tenant, not two of them.
 *
 * It was added to the call list and the collections board, and the client
 * clicked a name on What Changed. A name that is a link on one screen and
 * plain text on another teaches people it is not clickable, which is worse
 * than never having linked it at all.
 */
check("the link is one component, not written out per screen",
      read("src/components/ui.tsx").includes("export function TenantLink"), true);
for (const screen of [
  "calls", "collections", "movement", "late-fees", "defaulters", "chased",
  "promises", "outbox",
]) {
  check(`${screen} links the tenant name`,
        read(`src/app/${screen}/page.tsx`).includes("<TenantLink"), true);
}

/* ------------------------------- the unsaved count has to be able to fall */

console.log("\nThe unsaved banner can clear itself");

/*
 * It only ever went up. Three letters counted as unsaved during one bad
 * moment stayed counted for the rest of the session, so the banner went on
 * saying they were in this browser alone while all three sat in the database.
 * A warning that stays on after the problem is fixed is one people learn to
 * ignore, which is the single thing this banner cannot afford.
 */
const SYNC_STORE = lib("store.ts");
check("failures are remembered by id, not just counted",
      SYNC_STORE.includes("const unsavedIds = new Set<string>()"), true);
check("an accepted record stops being counted",
      SYNC_STORE.includes("unsavedIds.delete(id)"), true);
check("and a load from the server settles the rest",
      SYNC_STORE.includes("if (onServer.has(id)) unsavedIds.delete(id)"), true);

/* ------------------------- a reminder is monthly, not once and for all --- */

console.log("\nWho has already had this month's reminder");

/*
 * The question had no month in it: "has this tenant ever had this template".
 * A tenant chased in September was crossed off in October, in November, and
 * for good. Month one worked, the list emptied out after that, and the screen
 * said "everyone who can be emailed has had this one" — which reads as
 * success, which is why it survived every demo we ran on a single month.
 *
 * The scheduled run never shared the fault, and that made it worse rather
 * than better. It builds a letter id from the date, so a new month is a new id
 * and it sends. On the 7th of December the cron would write to a tenant the
 * screen showed as done, and the officer reading the screen would not know a
 * letter had gone.
 */
const REMINDERS_PAGE = read("src/app/reminders/page.tsx");

/* Since 13 October the screen no longer asks "per month" at all: it asks what
   the 9am run asks - has this tenant really had this letter since their
   current bill - using the same functions, so the two cannot disagree. On
   MES's September file the monthly screen said 150 while the run wrote 242. */
check("the screen asks per bill, exactly as the run does",
      REMINDERS_PAGE.includes("remindersDueOn(owing, linesByAccount(owing, ds.invoices), todayIso, timing.window)") &&
        REMINDERS_PAGE.includes("lettersToWrite(due, sent, timing.window)"), true);
/*
 * And the month comes from the calendar, which is a correction of the first
 * answer here rather than a new rule.
 *
 * The month used to be read off the date printed on the loaded report. That
 * is the same answer almost always, because November's report is read in
 * November, and it is wrong the moment somebody opens next month's sheet
 * early: the screen then looks up a month nothing has happened in, finds no
 * letters and no fees, and offers to send and charge it all again. The
 * schedule never had the fault — it has always used the clock — so the two
 * halves of one rule disagreed, and the half that writes to tenants without
 * being asked was the screen's.
 *
 * MES's own wording settles it. The fee applies "if payment is not received
 * by the 15th day of each calendar month". It is a calendar rule.
 *
 * Checked by absence as well as presence, because the fault was never a
 * missing import. It was a one-line expression sitting under a comment
 * explaining why the report decided the month.
 */
const FEES_CODE = code(path.join(APP, "late-fees", "page.tsx"));
const REMINDERS_CODE = code(path.join(APP, "reminders", "page.tsx"));

/* The screen no longer needs a month to choose who is due; each letter it
   writes still records which month it belongs to, from the calendar. */
check("reminders takes the month from the calendar",
      REMINDERS_CODE.includes("period: currentPeriod()"), true);
check("late fees takes the same month",
      FEES_CODE.includes("const period = currentPeriod()"), true);
check("neither screen still reads it off the report",
      /ds\.asOf \? `\$\{ds\.asOf\.slice\(0, 7\)\}-01`/.test(REMINDERS_CODE + FEES_CODE), false);
/* There was a sender here that ran in the browser on the 7th and the 21st
   whenever somebody opened the Reminders screen, and this guard made sure it
   used the right month. It was retired on 4 October: the nine o'clock run is
   the scheduler, and reminders follow each tenant's billing date. A browser
   sender put back would chase tenants on the 7th as well. */
check("the browser no longer sends without being asked",
      /templateDueOn\(|autoSendReminders/.test(REMINDERS_CODE), false);
check("and every letter says which month it is for",
      (REMINDERS_CODE.match(/period: currentPeriod\(\)/g) ?? []).length >= 2, true);
check("there is one definition of that month, not several",
      (lib("schedule.ts").match(/export function currentPeriod/g) ?? []).length, 1);
check("the schedule still reads it the way it always did",
      read("src/app/api/cron/route.ts").includes("periodOf(today)"), true);

check("the schedule records it too",
      read("src/app/api/cron/route.ts").includes("period,\n          subject: letter.subject"), true);
check("the send route stores what it was given",
      read("src/app/api/send/route.ts").includes("period: letter.period ?? null"), true);
check("and the activity log reads it back",
      read("src/app/api/activity/route.ts").includes("was_simulated,period,"), true);

/* Letters stored before the column existed fall back to the month they were
   sent in, which is the only answer available for them. */
/* A letter that was written but never left told the tenant nothing. The run
   ignores it; the screen now does too, and says so in the Sent list. */
check("a letter that never left does not count as sent",
      REMINDERS_CODE.includes("sentReminders(store.emails)") &&
        read("src/lib/reminder-timing.ts").includes("!e.simulated &&") &&
        read("src/lib/activity-db.ts").includes("simulated: r.was_simulated"), true);

/* ---------------------------- the schedule has a face, and one lock ------ */

console.log("\nThe schedule can be seen, and the cron's guard is untouched");

/*
 * cron_runs was written on every run and nothing read it. So the one part of
 * the system that works on its own was the one part nobody could be shown:
 * the fees appeared, the letters went, and the only evidence the schedule had
 * fired was a row in a table with no screen. A dry run is a different claim —
 * it proves the code decides correctly, not that the schedule ran.
 *
 * The obvious way to make it demonstrable was to let an administrator's own
 * token past the CRON_SECRET check. That weakens the one lock that matters, on
 * the one endpoint whose mistakes reach people outside MES and cannot be taken
 * back. So the secret stays where it is: /api/schedule authenticates the
 * administrator the ordinary way and makes the privileged call itself, server
 * side, holding a secret the browser never sees.
 */
const CRON_ROUTE = read("src/app/api/cron/route.ts");
const SCHED_ROUTE = read("src/app/api/schedule/route.ts");
/* The Schedule lives in a component since it became the Activity Log's 9am runs tab. */
const SCHED_PAGE = read("src/components/ScheduleView.tsx");

check("the cron still accepts nothing but the secret",
      CRON_ROUTE.includes("const secret = process.env.CRON_SECRET") &&
        !CRON_ROUTE.includes("identify("), true);
check("and still compares it without leaking its length",
      CRON_ROUTE.includes("diff |= given.charCodeAt(i)"), true);

check("the schedule route holds the secret server side",
      SCHED_ROUTE.includes("Authorization: `Bearer ${secret}`"), true);
check("and refuses anybody who is not an administrator",
      SCHED_ROUTE.includes("if (!admin(who.caller.role))"), true);
check("running a day by hand is recorded",
      SCHED_ROUTE.includes("Ran a day of the schedule by hand"), true);
check("the date is checked before a letter can go for the wrong month",
      SCHED_ROUTE.includes("askedFor(asked"), true);

check("a screen finally reads cron_runs",
      SCHED_ROUTE.includes('from("cron_runs")') && SCHED_PAGE.includes("/api/schedule"), true);
check("and it says which runs came after missed mornings",
      SCHED_PAGE.includes("missed before this"), true);
check("the screen is in the navigation",
      read("src/components/Shell.tsx").includes('href: "/schedule"'), true);

/* ------------------- replaying a day must not write to a tenant twice ---- */

console.log("\nA replayed day does not send the same letter again");

/*
 * The record was already idempotent and the delivery was not.
 *
 * Letter ids are derived from the date, the day and the tenant, so a rerun
 * upserts the same rows and emails_sent never doubles. But the send loop ran
 * over those rows regardless, so a caught-up day — or a day that crashed half
 * way and was replayed — put the same letter in a tenant's inbox twice. And
 * replaying a missed day is the entire purpose of the catch-up, so this was
 * not an edge case: it was the designed path.
 *
 * The test is was_simulated, not mere existence, because a row written and not
 * sent is exactly what a crash leaves behind and that one does still need
 * sending.
 */
const CRON_SEND = read("src/app/api/cron/route.ts");

/*
 * Rewritten, because the three checks that stood here were satisfied by code
 * that did nothing.
 *
 * They asked whether the guard was present. It was: a query for the row ids
 * marked really sent, and a skip for each one it found. It never found any,
 * because it ran immediately after an upsert whose payload carries
 * was_simulated: true — so the flag was reset a line before the query tested
 * it. And it compared row ids, which a letter sent by hand from the Reminders
 * screen never shares, so those were invisible to it as well.
 *
 * That is the lesson worth keeping: a guard that greps for a line proves the
 * line exists, not that it does anything. The behaviour suite now asserts the
 * rule by running it. These check the wiring the behaviour suite cannot see —
 * that the route reads the month back before it decides, and that it can no
 * longer decide from a blank sheet.
 */
const CRON_CODE = code(path.join(APP, "api", "cron", "route.ts"));

check("the run reads what has already been done this month",
      CRON_CODE.includes("await priorContact(db, period)"), true);
/* Named, because the first version of this guard did not catch a revert that
   passed stateFrom() three empty sets: it checked that a variable called
   `before` reached runDay, which stayed true. What matters is where `before`
   came from. */
check("and the state is what it read, not an empty one wearing its name",
      CRON_CODE.includes("stateFrom(memory.prior, today.iso)"), true);
check("promises reach the run, so a tenant who arranged to pay is left alone",
      lib("prior-contact.ts").includes('.from("promises")'), true);
check("and are judged against the real date, not the loaded report's",
      lib("cycle.ts").includes("if (s.today) return s.today;"), true);
/* Whatever day it is handed, the cycle starts from what really happened.
   Before 4 October this read "runDay(pipeline, before, day": the cycle now
   only decides the fee and the descriptive days, letters having moved to the
   billing date, so the day argument is no longer the bare `day`. The rule -
   start from `before`, never from a blank state - is unchanged. */
check("and hands it to the day as its starting state",
      /runDay\(pipeline, before,/.test(CRON_CODE) &&
        /planFor\(pipeline, before,/.test(CRON_CODE), true);
check("it can no longer start from a blank sheet",
      /emptyState\(\)/.test(CRON_CODE), false);
check("a failed read stops the run instead of resending",
      CRON_CODE.includes("if (!memory.ok)"), true);
/* The rule this replaced was "not already sent this calendar month". Once
   reminders count from the billing date that forgets a letter sent on the
   30th the moment the 1st arrives. The question is now "not already sent since
   this tenant's current bill", asked of every letter that really left. */
check("only letters not already sent for this bill are written",
      CRON_CODE.includes("await lettersSince(db, oldestBill)") &&
        CRON_CODE.includes("lettersToWrite(due, sent.letters, days)") &&
        /const written = letters\.map\(/.test(CRON_CODE), true);
check("and the letters come from the billing date, not the calendar",
      CRON_CODE.includes("remindersDueOn(") &&
        !/after\.firstReminder|after\.finalNotice/.test(CRON_CODE), true);
check("with the timing read from the database, not carried in the code",
      CRON_CODE.includes("await readReminderWindow(db)"), true);
check("and only fees not already raised are counted",
      CRON_CODE.includes("!prior.charged.has(id)"), true);
check("the inert id-based skip is gone",
      CRON_CODE.includes("already.has(row.id)"), false);
check("the record is still read for real sends only, not mere existence",
      lib("prior-contact.ts").includes('.eq("was_simulated", false)'), true);
check("and it pages, because a silent truncation here means a second letter",
      lib("prior-contact.ts").includes("from += PAGE"), true);

/* --------------- the final notice cannot be a tenant's first contact ----- */

console.log("\nThe final notice only follows a first reminder");

/*
 * The screen has always had this rule. The schedule never did, because it ran
 * from a blank state: every owing tenant with an address was "fresh" on the
 * 21st. On 21 September 2026 four final notices went out and the run's own
 * summary said "None of them was reminded on the 7th".
 *
 * One definition, used by the screen, the simulation and the schedule alike.
 */
const CYCLE_CODE = code(path.join(LIB, "cycle.ts"));

check("there is one rule for who is due a letter",
      (CYCLE_CODE.match(/export function dueTheLetter/g) ?? []).length, 1);
check("the plan uses it", /dueTheLetter\(reachable, s, day\)/.test(CYCLE_CODE), true);
check("the 21st uses it", /dueTheLetter\(reachable, s, 21\)/.test(CYCLE_CODE), true);
check("the 7th uses it", /dueTheLetter\(reachable, s, 7\)/.test(CYCLE_CODE), true);
check("no day still filters on finalNotice by hand",
      /reachable\.filter\(\(a\) => !s\.finalNotice\.includes/.test(CYCLE_CODE), false);
check("the tenants held back are named, not silently dropped",
      CYCLE_CODE.includes("heldBackFromFinal"), true);
/* "No final notice without a first reminder" now lives in lettersToWrite,
   shared with the run and covered by the behaviour suite. */
check("the screen keeps the rule it already had",
      code(path.join(APP, "reminders", "page.tsx")).includes("lettersToWrite("), true);

/* ------------------------- the summary stops claiming it was a dry run --- */

/*
 * `simulated: !CAN_SEND_FOR_REAL` recorded simulated: true on every run ever,
 * including the one that really sent four letters, because the constant is
 * always false and never gated the send. MAIL_MODE does.
 */
check("no run claims to be simulated on the strength of a constant",
      CRON_CODE.includes("simulated: !CAN_SEND_FOR_REAL"), false);
check("and a blocked letter reports the gate's own reason",
      CRON_CODE.includes("blockedBecause ??"), true);
check("fees stay idempotent the way they already were",
      CRON_SEND.includes('onConflict: "tenant_id,period"') &&
        CRON_SEND.includes("ignoreDuplicates: true"), true);
console.log(failures === 0 ? "\nALL CHECKS PASS\n" : `\n${failures} FAILED\n`);
/* ------------------- the owner of a tenant survives the import ---------- */

console.log("\nThe report says who owns each tenant, and the import keeps it");

/*
 * tenants.rm_key existed from 0005 and nothing ever wrote to it.
 *
 * The parser read MES's Primary Sales Rep column, grouped the manager reports
 * in the browser from it, and the import then dropped it: the insert did not
 * list the column. So every tenant ever stored had rm_key null, and three
 * things quietly did nothing — the by-RM grouping that MES's standard upload
 * routine asks for on every upload, the manager workbooks, and the RM login,
 * which showed an empty system because can_see_account() found no row whose
 * key matched.
 *
 * Checked at both ends, because the fault was a gap between them: the payload
 * has to carry it and the SQL has to store it.
 */
const TO_DB_CODE = code(path.join(LIB, "to-database.ts"));
const M19 = read("supabase/migrations/0019_rm_key.sql");

check("the payload carries the owner",
      /rm_key: rep \|\| null/.test(TO_DB_CODE), true);
check("and the managers it names, for the foreign key",
      TO_DB_CODE.includes("p_managers:"), true);
check("the import writes the column",
      M19.includes("rm_key, industry, entity, first_seen, last_seen") &&
        M19.includes("r.rm_key, r.industry, r.entity"), true);
check("managers go in before the tenants that point at them",
      M19.indexOf("insert into managers") < M19.indexOf("insert into tenants") &&
        M19.indexOf("insert into managers") > 0, true);
check("a file that names no manager does not un-assign anybody",
      M19.includes("rm_key        = coalesce(excluded.rm_key, tenants.rm_key)"), true);
check("the old overload is dropped rather than left beside the new one",
      /drop function if exists import_ar_report\(/.test(M19), true);
check("the upload says how many were assigned, so a zero is visible",
      code(path.join(APP, "api", "upload", "route.ts")).includes("assigned:"), true);
/* code(), not lib(): the comment explaining the old wording quotes it, and a
   guard that failed on the prose written to justify it would be the third
   time that has happened in this file. */
check("and the pipeline no longer blames MES's export for it",
      code(path.join(LIB, "pipeline.ts")).includes("this export has no Primary Sales Rep column"), false);

console.log("\nThe workbook, the lock, and a send that sends");

/*
 * Three things that each looked finished and were not.
 *
 * The workbook: MES attach "Ray's Clients by dorm as of Aug 26.xlsx" and we
 * offered a CSV, which loses the headed blocks and the entity and date lines
 * above them.
 *
 * The lock: row level security refuses a manager every tenant that is not
 * theirs, and the routes went round it. They hold the service role key, which
 * bypasses every policy by design, and never narrowed the result — so an RM
 * was sent the whole book and the screen hid most of it. /api/dataset said so
 * in a comment and left it.
 *
 * The send: simulateReportSend built a covering note, named a file, marked
 * itself "simulated" and stopped, under a button reading "Prepare email".
 */
const WB = code(path.join(LIB, "workbook.ts"));
const REPORTS_PAGE = code(path.join(APP, "reports", "page.tsx"));
const SCOPE = code(path.join(LIB, "scope-server.ts"));
const DATASET_ROUTE = code(path.join(APP, "api", "dataset", "route.ts"));
const ACTIVITY_CODE = code(path.join(APP, "api", "activity", "route.ts"));
const REPORT_ROUTE = code(path.join(APP, "api", "report", "route.ts"));

/* MES ask for the six shown by dormitory. Four of them lived only in the
   "Email a report" dropdown, whose preview shows the covering note rather
   than the report — so the dorm blocks were in the generated file and on no
   screen, which is the same as asking somebody to take it on trust. */
/* Their Flow tab says "Show by Dorm followed by SD/PF/1FM/LP/SD/RM" and the
   tab strip of the workbook they sent reads JPD1, JPD2, BSD, LEO, then the
   six reports. Ten tabs, in that order. It had been read here as "each
   report broken down by dormitory" — a fair reading of the words, and not
   what their own file shows. */
/* MES's Flow tab, under the 16th: "Send report to AR team (provide User the
   option to select one or more RMs from drop down to send email)". The report
   goes to the AR team, so the managers are not the recipients — they are
   which book the AR team is being asked to issue against. */
check("the fee listing can be narrowed to chosen managers",
      FEES_CODE.includes("onlyRms.includes(rm)"), true);
check("one or more, so chips rather than a single select",
      FEES_CODE.includes("setOnlyRms((was) =>"), true);
check("none chosen means every manager, not none",
      FEES_CODE.includes("onlyRms.length === 0"), true);
check("and the downloaded file is narrowed the same way",
      /buildLateFeeListing\([\s\S]{0,400}onlyRms\.includes\(rm\)/.test(FEES_PAGE), true);
check("the four dormitory tabs exist",
      lib("reports.ts").includes("export function buildPropertyTabs"), true);
check("and inside a dorm the lines are grouped by charge type",
      code(path.join(LIB, "reports.ts")).includes("i.revenueType === type"), true);
check("they come before the six, as in MES's own tab strip",
      REPORTS_PAGE.indexOf("buildPropertyTabs(") < REPORTS_PAGE.indexOf("REVENUE_TABS.map"), true);
check("any of the six can be looked at, not only the manager one",
      REPORTS_PAGE.includes('setOpenManager(report as ReportShape)'), true);
check("and the viewer titles itself from whichever it was given",
      REPORTS_PAGE.includes("report.managerName ?? report.name"), true);
check("a report can be written as a real workbook",
      WB.includes("export function reportToXlsx"), true);
check("money stays numeric, so a manager can sum a column",
      WB.includes('const MONEY = "#,##0.00"'), true);
check("and the screen offers it",
      REPORTS_PAGE.includes("reportToXlsx(report)"), true);

check("the dataset route narrows what it returns",
      DATASET_ROUTE.includes("narrowReport(result.report, who.caller)"), true);
check("and no longer says narrowing is not done yet",
      DATASET_ROUTE.includes("is not done yet"), false);
check("the activity route narrows in the query, not after it",
      ACTIVITY_CODE.includes("visibleTenantIds(db, who.caller)") &&
        ACTIVITY_CODE.includes('out.in("tenant_id"'), true);
/* A dormitory can hold hundreds of tenants, too many ids for a URL, so it is
   filtered through the tenant each row belongs to (0029). */
check("and by dormitory through the tenant, inside the query",
      ACTIVITY_CODE.includes('out.in("tenants.property_code", dorms)') &&
        ACTIVITY_CODE.includes('"tenants!inner(company_name,property_code)"'), true);
/* The screens have always refused an RM the Calls screen and Management every
   write. This route refused nobody: any signed-in account could POST a call,
   a promise, a letter into a tenant history or a $100 fee. A permission that
   depends on which door you came in by is not a permission. */
check("writing an activity record needs the same permission as the screen",
      ACTIVITY_CODE.includes("can(who.caller.role, needed)"), true);
check("a manager may record their own calls and promises",
      lib("auth.ts").includes('RM: ["view-own-tenants", "log-calls", "record-promises"]'), true);
check("and nothing more: not sending, not uploading, not raising a fee",
      /RM: \[[^\]]*(send-reminders|upload-reports|raise-late-fees)/.test(lib("auth.ts")), false);
/* Granting the capability is half of it. canAct is send-reminders, and both
   screens gated their write button on it — so a manager got their own three
   tenants and "View only" against each, which is the thing they had just
   been allowed to do. */
/* Eight random characters into a uuid column. Every call and every promise
   an officer logged was refused by Postgres, kept in local storage, and shown
   on screen as saved. */
/* "4 letters" is not something anybody can check against an inbox, and the
   tenant the schedule deliberately left alone is the more useful half. */
/* Jacqueline's second email is a covering line and "August late payment
   fee.xlsx". The listing was built, shown on the fee screen, and could not
   leave it. The GIRO exclusions go in the file named rather than dropped,
   because her second sentence asks the AR team to check for them. */
/* The bundled sample is MES's own August export — 190 tenants and SGD 2.78m
   — so an empty database looks exactly like a full one. The first person to
   clear the database concluded the reset had failed. Worse is available:
   uploading a file, having it silently refused, and showing a client the
   sample in the belief it is theirs. */
/* A reachable server saying "nothing stored" is the whole answer: nothing is
   stored, so nothing is shown. Keeping the sample meant somebody who had just
   cleared the database saw the totals they meant to remove — and the sample is
   MES's own August export, so it reads exactly like the real thing. */
check("an empty database shows an empty system, not the sample",
      code(path.join(LIB, "dataset.ts")).includes('origin: "empty" });'), true);
check("and the sample is no longer kept when the server says there is none",
      code(path.join(LIB, "dataset.ts")).includes('origin: active.source === "sample" ? "sample" : "empty"'), false);
check("the shell says so",
      code(path.join("src", "components", "Shell.tsx")).includes('dataset.origin === "empty"'), true);
check("the app says when the figures are only the sample",
      code(path.join("src", "components", "Shell.tsx")).includes('dataset.origin === "sample"'), true);
check("on every screen, because the figures are on every screen",
      code(path.join("src", "components", "Shell.tsx")).includes("useDatasetState()"), true);
check("the fee listing can be written as the workbook MES attach",
      code(path.join(LIB, "workbook.ts")).includes("export function lateFeeXlsx"), true);
check("the GIRO exclusions are named in it, not removed",
      code(path.join(LIB, "workbook.ts")).includes("listing.giroExcluded"), true);
check("and the fee screen offers it",
      code(path.join(APP, "late-fees", "page.tsx")).includes("lateFeeXlsx(listing, period)"), true);
/* cron_runs answers "what happened" and not "why", and the two are asked at
   different times: the summary the morning after, this six weeks later when
   somebody asks why one tenant got one letter. */
/* MES's Age column is fixed at export. A report pulled on the 4th and still
   newest on the 21st is seventeen days stale, and the 16th would charge $100
   to somebody who paid a fortnight ago. */
/* Any day can write now, so the run tells the gate whether it does, and
   letters are part of that answer - not only the 16th's fee. */
check("the run works out how far behind the report is",
      CRON_CODE.includes("reportAgeWarning(ageDays, rules.warnReportAfter)"), true);
check("and stops for an old report only when Settings say so (off since 24 October)",
      CRON_CODE.includes("rules.stopReportAfter !== null && ageDays !== null && ageDays > rules.stopReportAfter"), true);
check("the run reads the fee rule from Settings",
      CRON_CODE.includes("{ minimumAgeDays: rules.feeDays, from: rules.feeFrom }"), true);
check("an old report is flagged in the run's notes",
      CRON_CODE.includes("wrote.notes.unshift(ageWarning)"), true);
check("every run writes a line-by-line diary",
      CRON_CODE.includes("runLog(db, today.iso)"), true);
check("the report it read is in it",
      CRON_CODE.includes('log.say("report"'), true);
check("what it already knew is in it",
      CRON_CODE.includes('log.say("memory"'), true);
check("each fee is a line of its own, not a count",
      CRON_CODE.includes('log.say("fee", `Raised'), true);
check("each letter too, sent, blocked and failed apart",
      (CRON_CODE.match(/log\.say\("letter"/g) ?? []).length >= 3, true);
check("and every tenant the day chose not to write to",
      CRON_CODE.includes("Not written to:"), true);
check("the diary is written once, after the day it points at exists",
      CRON_CODE.indexOf("await log.flush()") > CRON_CODE.indexOf('from("cron_runs").upsert'), true);
check("and a diary that cannot be written never fails the run",
      lib("run-log.ts").includes("return `The run was not logged in detail"), true);
check("the log cannot be edited afterwards",
      read("supabase/migrations/0020_run_log.sql").includes("run_log is append only"), true);
check("a run records who it wrote to, not only how many",
      CRON_CODE.includes("wrote: written.map(name)"), true);
check("and who it held back, with the reason",
      CRON_CODE.includes("heldBack.push") && CRON_CODE.includes("promised "), true);
check("the schedule screen shows them",
      code("src/components/ScheduleView.tsx").includes("summary!.heldBack!"), true);
check("records are given an id the database will accept",
      lib("store.ts").includes("crypto.randomUUID()"), true);
check("and not eight characters of Math.random",
      code(path.join(LIB, "store.ts")).includes("toString(36).slice(2, 10)"), false);
check("the call list gates on logging a call, not on sending",
      code(path.join(APP, "calls", "page.tsx")).includes('can("log-calls")'), true);
check("and no longer on canAct",
      /\{canAct \?/.test(code(path.join(APP, "calls", "page.tsx"))), false);
check("recording a promise gates on recording a promise",
      code(path.join(APP, "promises", "page.tsx")).includes('can("record-promises")'), true);
check("but sending its confirmation still needs the sending permission",
      code(path.join(APP, "promises", "page.tsx")).includes('const mayConfirm = maySend("promise-confirmation")') &&
        code(path.join(APP, "promises", "page.tsx")).includes("mayConfirm ? ("), true);
check("a write is checked against the tenant being theirs",
      ACTIVITY_CODE.includes("await ownsTenant(db, who.caller, subject)"), true);
check("a missing tenant and somebody else's give the same answer",
      code(path.join(LIB, "scope-server.ts")).includes(
        "if (!data || !sees(caller, data.rm_key as string | null, data.property_code as string | null))"), true);
check("and each kind names the capability it needs",
      ACTIVITY_CODE.includes('call: "log-calls"') &&
        ACTIVITY_CODE.includes('"late-fee": "raise-late-fees"'), true);
/* PostgREST stops at a thousand rows and says nothing: the request succeeds
   and the array is short. read-report.ts learned it the hard way — MES's
   August export has 3,117 lines and the aging board was summing under a third
   of them as the total. The same cliff was on this route. */
/* The shell was min-h-screen, so the page grew with its content and the
   window scrolled — taking the sidebar and header with it. On a 190 row
   board that means scrolling to the bottom for a figure and all the way back
   for the navigation. */
const SHELL_CODE = code(path.join("src", "components", "Shell.tsx"));
/* An upload that changes nothing on screen is the worst way for this to
   fail: the import succeeds, every screen carries on showing last month, and
   the conclusion is that uploading is broken. The protection the date rule
   was reaching for now lives in tooOldToAct, where a stale figure could cost
   a tenant $100 rather than only decide what is displayed. */
check("the report on screen is the last one uploaded",
      lib("read-report.ts").includes('.order("uploaded_at", { ascending: false })'), true);
check("with the highest report date only as a fallback",
      code(path.join(LIB, "read-report.ts")).includes("return reportOn(db, dates.dates[0]!)"), true);
check("and the upload warns that an older file will take effect",
      lib("upload-checks.ts").includes("Applying it will move every figure back"), true);
check("the shell is one screen tall, not one screen at minimum",
      SHELL_CODE.includes('className="flex h-dvh overflow-hidden"'), true);
check("and the content is what scrolls",
      SHELL_CODE.includes('<main className="min-h-0 flex-1 overflow-y-auto'), true);
check("min-h-0 is present, or the overflow escapes to the window again",
      /flex min-w-0 flex-1 flex-col overflow-hidden/.test(SHELL_CODE), true);
check("the activity log is read in pages",
      ACTIVITY_CODE.includes("const PAGE = 1000") &&
        ACTIVITY_CODE.includes("build().range(from, from + PAGE - 1)"), true);
check("a short page ends it, so the cap cannot truncate silently",
      ACTIVITY_CODE.includes("if (got.length < PAGE)"), true);
check("all four tables go through it",
      (ACTIVITY_CODE.match(/everything\(\(\) => mine\(db/g) ?? []).length, 4);
check("a failed lookup stops the read rather than returning everything",
      ACTIVITY_CODE.includes("if (!allowed.ok)"), true);
check("only a relationship manager is narrowed",
      SCOPE.includes('caller.role === "RM"'), true);
check("an RM with no key is given nothing, not everything",
      SCOPE.includes('if (caller.role === "RM" && !caller.rmKey) return { ok: true, ids: new Set() }'), true);
check("invoices are matched on code AND property, so two dormitories stay apart",
      SCOPE.includes("`${a.customerCode}|${a.property}`"), true);

check("sending a report is a real route",
      REPORT_ROUTE.includes("await send(db, who.caller.userId"), true);
/* email-reports: the same three roles that may upload, and since 0029 only a
   login given Reports & export. */
check("it refuses anybody who may not email reports",
      REPORT_ROUTE.includes('if (!callerCan(who.caller, "email-reports"))'), true);
check("the workbook goes with it",
      REPORT_ROUTE.includes('Buffer.from(body.workbook, "base64")'), true);
check("and the mail gate still applies, because it goes through send()",
      code(path.join(LIB, "mail", "connector.ts")).includes("attachment?:"), true);
check("the screen calls it rather than simulating",
      REPORTS_PAGE.includes("await sendReport("), true);
check("preview and send are different buttons",
      REPORTS_PAGE.includes("Send with the workbook") &&
        REPORTS_PAGE.includes("Preview"), true);

/* ---------------------- the email count reads the list that was uploaded */

/*
 * The "Email addresses" tile asked the AR report, whose older format carried
 * a Contact Details tab. The Finance AR Download has none, so the tile read
 * zero while the badge below it on the same screen said "8 companies with an
 * email address" from the contact list uploaded alongside.
 */
const UPLOAD_PAGE = code("src/app/upload/page.tsx");
check("the email tile counts the uploaded contact list first",
      UPLOAD_PAGE.includes("const emailCount = contactList")
        && UPLOAD_PAGE.includes("listCodes!.has(a.customerCode.toUpperCase())"), true);
check("and the count is said once, not again in a badge below it",
      UPLOAD_PAGE.includes("companies with an email address"), false);

/* ------------------ the checks verdict actually reaches the schedule */

/*
 * The whole failure this closes was a chain with one link missing: the browser
 * computed a verdict, nothing stored it, and the run had nothing to read. A
 * guard on each link, because any one of them going quiet restores the bug.
 */
const UPLOAD_PAGE_V = code("src/app/upload/page.tsx");
const DATASET_V = code("src/lib/dataset.ts");
const UPLOAD_ROUTE_V = code("src/app/api/upload/route.ts");
const CRON_V = code("src/app/api/cron/route.ts");

check("the page sends the findings with the file",
      UPLOAD_PAGE_V.includes("checkUpload(results, active),"), true);
check("storeDataset puts them in the request body",
      /body: JSON\.stringify\(\{[\s\S]{0,320}findings,/.test(DATASET_V), true);
const VERDICT_LIB = code("src/lib/upload-verdict.ts");
check("the route hands them to the library rather than writing itself",
      UPLOAD_ROUTE_V.includes("await recordVerdict(db, uploadId") &&
        !UPLOAD_ROUTE_V.includes(".from("), true);
check("the library files them against the upload",
      VERDICT_LIB.includes("checks: findings") &&
        VERDICT_LIB.includes("verdict: worst"), true);
check("the schedule reads the standing of the newest upload",
      CRON_V.includes("await uploadStanding(db)"), true);
check("and refuses the day when the checks failed",
      CRON_V.includes("refusedByChecks(day ?? 0, standing, writesToday)") &&
        CRON_V.includes('status: "checks-failed"'), true);
check("an officer can mark a failed upload usable",
      UPLOAD_ROUTE_V.includes("export async function PATCH") &&
        UPLOAD_ROUTE_V.includes("await markUsable("), true);
check("which is a CSD action, not anybody's",
      /PATCH[\s\S]{0,420}mayUpload\(who\.caller\)/.test(UPLOAD_ROUTE_V), true);
check("and the override is written to the audit log",
      VERDICT_LIB.includes('action: "upload.override"'), true);

/* ------------- the sample warning appears where it is actually true */

const SHELL_W = code("src/components/Shell.tsx");

/*
 * The banner warns that the figures are the bundled example. On The Schedule
 * it sat above four tiles read straight from cron_runs, which are real. A
 * warning that is wrong half the time is one people learn to skim.
 */
check("the pages whose figures are not the report are named",
      SHELL_W.includes("NOT_FROM_THE_REPORT") &&
        SHELL_W.includes('"/schedule"') && SHELL_W.includes('"/activity"'), true);
check("and both banners are gated on it",
      SHELL_W.includes("!figuresAreFromTheReport || dataset.loading ? null :"), true);

/* Every screen that reads the shared dataset must still be warned. Read the
   list itself, not the file: every route appears in Shell's nav as well. */
const EXEMPT = (/const NOT_FROM_THE_REPORT = \[([^\]]*)\]/.exec(SHELL_W)?.[1] ?? "")
  .split(",")
  .map((x) => x.trim().replace(/['"]/g, ""))
  .filter(Boolean);
check("the exempt list is the five that show no report figures", EXEMPT.length, 5);
for (const page of ["calls", "late-fees", "reminders", "reports", "simulation", "no-email", ""]) {
  check(`/${page} still gets the warning`, EXEMPT.includes(`/${page}`), false);
}

/* ------------------- the billing month box says what it actually does */

const UPLOAD_PAGE_M = code("src/app/upload/page.tsx");
check("the period box no longer reads as a rule about the 15th",
      UPLOAD_PAGE_M.includes("Billing runs from the 15th"), false);
check("it says it sets no billing date",
      UPLOAD_PAGE_M.includes("It does not set any"), true);
check("and warns what a wrong month costs",
      UPLOAD_PAGE_M.includes("filed under the wrong month"), true);

/* ------------- the promises screen reads the report, not the sample */

/*
 * It read allAccounts(), which returns the example bundled with the app. So
 * "Send confirmation" was decided by whether a made-up company had an address,
 * and the Record a promise list offered sample companies - on a screen showing
 * real promises beside them.
 */
const PROMISES_W = code("src/app/promises/page.tsx");
check("the promises screen no longer reads the bundled sample",
      /allAccounts\(\)/.test(PROMISES_W), false);
check("it reads the uploaded report instead",
      PROMISES_W.includes("useDataset()"), true);
check("and the record dialog offers that report's tenants",
      PROMISES_W.includes("useDataset().accounts"), true);

/* allAccounts and accountById return the bundled example. Nothing a person
   looks at should call them; they stay in lib for the fallback dataset. */
const SAMPLE_READERS = appFiles
  .filter((f) => f.includes(`${path.sep}app${path.sep}`) && /page\.tsx$/.test(f))
  // code(), not the raw file: the comment explaining this very fix
  // mentions allAccounts() and would match, which is how a guard comes to
  // pass on text rather than on behaviour.
  .filter((f) => /allAccounts\(\)/.test(code(path.relative(path.join(HERE, ".."), f))));
check("no screen reads the bundled sample directly",
      SAMPLE_READERS.map((f) => path.basename(path.dirname(f))).join(", ") || "none",
      "none");

/* ------------------- a rerun of a day describes one run, not two */

/*
 * started_at was left to the column default, which only applies on insert. A
 * day run a second time kept the first run's start and took the second's
 * finish, so the row claimed a run beginning on 21 September and ending on 1
 * October: two events reported as one, against a job that takes seconds.
 */
const CRON_R = code("src/app/api/cron/route.ts");
check("the run stamps when it began", CRON_R.includes("started_at: startedAt"), true);
check("taken once, at the top of the run",
      /const startedAt = new Date\(\)\.toISOString\(\)/.test(CRON_R), true);
check("and the row type requires it", CRON_R.includes("started_at: string;"), true);

/* The diary continues the day's numbering rather than restarting. */
const RUNLOG_R = code("src/lib/run-log.ts");
check("the diary reads the day's highest line number",
      RUNLOG_R.includes('.from("run_log")') && RUNLOG_R.includes('.select("seq")'), true);
check("and offsets what it writes by it",
      RUNLOG_R.includes("seq: l.seq + offset"), true);

/* ------------------- reminders: one screen, one part of the job at a time */

/*
 * The screen printed the whole month at once - who is due a first reminder,
 * who cannot be emailed, everything already sent - and "By hand" and "Sent"
 * were their own menu entries as well. Three places for one job, and the
 * client read it as the system explaining its workflow rather than showing
 * today's work.
 */
const REM_W = code("src/app/reminders/page.tsx");
const SHELL_N = code("src/components/Shell.tsx");

check("the reminders screen shows one part at a time",
      REM_W.includes("const [view, setView] = usePageTab<View>(views, views[0]!)") &&
        REM_W.includes('"sent",\n    "all",\n    "byhand",'), true);
/* MES split the reminders between officers (0029): each tab only for a login
   given that letter. */
check("and each reminder's tab only for a login given that letter",
      REM_W.includes('...(mayFirst ? (["first"] as const) : [])') &&
        REM_W.includes('...(mayFinal ? (["final"] as const) : [])'), true);
check("with a tab for each",
      REM_W.includes('"First reminder"') && REM_W.includes('"Final notice"') &&
        REM_W.includes('"Sent"') && REM_W.includes('"All clients"'), true);
/* Send By Hand is the By hand tab since 24 October: one menu entry for the job. */
check("the tenants with no address are on the By hand tab, and the line opens it",
      REM_W.includes('["byhand", "Manual send", null]') && REM_W.includes('{view === "byhand" ? (\n        <ManualSend') &&
        REM_W.includes('onClick={() => setView("byhand")}'), true);
check("and the tab picks the wording, so there is one way to choose",
      REM_W.includes('setTemplateId("reminder-7th")') &&
        REM_W.includes('setTemplateId("final-21st")') &&
        !REM_W.includes("store.templates.map((t) => ("), true);
check("a tenant can be searched for by name, code or address",
      REM_W.includes('type="search"') && REM_W.includes("const matches ="), true);
check("the search reaches the sent letters too",
      REM_W.includes("sentShown"), true);

/*
 * What the client wanted in the menu and what they did not.
 *
 * Send By Hand is a tab here and an entry in its own right: they asked for it
 * back, because a tenant who cannot be emailed is a separate piece of work
 * somebody has to pick up, not a filter on a list.
 *
 * Everything hidden is hidden, never deleted - each page still answers on its
 * own URL, and restoring one is a line.
 */
/* Just this entry: up to the next href, never a fixed window. A window wide
   enough to be safe is wide enough to read the next entry's hidden flag, which
   is how the first version of this passed on its neighbour. */
const navEntry = (href: string) => {
  const at = SHELL_N.indexOf(`href: "${href}"`);
  if (at === -1) return "";
  const next = SHELL_N.indexOf('href: "', at + 1);
  return SHELL_N.slice(at, next === -1 ? undefined : next);
};

for (const href of ["/outbox", "/simulation", "/checks", "/defaulters", "/chased", "/movement"]) {
  check(`${href} is out of the menu, not removed`,
        navEntry(href).includes("hidden: true"), true);
}
for (const href of ["/activity", "/reports", "/late-fees"]) {
  check(`${href} stays in the menu`, navEntry(href).includes("hidden: true"), false);
}
/* Merged into a tab of another entry on 24 October; the address still works. */
for (const [href, host, tab] of [
  ["/no-email", "src/app/reminders/page.tsx", "<ManualSend"],
  ["/promises", "src/app/calls/page.tsx", "<PromisesPage />"],
  ["/access", "src/app/users/page.tsx", "<AccessPage />"],
  ["/schedule", "src/app/activity/page.tsx", "<ScheduleView />"],
] as const) {
  check(`${href} is a tab now, not its own menu entry`,
        navEntry(href).includes("hidden: true") && code(host).includes(tab), true);
}

/* ===================================== a call says which reminder it chased */

/*
 * Two calls a month, and the log could not tell them apart.
 *
 * MES chase on the 7th and again on the 21st, and those are different
 * conversations: the first asks when payment is coming, the second says what
 * happens if it does not. Every call landed in one undivided list, so a log
 * read later could not say which round it belonged to, and the officer could
 * not see this round's calls without reading last round's too.
 *
 * The billing date is the other half. The list said how much was owed and how
 * overdue it was in the abstract, never which bill, so whoever picked up the
 * phone had no date to quote.
 */
section("A call log says which reminder, and about which bill");

const CALLS_CODE = code(path.join(APP, "calls", "page.tsx"));
const STORE_CODE = code(path.join(LIB, "store.ts"));
const CYCLES_LIB = lib("billing-cycles.ts");

check("a call records which reminder it was about",
      /stage\?: CallStage;/.test(STORE_CODE), true);
check("and the form actually sets it, rather than leaving it undefined",
      /stage,\n\s*\}\);/.test(CALLS_CODE) && CALLS_CODE.includes("useState<CallStage>(round)"), true);
check("a call logged before the field existed still lands in a round",
      /export function stageOfCall/.test(STORE_CODE) &&
        /c\.stage \?\? stageForToday/.test(STORE_CODE), true);
check("the log can be read one round at a time",
      CALLS_CODE.includes("roundOf(c) === stage"), true);
check("a call read back from the database is put in its round by the letters sent, not the day of the month",
      CALLS_CODE.includes("roundOfCall(c, sent, store.calls)") &&
        read("src/lib/call-list.ts").includes("if (c.stage) return c.stage;") &&
        read("src/lib/call-list.ts").includes('l.stage === "final-notice" && l.sentAt <= c.at'), true);

check("the tenant's billing date is worked out, not guessed",
      /export function billingForTenant/.test(CYCLES_LIB), true);
check("it prefers the due date the file states",
      /l\.dueDate \?\? addDays\(l\.date as string, CREDIT_DAYS\)/.test(CYCLES_LIB), true);
check("and says how long ago payment fell due",
      CYCLES_LIB.includes("daysPastDue") && CYCLES_LIB.includes("pastDueSince"), true);
check("the call screen reads it",
      CALLS_CODE.includes("billingForTenant("), true);
check("and shows it on the call itself, not only in the list",
      CALLS_CODE.includes('label="Billed on"') &&
        CALLS_CODE.includes('label="Payment was due"'), true);
/* It was the tail of a sentence beginning "Spoke to nobody", in the grey of a
   timestamp, and was asked for twice by somebody looking straight at it. A
   line of its own, above the timestamp rather than inside it. */
check("and a logged call carries its bill on a line of its own",
      /function LoggedBilling/.test(CALLS_CODE) &&
        CALLS_CODE.includes("<LoggedBilling") &&
        !/about the \$\{formatDate/.test(CALLS_CODE), true);

/* =============================== the reminder window reaches the 9am run */

/*
 * The two numbers were first kept in the browser. They moved every date on
 * screen, on one machine, and changed nothing that was sent: the run is on a
 * server with no browser and read no setting. They now live in app_settings,
 * the run reads them there, and every screen that shows a reminder date reads
 * the same place - so a screen cannot show one window while the run uses
 * another.
 */
section("The reminder window is read where the 9am run reads it");

const SETTINGS_CODE = code(path.join(APP, "settings", "page.tsx"));
const SCHEDULE_CODE = code("src/components/ScheduleView.tsx");
const WINDOW_ROUTE = code(path.join(APP, "api", "settings", "reminders", "route.ts"));

check("the numbers are no longer kept in the browser",
      /firstReminderDays|finalReminderDays/.test(code(path.join(LIB, "store.ts"))), false);
check("the Settings screen saves them to the server",
      SETTINGS_CODE.includes("useReminderWindow()") && SETTINGS_CODE.includes("held.save("), true);
check("and saves on a button, not on every keystroke",
      /onChange=\{\(e\) => set\(e\.target\.value\)\}/.test(SETTINGS_CODE) &&
        !/onChange=[^\n]*held\.save/.test(SETTINGS_CODE), true);
check("the chase timeline reads the same window",
      code("src/components/ChaseTimeline.tsx").includes("useReminderWindow()"), true);
check("and the Reminders screen too",
      REMINDERS_CODE.includes("useReminderWindow()"), true);
check("only somebody who may edit settings can change it",
      WINDOW_ROUTE.includes('can(who.caller.role, "edit-settings")'), true);
check("and a final before the first is refused, not silently corrected",
      WINDOW_ROUTE.includes("if (final < first)"), true);
check("the switch that controlled nothing has gone",
      /autoSendReminders/.test(SETTINGS_CODE), false);
check("the run says when it fell back to the built-in numbers",
      CRON_CODE.includes('timing.source === "default"'), true);

/* ==================== uploads that change something are saved ========== */

/*
 * The Upload screen judged "already in use, nothing to apply" from the report
 * date and two row counts, so the same AR file with a new contact list was
 * never saved - twice in testing, silently. And a contact list on its own had
 * no way into the database at all, though Send By Hand asks for exactly that.
 */
section("Uploads that change something reach the database");

const UPLOAD_SCREEN = code(path.join(APP, "upload", "page.tsx"));
const CONTACTS_ROUTE = code(path.join(APP, "api", "contacts", "route.ts"));

check("the screen compares the figures, not just the counts",
      UPLOAD_SCREEN.includes("sameFigures(built, active)") &&
        !/active\.accounts\.length === built\.accounts\.length &&\s*active\.invoices\.length === built\.invoices\.length;/.test(UPLOAD_SCREEN), true);
check("and a new address in the contact list counts as a change",
      UPLOAD_SCREEN.includes("newAddresses(built.accounts, active.accounts)") &&
        UPLOAD_SCREEN.includes("addsAddresses === 0"), true);
check("a contact list on its own gets a way to be saved",
      UPLOAD_SCREEN.includes("<ContactsOnly") && UPLOAD_SCREEN.includes("storeContacts(list.contacts, fileName)"), true);
check("which posts to its own route",
      read("src/lib/dataset.ts").includes('fetch("/api/contacts"'), true);
check("the route needs the upload permission",
      CONTACTS_ROUTE.includes("mayUpload(who.caller)"), true);
check("and stores addresses the same way the AR import does",
      CONTACTS_ROUTE.includes("contactRows(contacts)") &&
        CONTACTS_ROUTE.includes('onConflict: "customer_code,email"'), true);
check("without becoming 'the newest upload' the 9am run reads",
      /from\("uploads"\)/.test(CONTACTS_ROUTE), false);

/*
 * Every letter the 9am run writes is recorded, sent or not. The screens
 * counted that record as "emails sent", and the schedule screen said who it
 * "wrote to" beside a Letters column of 0 with no reason. From 4 to 13 October
 * every letter failed because Google was disconnected, and nothing said so.
 */
section("A letter that did not leave is never counted as sent");

const REPORTS_SCREEN = code(path.join(APP, "reports", "page.tsx"));
const SCHEDULE_SCREEN = code("src/components/ScheduleView.tsx");
/* "When each tenant would be chased", now the All tenants tab on Reminder Emails. */
const CHASE_CARD = code("src/components/ChaseTimeline.tsx");
const REMINDERS_SCREEN = code(path.join(APP, "reminders", "page.tsx"));

check("Reports counts delivered letters only",
      REPORTS_SCREEN.includes("const delivered = deliveredOnly(store.emails)") &&
        REPORTS_SCREEN.includes("value={String(delivered.length)}"), true);
check("and the NetSuite file carries delivered letters only",
      REPORTS_SCREEN.includes("...deliveredOnly(store.emails).map((e) => ({") &&
        !REPORTS_SCREEN.includes("...store.emails.map((e) => ({"), true);
check("the Sent tab counts delivered letters only",
      REMINDERS_SCREEN.includes('["sent", "Sent", deliveredOnly(store.emails).length]'), true);
check("the run records failed letters apart from blocked ones",
      CRON.includes("lettersFailed += 1;") && CRON.includes("if (!failedBecause) failedBecause = outcome.reason ?? null;"), true);
check("each schedule line says what became of its letters",
      SCHEDULE_SCREEN.includes("<Delivery summary={r.summary} />") &&
        SCHEDULE_SCREEN.includes("const d = letterDelivery(summary);"), true);
check("and a run whose letters failed counts as needing a look",
      SCHEDULE_SCREEN.includes("needsAttention(runs, inSingapore())") &&
        lib("schedule.ts").includes("(d?.failed ?? 0) + (d?.deferred ?? 0)"), true);

/*
 * 13 October: the 9am run wrote 242 letters, then looked the mailbox up
 * afresh for every one - test mode was about to hold back 238 of them anyway
 * - and Vercel ended it at 60 seconds. No record, no diary, nothing sent, and
 * the schedule screen showed no run for the day.
 */
section("The 9am run finishes, and is recorded, however many letters it has");

const MAIL_INDEX = code(path.join(HERE, "..", "src", "lib", "mail", "index.ts"));
const senderBody = MAIL_INDEX.slice(MAIL_INDEX.indexOf("export async function senderFor("));
check("the run sends through one sender, not send() per letter",
      CRON.includes("const sendOne = await senderFor(db, null);") && !CRON.includes("await send(db, null, {"), true);
check("which asks the gate before touching the database or Google",
      senderBody.indexOf("mayLeave(letter, gate)") > -1 &&
        senderBody.indexOf("mayLeave(letter, gate)") < senderBody.indexOf("connector(db, asUser, env)"), true);
check("and looks the mailbox up once, not once per letter",
      senderBody.includes("chosen ??= await connector(db, asUser, env);"), true);
check("the run stops sending in time to write down what it did",
      CRON.includes("const SEND_BUDGET_MS = 285_000;") &&
        CRON.includes("const paced = await sendPaced(leaving, handle, { pacing, deadline: sendBy, sentJustBefore });") &&
        CRON.includes("Date.parse(startedAt) + SEND_BUDGET_MS"), true);
check("and says how many it never reached",
      CRON.includes("lettersDeferred = paced.deferred;") && CRON.includes("    lettersDeferred,"), true);

section("The Call List counts from the billing date, like the letters");

const CALLS_SCREEN = code(path.join(APP, "calls", "page.tsx"));
check("the Call List is built by callListOn, not from the aging buckets",
      CALLS_SCREEN.includes("callListOn(accounts, linesByAccount(accounts, ds.invoices), todayIso, window") &&
        !CALLS_SCREEN.includes("buildQueue("), true);
check("with the reminder window the letters use",
      CALLS_SCREEN.includes("const { window, source: timingSource } = useReminderWindow();"), true);
check("and a call is done for its own round only",
      CALLS_SCREEN.includes("calledThisRound(q, roundCalls)"), true);

section("The schedule card says what was really sent");

check("each tenant's standing comes from letterPosition, with delivered letters only",
      CHASE_CARD.includes("letterPosition(bill.billedOn, sentBy.get(a.id) ?? [], asOf, window)") &&
        CHASE_CARD.includes("sentReminders(store.emails)"), true);
check("and the dates-only badge is gone",
      SCHEDULE_SCREEN.includes('label={r.stage}'), false);

section("The Schedule screen describes the run as it works now");

check("no 1st / 4th / 7th shortcut buttons from the old calendar",
      SCHEDULE_SCREEN.includes("cycleDatesSoFar") || SCHEDULE_SCREEN.includes("The six days"), false);
check("a morning is only offered to run where the history says it needs it, and asks first",
      SCHEDULE_SCREEN.includes("needsAttention(") && SCHEDULE_SCREEN.includes("confirmBody(asking)") &&
        !SCHEDULE_SCREEN.includes('type="date"'), true);
check("the run is shown as daily reminders plus the 16th",
      SCHEDULE_SCREEN.includes('label="Reminder emails"') && SCHEDULE_SCREEN.includes('label="Late fees (16th)"'), true);

section("How late uses MES's own group names");

const DASHBOARD = code(path.join(APP, "page.tsx"));
check("Outstanding Balances says 30 days / 60 days / 90 days / More than 90 days",
      DASHBOARD.includes("return worstBucket(a);") && !DASHBOARD.includes('return "Up to 30 days late"'), true);

section("Email addresses reach only the roles allowed to read them");

const SCOPE_SERVER = read("src/lib/scope-server.ts");
check("the report is handed over with addresses withheld by role",
      DATASET_ROUTE.includes("hideAddresses(narrowReport(result.report, who.caller), who.caller)"), true);
check("and so are the recipients of letters sent",
      ACTIVITY_ROUTE.includes("hideRecipients(emailsFromRows("), true);
check("by the same permission the screens and Access Control use",
      SCOPE_SERVER.includes('return can(caller.role, "view-tenant-emails");'), true);
check("and the database says the same since 0024",
      existsSync(path.join(HERE, "..", "supabase", "migrations", "0024_addresses_csd_only.sql")), true);

section("Every tenant is listed, not only those who owe");

check("Outstanding Balances opens on All tenants, with Everyone who owes and Overdue only",
      DASHBOARD.includes('useState<"all" | "owing" | "overdue">("all")') &&
        DASHBOARD.includes('["all", "All", plain.length]') &&
        DASHBOARD.includes('["overdue", "Overdue", overdueOnly.length]'), true);
check("and the plain list no longer drops moved-out tenants through the Live tab",
      /const plain = useMemo\(\(\) => \{[\s\S]{0,200}scope\(ds\.accounts\)\s*\.filter\(\(a\) => \(property/.test(DASHBOARD) &&
        !/const plain[\s\S]{0,400}a\.status === status/.test(DASHBOARD), true);
check("the chase timeline lists every tenant, marking those not chased",
      CHASE_CARD.includes("bills.length > 0 ? bills.map((b) => row(a, b)) : [row(a, null)]") &&
        CHASE_CARD.includes('label="In credit, not chased"') && CHASE_CARD.includes('label="Nothing owed"'), true);

section("Letters go out in batches, paced, and a long morning carries on");

const VERCEL_JSON = read("vercel.json");
const SEND_LETTERS = read("src/lib/send-letters.ts");
check("each run uses the free plan's five-minute maximum",
      CRON.includes("export const maxDuration = 300;") &&
        read("src/app/api/cron/continue/route.ts").includes("export const maxDuration = 300;"), true);
check("only letters that will really leave are paced; held-back ones are recorded at once",
      CRON.includes("for (const row of staying) await handle(row);") &&
        CRON.includes("mayLeave(letterOf(row, byId.get(row.tenant_id)!.companyName), gate).ok"), true);
check("each part counts what the last minute really sent, so the ceiling holds across hand-overs",
      CRON.includes("const paced = await sendPaced(leaving, handle, { pacing, deadline: sendBy, sentJustBefore });") &&
        CRON.includes("sent_at: new Date().toISOString() })"), true);
check("with the pace read from the environment",
      CRON.includes("const pacing = pacingFromEnv();"), true);
check("no run calls itself: that is what tripped Vercel's 508 loop detection",
      !CRON.includes("continueInAnotherRun") && !CRON.includes("VERCEL_PROJECT_PRODUCTION_URL"), true);
check("a run left with letters just records them; a later scheduled cron sends the rest",
      CRON.includes("lettersDeferred = paced.deferred;") && !CRON.includes("await continueInAnotherRun("), true);
check("a follow-up records over the day and carries the earlier parts' letters",
      CRON.includes("sentEarlier: (prev.sentEarlier ?? 0) + (prev.lettersSent ?? 0),"), true);
/*
 * Read as data, not matched as text. Vercel's build machine hands "npm run
 * build" its own rewrite of vercel.json, and a guard that matched the file's
 * exact spacing failed two deployments on 14-15 October while passing
 * everywhere else.
 */
let crons: { path?: string; schedule?: string }[] = [];
try {
  crons = (JSON.parse(VERCEL_JSON || "{}") as { crons?: typeof crons }).crons ?? [];
} catch {
  crons = [];
}
/* The morning is several separate daily crons, not one run calling itself.
   Each is once a day (free-plan rule) and none calls itself, so the 508
   cannot happen. UTC 4,5,6,7 is 12,1,2,3 Singapore (noon since 3 December). */
check("the morning is carried by four daily crons, each once a day, none calling itself",
      crons.filter((c) => c.path === "/api/cron").length === 1 &&
        crons.filter((c) => c.path === "/api/cron/continue").length === 3 &&
        crons.every((c) => !(c.path ?? "").includes("?")) &&
        crons.every((c) => /^0 \d+ \* \* \*$/.test(c.schedule ?? "")) &&
        new Set(crons.map((c) => c.schedule)).size === crons.length &&
        read("src/app/api/cron/continue/route.ts").includes('url.searchParams.set("continue", "1");'), true);
check("Send all on Reminder Emails sends in the same paced batches",
      REMINDERS_SCREEN.includes("const report = await sendLettersPaced(") &&
        SEND_LETTERS.includes("export async function sendLettersPaced("), true);

section("The Late Payment Fees screen shows each tenant's billing date");

const LATEFEES_SCREEN = code(path.join(APP, "late-fees", "page.tsx"));
check("the fee screen names the bills each fee is for, and marks ad hoc ones",
      LATEFEES_SCREEN.includes("<BilledOn bills={l.feeBills} regularDay={rules.regularBillingDay} />") &&
        LATEFEES_SCREEN.includes("function BilledOn(") &&
        LATEFEES_SCREEN.includes('isAdHoc(b.billedOn, regularDay) ? <Tag>Ad hoc</Tag> : null'), true);

/* =========================== each login's dormitories and tasks (0029) ---
 * MES share the work between officers: an administrator decides which
 * dormitories each login sees and which tasks it may do. The rules are
 * tested in test-access.mts and, in the database, test-access-rls.mjs; these
 * check every door is wired to them, because a rule a route does not ask is
 * a rule that is not there.
 */
section("Each login's dormitories and tasks reach every door");

const API_AUTH = code(path.join(LIB, "api-auth.ts"));
check("the caller's access is read from the profile, never the request",
      API_AUTH.includes('read("role, rm_key, dorms, tasks")') &&
        API_AUTH.includes("access: effectiveAccess(role, accessFromRow(row))"), true);
check("and a database without 0029 still signs everybody in",
      API_AUTH.includes('profile = await read("role, rm_key")'), true);
check("so does the browser's sign-in",
      code(path.join(LIB, "supabase-auth.ts")).includes("PROFILE_COLUMNS_BEFORE_0029"), true);
check("upload asks for the Upload task as well as the role",
      API_AUTH.includes('MAY_UPLOAD.includes(caller.role) && callerHasTask(caller, "upload")'), true);

const SESSION_CODE = code(path.join(LIB, "session.tsx"));
check("the screens' can() is the role narrowed by the login's tasks",
      SESSION_CODE.includes("can: (c: Capability) => allows(role, access, c)"), true);
check("and scope() narrows by dormitory as well as by manager",
      SESSION_CODE.includes("mine.filter((a) => seesDorm(role, access, a.property))"), true);

const ACT = code(path.join(APP, "api", "activity", "route.ts"));
check("a call, promise, letter or fee is checked against the login's tasks",
      ACT.includes("callerCan(who.caller, needed)"), true);
check("a letter is checked against which letter it is",
      ACT.includes("if (!callerMaySend(who.caller, templateId))"), true);
check("a promise a call made goes with the call",
      ACT.includes('fromCall && can(who.caller.role, needed) && callerCan(who.caller, "log-calls")'), true);

check("What Changed narrows to the caller's tenants before comparing",
      code(path.join(APP, "api", "movement", "route.ts")).includes("narrowAccounts(older.report.accounts, who.caller)"), true);

const USERS_ROUTE = code(path.join(APP, "api", "users", "route.ts"));
check("access is checked against the role before it is saved",
      USERS_ROUTE.includes("cleanAccess(body.access, theirRole!)") &&
        USERS_ROUTE.includes("cleanAccess(body.access ?? null, role)"), true);
check("an administrator is never narrowed",
      USERS_ROUTE.includes("if (!isRestrictable(theirRole))"), true);
check("and every change is in the audit trail",
      USERS_ROUTE.includes('action: "user.access"'), true);
check("a role change keeps what the new role can do",
      USERS_ROUTE.includes("accessForRole(theirAccess, role)"), true);

check("User Management edits dormitories and tasks",
      code(path.join(APP, "users", "page.tsx")).includes("<EditAccess") &&
        code(path.join(APP, "users", "page.tsx")).includes("<AccessFields role={role} value={access}"), true);

/* Screens that rode on canAct, the reminder permission, which every one of
   these roles held until the tasks were split. */
check("Upload asks the upload permission", code(path.join(APP, "upload", "page.tsx")).includes('const canAct = can("upload-reports")'), true);
check("Late fees asks the fee permission", code(path.join(APP, "late-fees", "page.tsx")).includes('const mayRaise = can("raise-late-fees")'), true);
check("Send By Hand offers only the letters this login may send",
      code(path.join(HERE, "..", "src", "components", "ManualSend.tsx")).includes('maySend(s === "final-notice" ? "final-21st" : "reminder-7th")') &&
        code(path.join(HERE, "..", "src", "components", "ManualSend.tsx")).includes("stages={stages}") &&
        code(path.join(HERE, "..", "src", "components", "HandComposer.tsx")).includes(".filter((s) => stages.includes(s))"), true);

const MIG = read(path.join(HERE, "..", "supabase", "migrations", "0029_user_access.sql"));
check("0029 adds the two columns", MIG.includes("add column if not exists dorms text[]") &&
      MIG.includes("add column if not exists tasks text[]"), true);
check("and rebuilds the write policies, which as FOR ALL also granted reading",
      MIG.includes("drop policy if exists %I on %I', w.prefix || '_write'") &&
        MIG.includes("for insert with check"), true);
check("every tenant table's read checks the dormitory",
      ["tenants_read", "snapshots_read", "invoices_read", "giro_read", "calls_read", "promises_read",
        "late_fees_read", "emails_read", "contacts_read"].every((p) => MIG.includes(`create policy ${p}`)), true);

/* =================================================== the reminder minimum ---
 * "Allow min AR limit for reminder alerts, e.g. $1,000, set by the
 * administrator." One setting, read by the 9am run and the screens from the
 * same place, decided by the same function.
 */
section("The reminder minimum is one setting, used everywhere a reminder is decided");

const RT = code(path.join(LIB, "reminder-timing.ts"));
check("lettersToWrite holds back a letter under the minimum",
      RT.includes("if (underMinimum(l.amount, balance, w))") && RT.includes('reason: "minimum"'), true);
check("the stored window carries it", code(path.join(LIB, "reminder-window.ts")).includes("minAmount: v.minAmount === undefined"), true);
check("Settings sends it, the route checks it",
      code(path.join(APP, "settings", "page.tsx")).includes("minAmount: Number(shownMin)") &&
        code(path.join(APP, "api", "settings", "reminders", "route.ts")).includes("minAmount > MAX_MIN_AMOUNT"), true);
check("the 9am run decides with the stored window, minimum and all",
      code(path.join(APP, "api", "cron", "route.ts")).includes("const decided = lettersToWrite(due, sent.letters, days)"), true);
check("Reminder Emails says how many were held by it",
      code(path.join(APP, "reminders", "page.tsx")).includes('underMinimum: decided.held.filter((h) => h.reason === "minimum")'), true);
check("and All tenants marks them",
      code(path.join(HERE, "..", "src", "components", "ChaseTimeline.tsx")).includes("underMinimum(bill.amount, a.total, window)"), true);

/* ------------- an administrator approving the app is not a failed connect --- */

console.log("\nAn organisation-wide approval from Microsoft lands as approved");
const MS_CB = code(path.join(APP, "api", "mail", "microsoft", "callback", "route.ts"));
check("the callback reads admin_consent before it looks for a code",
      MS_CB.indexOf('searchParams.get("admin_consent")') !== -1 &&
        MS_CB.indexOf('searchParams.get("admin_consent")') < MS_CB.indexOf('searchParams.get("code")'), true);
check("and Settings says so",
      code(path.join(HERE, "..", "src", "components", "MailAccounts.tsx")).includes('outcome === "approved"'), true);

console.log("\nEvery sign-in and return address goes through siteAddress (3 December: localhost on the live site)");
const CONNECT = code(path.join(APP, "api", "mail", "connect", "route.ts"));
check("Connect Outlook builds its link for the address the person is on",
      CONNECT.includes("microsoftConfig(process.env, request)"), true);
check("Connect Google too", CONNECT.includes("clientFor(db, process.env, request)"), true);
check("Microsoft's callback swaps the code with the same address it sent",
      MS_CB.includes("microsoftConfig(process.env, request)") && MS_CB.includes("siteAddress(process.env, request)"), true);
const routesReadingAppUrl = appFiles
  .filter((f) => f.startsWith(APP) && /process\.env\.(NEXT_PUBLIC_)?APP_URL/.test(code(f)))
  .map((f) => path.relative(APP, f));
check("no route reads APP_URL for itself", routesReadingAppUrl.join(", "), "");

/* ------------------------------------------- 3 December client meeting --- */

section("Client Contacts lists every stored address, and only an administrator changes one");
const CONTACTS_API = code(path.join(APP, "api", "contacts", "route.ts"));
const CONTACTS_PAGE = code(path.join(APP, "contacts", "page.tsx"));
const getPart = CONTACTS_API.slice(CONTACTS_API.indexOf("export async function GET"), CONTACTS_API.indexOf("export async function PUT"));
const putPart = CONTACTS_API.slice(CONTACTS_API.indexOf("export async function PUT"));
check("reading them needs the address permission, before anything is read",
      getPart.includes("if (!mayReadAddresses(who.caller))") &&
        getPart.indexOf("mayReadAddresses(who.caller)") < getPart.indexOf("serverSupabase()"), true);
check("a login narrowed to some dormitories gets only those clients",
      getPart.includes("if (isNarrowed(who.caller))") && getPart.includes("narrowReport(newest.report, who.caller)"), true);
check("changing one needs edit-tenant-emails, before anything is read",
      putPart.includes('if (!callerCan(who.caller, "edit-tenant-emails"))') &&
        putPart.indexOf('callerCan(who.caller, "edit-tenant-emails")') < putPart.indexOf("serverSupabase()"), true);
check("the new address is added before the old one is removed",
      putPart.indexOf('.upsert(') !== -1 && putPart.indexOf('.upsert(') < putPart.indexOf('.delete()'), true);
check("and the change is in the audit log with before and after",
      putPart.includes('action: "contacts.edit"') && putPart.includes("before: had.map((h) => h.email)") && putPart.includes("after: emails"), true);
check("the screen checks addresses with the same rule as the route",
      CONTACTS_PAGE.includes('from "@/lib/contact-address"') && CONTACTS_API.includes('from "@/lib/contact-address"'), true);
check("after a change every screen reloads the stored report",
      CONTACTS_PAGE.includes("void hydrateFromServer({ fresh: true })"), true);
check("Edit is offered only where the route and the session both allow it",
      CONTACTS_PAGE.includes('const editable = mayEdit && can("edit-tenant-emails")'), true);
check("it is in the menu under Admin",
      /href: "\/contacts",\s*label: "Client Contacts",\s*group: "Admin"/.test(read("src/components/Shell.tsx")), true);

const { ADDRESS, badAddresses, cleanAddresses } = await import("../src/lib/contact-address.ts");
check("an ordinary address is accepted", ADDRESS.test("accounts@company.com.sg"), true);
check("one pasted with its name is refused", ADDRESS.test("Ali <ali@company.com>"), false);
check("so is two in one box", ADDRESS.test("a@b.com; c@d.com"), false);
check("and a stray bracket from an export", ADDRESS.test("someone@company.com.sg>"), false);
check("addresses are stored trimmed, lower case, once each",
      cleanAddresses([" A@B.com ", "a@b.com", ""]).join(","), "a@b.com");
check("and the refused ones are named", badAddresses(["a@b.com", "nope"]).join(","), "nope");

section("The menu sets each group's screens in under a heading");
const SHELL_NOW = code(path.join("src", "components", "Shell.tsx"));
check("each group's screens sit in their own indented group",
      SHELL_NOW.includes('role="group"') && SHELL_NOW.includes("aria-labelledby={headingId}") &&
        SHELL_NOW.includes("border-l border-line-strong pl-2.5"), true);
check("and the heading is in bold dark type with its mark",
      SHELL_NOW.includes("font-bold uppercase tracking-wider text-ink") && SHELL_NOW.includes("<GroupIcon group={group} />"), true);

section("By hand is called Manual send");
check("the Reminder Emails tab says Manual send",
      code(path.join(APP, "reminders", "page.tsx")).includes('["byhand", "Manual send", null]'), true);
check("no tab or button still says By hand",
      /"By hand"|>\s*Send theirs by hand|"Sent by hand"|"I have sent this by hand"/.test(
        code(path.join(APP, "reminders", "page.tsx")) + code(path.join(HERE, "..", "src", "components", "ManualSend.tsx")),
      ), false);
/* 19 December: a client with no address is a row that opens their letter; it
   moves to Sent, where Manual send is a filter of its own. */
section("Manual send lists every client with no address");
const MS = code(path.join(HERE, "..", "src", "components", "ManualSend.tsx"));
const REM_MS = code(path.join(APP, "reminders", "page.tsx"));
check("every client without an address is listed, not only those due today",
      MS.includes('show === "todo" ? toSend : missing') && !MS.includes("lettersToWrite("), true);
check("a row opens the letter for that client",
      MS.includes("onClick={() => setOpen(a)}") && MS.includes("<ComposeForm") && MS.includes("noAddress"), true);
check("a client leaves the list once sent, decided by manualSendState",
      MS.includes("manualSendState(") && MS.includes(".filter((a) => !states.get(a.id)?.done)"), true);
check("Sent has a Manual send filter",
      REM_MS.includes('["manual", "Manual send", sentManual.length]') && REM_MS.includes("sentFound.filter(isManualSend)"), true);
check("the list's link opens Sent on that filter",
      REM_MS.includes('setSentKind("manual")'), true);

check("letters stored as (by hand) still read as manual send",
      code(path.join(LIB, "format.ts")).includes('.replace(/ \\(by hand\\)$/, " (manual send)")'), true);

process.exit(failures === 0 ? 0 : 1);
