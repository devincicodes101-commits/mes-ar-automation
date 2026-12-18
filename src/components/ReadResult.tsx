"use client";

import { Card, UploadAgainBadge } from "@/components/ui";
import { formatSgd } from "@/lib/data";
import { sumExact } from "@/lib/money";
import type { ParseResult } from "@/lib/parser";

/**
 * A tick that draws itself in a disc, or a cross for a file that could not be
 * read. Animated only for something that has just happened; shown still when
 * the page is opened again on a result already seen.
 */
export function DoneMark({
  tone,
  size = "md",
  animate,
}: {
  tone: "good" | "crit";
  size?: "sm" | "md" | "lg";
  animate: boolean;
}) {
  const px = size === "sm" ? 28 : size === "lg" ? 52 : 40;
  const colour = tone === "good" ? "var(--status-good)" : "var(--status-critical)";
  return (
    <span aria-hidden="true" className="relative inline-flex shrink-0" style={{ width: px, height: px }}>
      {animate ? (
        <span className="mark-ring absolute inset-0 rounded-full" style={{ background: colour }} />
      ) : null}
      <span
        className={`relative inline-flex h-full w-full items-center justify-center rounded-full ${animate ? "mark-pop" : ""}`}
        style={{ background: colour }}
      >
        <svg
          viewBox="0 0 24 24"
          width={Math.round(px * 0.56)}
          height={Math.round(px * 0.56)}
          fill="none"
          stroke="#ffffff"
          strokeWidth={3}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path
            className={animate ? "mark-draw" : undefined}
            d={tone === "good" ? "M5 12.5l4.5 4.5L19 7.5" : "M7 7l10 10M17 7L7 17"}
          />
        </svg>
      </span>
    </span>
  );
}

export function Spinner({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className={`${className} motion-safe:animate-spin`}>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.3" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

/**
 * What pressing Read did, said at once and in one place.
 *
 * The figures below changed out of sight and the toast was gone in seconds,
 * so after pressing "Read the file" it was not obvious anything had happened.
 * It says what was read and that it is not saved yet: reading puts the file
 * on this screen only, and "Use this report" is what every other screen,
 * and the 12pm run, goes by.
 */
export function ReadConfirmation({
  results,
  names,
  animate,
}: {
  results: ParseResult[];
  /** File names, in the order of results. */
  names: string[];
  animate: boolean;
}) {
  const readable = results.filter((r) => r.kind !== "unreadable");
  const aging = results.find((r) => r.kind === "ar-aging-detail");
  const summary = results.find((r) => r.kind === "ar-summary");
  const detail = results.find((r) => r.kind === "ar-detail");
  const list = results.find((r) => r.kind === "contact-list");
  const balances = summary ?? aging ?? null;
  const lines = aging ?? detail ?? null;
  const report = balances ?? lines;
  /* Lines held out for a missing date each raise one error as well, so they
     are taken off the count of other unreadable rows rather than said twice. */
  const held = aging && aging.kind === "ar-aging-detail" ? aging.held.length : 0;
  const rowErrors = Math.max(
    0,
    readable.reduce((n, r) => n + r.problems.filter((p) => p.severity === "error").length, 0) - held,
  );

  const facts: string[] = [];
  if (balances) {
    const n = balances.accounts.length;
    facts.push(`${n} client${n === 1 ? "" : "s"}`);
  }
  if (lines) {
    const n = lines.invoices.length;
    facts.push(`${n} charge line${n === 1 ? "" : "s"}`);
  }
  if (balances) {
    facts.push(`SGD ${formatSgd(sumExact(balances.accounts, (a) => a.total))} owed`);
  }
  if (list) {
    const addresses = list.contacts.reduce((n, c) => n + c.emails.length, 0);
    facts.push(
      `${list.contacts.length} compan${list.contacts.length === 1 ? "y" : "ies"} with ${addresses} email address${addresses === 1 ? "" : "es"}`,
    );
  }

  const nothing = readable.length === 0;
  const heading = nothing
    ? results.length === 1
      ? "The file could not be read"
      : "Neither file could be read"
    : results.length === 1
      ? "File read"
      : readable.length === results.length
        ? "Both files read"
        : "One file read, one could not be";

  return (
    <Card
      className={`${animate ? "rise-in" : ""} flex items-start gap-4 px-4 py-4 sm:px-5 ${
        nothing ? "!border-crit-line" : "!border-good-line"
      }`}
    >
      <DoneMark tone={nothing ? "crit" : "good"} animate={animate} />
      <div className="min-w-0 flex-1" role="status">
        <p className={`text-base font-semibold ${nothing ? "text-crit-ink" : "text-good-ink"}`}>{heading}</p>
        <p className="mt-0.5 break-words text-xs text-ink-muted">{names.join(" and ")}</p>
        {facts.length > 0 ? (
          <p className="mt-1.5 text-sm text-ink">{facts.join(" · ")}</p>
        ) : null}
        {held > 0 ? (
          <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
            <UploadAgainBadge />
            <p className="text-sm font-semibold text-crit-ink">
              {held} charge line{held === 1 ? " has" : "s have"} no date and {held === 1 ? "is" : "are"} left
              out of every total. Upload a corrected report.
            </p>
          </div>
        ) : null}
        {rowErrors > 0 ? (
          <p className="mt-1.5 text-xs font-medium text-warn-ink">
            {rowErrors} row{rowErrors === 1 ? "" : "s"} could not be used. {rowErrors === 1 ? "It is" : "They are"} listed below.
          </p>
        ) : null}
        <p className="mt-1.5 text-xs text-ink-secondary">
          {nothing
            ? "See why below, then choose another file."
            : held > 0 && report
              ? <>Not saved yet. You can still press <b>Use this report</b> for everything else, then upload the corrected file.</>
            : report
              ? <>Not saved yet. Check what was found below, then press <b>Use this report</b>.</>
              : <>Not saved yet. Check below, then press <b>Save these addresses</b>.</>}
        </p>
      </div>
    </Card>
  );
}
