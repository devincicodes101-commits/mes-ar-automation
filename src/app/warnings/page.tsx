"use client";

import Link from "next/link";
import { useEffect } from "react";

import { Card, CardHeader, EmptyState, Loading, StatusBadge, UploadAgainBadge } from "@/components/ui";
import { formatSgd } from "@/lib/data";
import { formatDate, formatDateTime } from "@/lib/format";
import {
  refreshReportWarnings,
  reuploadCount,
  useReportWarnings,
  type StoredWarning,
  type UploadWarnings,
} from "@/lib/report-warnings";
import { useSession } from "@/lib/session";

/**
 * Report Warnings (18 December 2026).
 *
 * What the checks found in the AR report every screen is using, and in the
 * ones uploaded before it. MES asked for it after testing with a line whose
 * date had been deleted: the system counted it and said nothing. Now such a
 * line is left out of every total and named here, with what to do - fix the
 * date and upload the report again - and the menu and the top of every screen
 * point here until that is done.
 *
 * Every other check the upload screen runs is listed too, so this is the one
 * place to look whenever a figure seems wrong.
 */

type Standing = { kind: "critical" | "warning" | "good"; label: string };

function standing(u: UploadWarnings): Standing {
  if (u.findings.some((f) => f.reupload)) return { kind: "critical", label: "Upload again" };
  if (u.verdict === "error" && !u.overriddenAt) return { kind: "critical", label: "Do not use this data" };
  if (u.verdict === "error") return { kind: "warning", label: "Marked usable" };
  if (u.findings.some((f) => f.severity === "warning")) return { kind: "warning", label: "Read these" };
  /* Notes only, or nothing at all: the upload screen's own words for it. */
  return { kind: "good", label: "Nothing of concern" };
}

const ORDER = { error: 0, warning: 1, note: 2 } as const;

export default function WarningsPage() {
  const { uploads, error } = useReportWarnings();
  const { mayOpen } = useSession();

  /* Fresh on every visit: somebody else may have uploaded since. */
  useEffect(() => {
    void refreshReportWarnings();
  }, []);

  if (!uploads) {
    return (
      <Card>
        {error ? (
          <EmptyState title="Could not read the warnings" body={error} />
        ) : (
          <Loading label="Reading the checks on each upload" />
        )}
      </Card>
    );
  }

  if (uploads.length === 0) {
    return (
      <Card>
        <EmptyState
          title="No AR report has been uploaded yet"
          body="Once one is, anything wrong with it is listed here, with what to do about it."
        />
      </Card>
    );
  }

  const [inUse, ...earlier] = uploads;
  return (
    <div className="space-y-5">
      <InUse upload={inUse!} canUpload={mayOpen("/upload")} />
      {earlier.length > 0 ? <Earlier uploads={earlier} /> : null}
    </div>
  );
}

