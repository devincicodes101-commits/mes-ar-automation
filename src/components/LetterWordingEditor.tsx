"use client";

import { useEffect, useMemo, useState } from "react";

import type { LetterId } from "@/lib/letters";
import {
  STANDARD_WORDING,
  checkWording,
  renderWording,
  type Wording,
} from "@/lib/letter-wording";
import { useLetterWording } from "@/lib/use-letter-wording";
import { useReminderWindow } from "@/lib/use-reminder-window";
import { useToast } from "@/lib/session";
import { inSingapore } from "@/lib/schedule";
import { formatDateTime } from "@/lib/format";
import { Card, CardHeader, Skeleton, StatusBadge, Tag } from "@/components/ui";

/**
 * The one place the reminder wording is changed.
 *
 * Two sections, the first reminder and the final notice. What is saved here is
 * what every tenant receives: the 12pm run sends it, and so does every letter
 * sent by hand from Reminder Emails. There is no per-tenant version any more.
 */

const PLACEHOLDERS: [string, string][] = [
  ["{{company}}", "company name"],
  ["{{amount}}", "amount owed for that bill"],
  ["{{today}}", "the date on the letter"],
  ["{{dueBy}}", "the pay-by date"],
];

/* A made-up tenant for the preview, so nobody reads a real balance into it. */
const SAMPLE = { companyName: "SAMPLE CLIENT PTE. LTD.", grandTotal: 7903.84 };

export function LetterWordingEditor({ canEdit }: { canEdit: boolean }) {
  const stored = useLetterWording();
  const { window } = useReminderWindow();

  if (stored.source === "loading") {
    return (
      <Card>
        <div className="space-y-3 px-4 py-4 sm:px-5">
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-9 w-full rounded-lg" />
          <Skeleton className="h-64 w-full rounded-lg" />
        </div>
      </Card>
    );
  }

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader
          title="Email wording"
          hint="What the first reminder and the final notice say, for every client."
        />
        <div className="space-y-3 px-4 py-3.5 text-xs leading-relaxed text-ink-secondary sm:px-5">
          <p>
            Saving here changes the letter for <b className="text-ink">every client</b>. The 12pm
            run sends this wording, and so does any reminder sent by hand from Reminder Emails.
          </p>
          <div>
            <p className="font-medium text-ink-secondary">
              Type these anywhere and they are filled in for each client on the day it goes:
            </p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {PLACEHOLDERS.map(([v, means]) => (
                <span
                  key={v}
                  className="inline-flex items-center gap-1 rounded-full border border-line-hair bg-surface px-2 py-0.5 text-[11px]"
                >
                  <code className="text-accent-text">{v}</code>
                  <span className="text-ink-muted">{means}</span>
                </span>
              ))}
            </div>
          </div>
          {stored.error ? (
            <p className="text-crit-ink">
              The saved wording could not be read, so MES&apos;s standard letters are shown:{" "}
              {stored.error}
            </p>
          ) : null}
        </div>
      </Card>

      <Section
        stage="first-reminder"
        title="First reminder"
        when={`${window.first} ${window.first === 1 ? "day" : "days"} after billing`}
        saved={stored.wording["first-reminder"]}
        savedAt={stored.source === "database" ? stored.updatedAt : null}
        canEdit={canEdit}
        save={stored.save}
      />
      <Section
        stage="final-notice"
        title="Final notice"
        when={`${window.final} ${window.final === 1 ? "day" : "days"} after billing`}
        saved={stored.wording["final-notice"]}
        savedAt={stored.source === "database" ? stored.updatedAt : null}
        canEdit={canEdit}
        save={stored.save}
      />
    </div>
  );
}

