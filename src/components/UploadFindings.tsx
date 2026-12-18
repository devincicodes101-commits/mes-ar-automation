"use client";

import { StatusBadge, UploadAgainBadge } from "@/components/ui";
import { formatSgd } from "@/lib/data";
import { needsReupload, worst, type Finding } from "@/lib/upload-checks";

/**
 * Faults that live between the files rather than inside one.
 *
 * Kept above the row-by-row problem list because they are the ones that change
 * what somebody should do next. A tenant row that failed to parse is a
 * curiosity; a contact list for the wrong dormitory means the reminder run
 * will reach five people out of a hundred and ninety and say nothing about it.
 */
export function Findings({
  findings,
  onChooseAgain,
}: {
  findings: Finding[];
  /** Opens the AR report chooser at the top of the page. */
  onChooseAgain?: () => void;
}) {
  if (findings.length === 0) return null;
  const level = worst(findings);
  const again = needsReupload(findings);
  /* A re-upload first, wherever the checks put it. */
  const ordered = [...findings].sort((a, b) => Number(Boolean(b.reupload)) - Number(Boolean(a.reupload)));

  return (
    <div className="border-t border-line-hair">
      <div className="flex flex-wrap items-center gap-2 bg-surface-alt px-5 py-2.5">
        <span className="text-xs font-medium text-ink">Checks on this upload</span>
        {level !== "error" && again ? (
          <UploadAgainBadge label="Upload a corrected file" />
        ) : (
          <StatusBadge
            kind={level === "error" ? "critical" : level === "warning" ? "warning" : "good"}
            label={
              level === "error"
                ? "Do not use this data"
                : level === "warning"
                  ? "Usable, but read these first"
                  : "Nothing of concern"
            }
          />
        )}
      </div>
      <ul className="divide-y divide-line-grid">
        {ordered.map((f, i) => (
          <li
            key={i}
            className={
              f.reupload
                ? "border-l-4 bg-crit-wash px-4 py-4 sm:pl-5 sm:pr-5"
                : "flex items-start gap-3 px-5 py-3"
            }
            style={f.reupload ? { borderLeftColor: "var(--status-critical)" } : undefined}
          >
            <span className={f.reupload ? "block" : "shrink-0 pt-px"}>
              {f.reupload ? (
                <UploadAgainBadge />
              ) : (
                <StatusBadge
                  kind={f.severity === "error" ? "critical" : f.severity === "warning" ? "warning" : "neutral"}
                  label={f.severity === "note" ? "note" : f.severity}
                />
              )}
            </span>
            <div className={f.reupload ? "mt-2.5 min-w-0" : "min-w-0"}>
              <p className={f.reupload ? "text-sm font-semibold text-crit-ink" : "text-xs font-medium text-ink"}>
                {f.title}
              </p>
              <p
                className={`mt-0.5 leading-relaxed ${
                  f.reupload ? "text-xs text-ink" : "text-[11px] text-ink-secondary"
                }`}
              >
                {f.detail}
              </p>
              {f.lines && f.lines.length > 0 ? (
                <ul
                  className={`mt-2 space-y-0.5 text-[11px] ${
                    f.reupload ? "rounded-md border border-crit-line bg-surface px-3 py-2 text-ink" : "text-ink-secondary"
                  }`}
                >
                  {f.lines.slice(0, 8).map((l, j) => (
                    <li key={j}>
                      Row {l.row} · {l.customerCode} · {l.documentNumber || "no invoice number"}
                      {l.description ? ` · ${l.description}` : ""} ·{" "}
                      <span className="font-medium text-crit-ink">
                        no {l.missing.map((m) => (m === "Date" ? "billing date" : m)).join(" or ")}
                      </span>{" "}
                      · SGD {formatSgd(l.amount)}
                    </li>
                  ))}
                  {(f.lineCount ?? f.lines.length) > 8 ? (
                    <li className="text-ink-muted">
                      and {(f.lineCount ?? f.lines.length) - 8} more, listed on Report Warnings once saved
                    </li>
                  ) : null}
                </ul>
              ) : null}
              {f.reupload && onChooseAgain ? (
                <button
                  type="button"
                  onClick={onChooseAgain}
                  className="mt-3 rounded-md border border-accent bg-accent px-4 py-2 text-sm font-medium text-accent-ink"
                >
                  Choose the corrected file
                </button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