function about(u: UploadWarnings): string {
  return [
    u.fileName ?? "AR report",
    u.reportDate ? `report of ${formatDate(u.reportDate)}` : null,
    `uploaded ${formatDateTime(u.uploadedAt)}${u.by ? ` by ${u.by}` : ""}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

function InUse({ upload, canUpload }: { upload: UploadWarnings; canUpload: boolean }) {
  const s = standing(upload);
  const missing = reuploadCount(upload);

  return (
    <Card>
      <CardHeader
        title="The report in use"
        hint={about(upload)}
        right={missing > 0 ? <UploadAgainBadge /> : <StatusBadge kind={s.kind} label={s.label} />}
      />

      {missing > 0 ? (
        <div className="flex flex-col gap-3 border-b border-crit-line bg-crit-wash px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
          <div className="min-w-0 text-crit-ink">
            <p className="text-sm font-semibold">This report has to be uploaded again.</p>
            <p className="mt-0.5 text-xs leading-relaxed">
              {missing} charge line{missing === 1 ? " is" : "s are"} missing a date, so{" "}
              {missing === 1 ? "it is" : "they are"} left out of every total, reminder and late
              fee until a corrected report is uploaded. Everything else in the report is in use as
              normal.
            </p>
          </div>
          {canUpload ? (
            <Link
              href="/upload"
              className="shrink-0 self-start rounded-md bg-accent px-4 py-2 text-sm font-medium text-accent-ink hover:bg-accent-strong sm:self-auto"
            >
              Upload a corrected report
            </Link>
          ) : null}
        </div>
      ) : null}

      {upload.verdict === "error" && upload.overriddenAt ? (
        <p className="border-b border-line-hair px-4 py-3 text-xs leading-relaxed text-ink-secondary sm:px-5">
          The checks failed and somebody marked this report usable on{" "}
          {formatDateTime(upload.overriddenAt)}
          {upload.overrideNote ? `: “${upload.overrideNote}”` : "."} The 12pm run acts on it.
        </p>
      ) : null}

      {upload.findings.length === 0 ? (
        <p className="px-4 py-5 text-sm text-ink-secondary sm:px-5">
          The checks found nothing wrong with this report.
        </p>
      ) : (
        <FindingList findings={upload.findings} />
      )}
    </Card>
  );
}

/** Re-uploads first, then errors, warnings and notes. */
function FindingList({ findings }: { findings: StoredWarning[] }) {
  const sorted = [...findings].sort(
    (a, b) => Number(b.reupload) - Number(a.reupload) || ORDER[a.severity] - ORDER[b.severity],
  );
  return (
    <ul className="divide-y divide-line-grid">
      {sorted.map((f, i) => (
        <li
          key={i}
          className={f.reupload ? "border-l-4 bg-crit-wash px-4 py-4 sm:px-5" : "px-4 py-3.5 sm:px-5"}
          style={f.reupload ? { borderLeftColor: "var(--status-critical)" } : undefined}
        >
          {f.reupload ? (
            <div className="min-w-0">
              <UploadAgainBadge />
              <p className="mt-2.5 text-sm font-semibold text-crit-ink">{f.title}</p>
              <p className="mt-0.5 text-xs leading-relaxed text-ink">{f.detail}</p>
            </div>
          ) : (
            <div className="flex items-start gap-3">
              <span className="shrink-0 pt-px">
                <StatusBadge
                  kind={f.severity === "error" ? "critical" : f.severity === "warning" ? "warning" : "neutral"}
                  label={f.severity}
                />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-medium text-ink">{f.title}</p>
                <p className="mt-0.5 text-xs leading-relaxed text-ink-secondary">{f.detail}</p>
              </div>
            </div>
          )}
          {f.lines.length > 0 || f.hiddenLines > 0 ? <Lines finding={f} /> : null}
        </li>
      ))}
    </ul>
  );
}

function Lines({ finding }: { finding: StoredWarning }) {
  const shown = finding.lines;
  const total = shown.reduce((n, l) => n + l.amount, 0);
  const notListed = Math.max(0, finding.lineCount - shown.length - finding.hiddenLines);

  return (
    <div className="mt-3 overflow-x-auto rounded-md border border-line-hair bg-surface">
      <table className="w-full border-collapse text-xs sm:min-w-[680px]">
        <thead>
          <tr className="border-b border-line-grid bg-surface-alt text-left">
            <th className="px-3 py-2 font-medium text-ink-muted">Row</th>
            <th className="px-3 py-2 font-medium text-ink-muted">Client</th>
            <th className="px-3 py-2 font-medium text-ink-muted">Invoice</th>
            <th className="hidden px-3 py-2 font-medium text-ink-muted md:table-cell">Charge</th>
            <th className="px-3 py-2 font-medium text-ink-muted">Missing</th>
            <th className="px-3 py-2 text-right font-medium text-ink-muted">Amount (SGD)</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((l, i) => (
            <tr key={i} className="border-b border-line-hair align-top last:border-0">
              <td className="tabular px-3 py-2 text-ink-secondary">{l.row || "-"}</td>
              <td className="px-3 py-2">
                <span className="mono text-[11px] text-ink-secondary">{l.customerCode}</span>
                <span className="block text-ink">{l.companyName}</span>
              </td>
              <td className="mono whitespace-nowrap px-3 py-2 text-[11px] text-ink-secondary">
                {l.documentNumber || "-"}
              </td>
              <td className="hidden px-3 py-2 text-ink-secondary md:table-cell">{l.description || "-"}</td>
              <td className="whitespace-nowrap px-3 py-2 font-medium text-crit-ink">
                {l.missing.map((m) => (m === "Date" ? "Billing date" : m)).join(", ")}
              </td>
              <td className="tabular whitespace-nowrap px-3 py-2 text-right text-ink">{formatSgd(l.amount)}</td>
            </tr>
          ))}
        </tbody>
        {shown.length > 1 ? (
          <tfoot>
            <tr className="border-t border-line-grid bg-surface-alt">
              <td colSpan={5} className="px-3 py-2 text-right font-medium text-ink-secondary">
                Left out of the totals
              </td>
              <td className="tabular whitespace-nowrap px-3 py-2 text-right font-semibold text-ink">
                {formatSgd(total)}
              </td>
            </tr>
          </tfoot>
        ) : null}
      </table>
      {notListed > 0 || finding.hiddenLines > 0 ? (
        <p className="border-t border-line-hair px-3 py-2 text-[11px] text-ink-muted">
          {[
            notListed > 0 ? `${notListed} more not listed here` : null,
            finding.hiddenLines > 0
              ? `${finding.hiddenLines} in dormitories this login does not see`
              : null,
          ]
            .filter(Boolean)
            .join(", ")}
          .
        </p>
      ) : null}
    </div>
  );
}

function Earlier({ uploads }: { uploads: UploadWarnings[] }) {
  return (
    <Card>
      <CardHeader
        title="Earlier uploads"
        hint="What the checks said about each report uploaded before the one in use. Only the report in use affects the figures."
      />
      <ul className="divide-y divide-line-grid">
        {uploads.map((u) => {
          const s = standing(u);
          return (
            <li key={u.id}>
              <details className="group">
                <summary className="flex cursor-pointer list-none flex-col gap-2 px-4 py-3 hover:bg-surface-alt sm:flex-row sm:items-center sm:justify-between sm:px-5">
                  <span className="min-w-0">
                    <span className="block truncate text-sm text-ink">{u.fileName ?? "AR report"}</span>
                    <span className="block text-[11px] text-ink-muted">
                      {u.reportDate ? `Report of ${formatDate(u.reportDate)} · ` : ""}
                      uploaded {formatDateTime(u.uploadedAt)}
                      {u.by ? ` by ${u.by}` : ""}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-3">
                    <StatusBadge kind={s.kind} label={s.label} />
                    <span className="text-[11px] text-accent-text group-open:hidden">
                      {u.findings.length === 0 ? "Details" : `${u.findings.length} finding${u.findings.length === 1 ? "" : "s"}`}
                    </span>
                    <span className="hidden text-[11px] text-accent-text group-open:inline">Hide</span>
                  </span>
                </summary>
                <div className="border-t border-line-hair bg-page">
                  {u.findings.length === 0 ? (
                    <p className="px-4 py-3 text-xs text-ink-secondary sm:px-5">
                      The checks found nothing wrong with this report.
                    </p>
                  ) : (
                    <FindingList findings={u.findings} />
                  )}
                </div>
              </details>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