function Section({
  stage,
  title,
  when,
  saved,
  savedAt,
  canEdit,
  save,
}: {
  stage: LetterId;
  title: string;
  when: string;
  /** The wording in use now. */
  saved: Wording;
  savedAt: string | null;
  canEdit: boolean;
  save: ReturnType<typeof useLetterWording>["save"];
}) {
  const { notify } = useToast();
  const [subject, setSubject] = useState(saved.subject);
  const [body, setBody] = useState(saved.body);
  const [busy, setBusy] = useState(false);

  /* A save, here or in another tab, becomes the new starting point. */
  useEffect(() => {
    setSubject(saved.subject);
    setBody(saved.body);
  }, [saved.subject, saved.body]);

  const standard = STANDARD_WORDING[stage];
  const isStandard = saved.subject === standard.subject && saved.body === standard.body;
  const unchanged = subject === saved.subject && body === saved.body;
  const looksStandard = subject === standard.subject && body === standard.body;
  const problem = checkWording(subject, body);

  const preview = useMemo(
    () => renderWording(stage, { subject, body }, { ...SAMPLE, sentOn: inSingapore().iso }),
    [stage, subject, body],
  );

  async function onSave() {
    setBusy(true);
    const r = await save(stage, { subject, body });
    setBusy(false);
    if (r.ok) notify(`${title} saved`, "Every client gets this wording from now on, including the 12pm run.");
    else notify(`${title} not saved`, r.error);
  }

  return (
    <Card>
      <CardHeader
        title={title}
        hint={
          isStandard
            ? "MES's standard wording."
            : `Changed from MES's standard wording${savedAt ? `, last saved ${formatDateTime(savedAt)}` : ""}.`
        }
        right={
          <div className="flex flex-wrap items-center gap-2">
            <Tag>{when}</Tag>
            {!unchanged ? <StatusBadge kind="warning" label="Not saved yet" /> : null}
          </div>
        }
      />
      <div className="space-y-4 px-4 py-4 sm:px-5">
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-ink-secondary">Subject line</span>
          <input
            value={subject}
            disabled={!canEdit}
            onChange={(e) => setSubject(e.target.value)}
            className="w-full rounded-md border border-line-strong bg-surface px-3 py-2 text-sm text-ink disabled:opacity-60"
          />
        </label>

        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-ink-secondary">Letter</span>
          <textarea
            value={body}
            disabled={!canEdit}
            onChange={(e) => setBody(e.target.value)}
            rows={16}
            className="w-full rounded-md border border-line-strong bg-surface px-3 py-2 text-sm leading-relaxed text-ink disabled:opacity-60"
          />
        </label>

        {problem ? <p className="text-xs text-crit-ink">{problem}</p> : null}

        <details className="rounded border border-line-hair">
          <summary className="cursor-pointer px-3 py-2 text-xs text-ink-secondary">
            Preview, as a client would receive it today
          </summary>
          <div className="border-t border-line-hair px-3 py-2 text-xs text-ink">
            <span className="text-ink-muted">Subject: </span>
            {preview.subject}
          </div>
          <pre className="max-h-80 overflow-auto whitespace-pre-wrap px-3 pb-3 font-mono text-[11px] leading-relaxed text-ink">
            {preview.body}
          </pre>
        </details>

        {canEdit ? (
          <div className="flex flex-wrap items-center gap-2 border-t border-line-hair pt-4">
            <button
              type="button"
              onClick={() => void onSave()}
              disabled={busy || unchanged || problem !== null}
              className="rounded-md border border-accent bg-accent px-4 py-2 text-sm font-medium text-accent-ink disabled:cursor-not-allowed disabled:opacity-40"
            >
              {busy ? "Saving..." : `Save ${title.toLowerCase()}`}
            </button>
            <button
              type="button"
              onClick={() => {
                setSubject(saved.subject);
                setBody(saved.body);
              }}
              disabled={busy || unchanged}
              className="rounded-md border border-line-hair px-4 py-2 text-sm text-ink-secondary hover:border-line-strong hover:text-ink disabled:opacity-40"
            >
              Undo changes
            </button>
            <button
              type="button"
              onClick={() => {
                setSubject(standard.subject);
                setBody(standard.body);
              }}
              disabled={busy || looksStandard}
              className="rounded-md border border-line-hair px-4 py-2 text-sm text-ink-secondary hover:border-line-strong hover:text-ink disabled:opacity-40"
            >
              Restore MES&apos;s standard wording
            </button>
          </div>
        ) : (
          <p className="border-t border-line-hair pt-4 text-[11px] text-ink-muted">
            Only an admin can change the wording.
          </p>
        )}
      </div>
    </Card>
  );
}
