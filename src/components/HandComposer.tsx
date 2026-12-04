"use client";

import { useEffect, useMemo, useState } from "react";

import { formatSgd, invoicesForAccount } from "@/lib/data";
import type { Account } from "@/lib/types";
import type { LetterId } from "@/lib/letters";
import { renderWording } from "@/lib/letter-wording";
import { useLetterWording } from "@/lib/use-letter-wording";
import { billRuns } from "@/lib/reminder-timing";
import { currentPeriod, inSingapore } from "@/lib/schedule";
import { hydrateActivity } from "@/lib/store";
import { describe, sendLetters } from "@/lib/send-letters";
import { useToast } from "@/lib/session";
import { Card, CardHeader } from "@/components/ui";

/**
 * Write one reminder by hand and send it from the system.
 *
 * For the tenant whose address the system does not have: an officer finds it
 * on the phone or in an old email, types it here, and sends the letter in the
 * wording saved on Settings without leaving for Outlook. The letter is filled
 * in for the tenant they pick, and every word can still be changed before it
 * goes.
 *
 * Sent with the reminder's own ids and the tenant's open bills, so it counts
 * as that letter: the 12pm run does not send the same reminder for those bills
 * again.
 */

const NAMES: Record<LetterId, string> = {
  "first-reminder": "First reminder",
  "final-notice": "Final notice",
};

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function HandComposer({
  accounts,
  invoices,
  stages,
}: {
  /** Every tenant this person may write to, not only those without an address. */
  accounts: Account[];
  invoices: Parameters<typeof invoicesForAccount>[1];
  /**
   * The letters this person may send (0029): both for most, one for an
   * officer given only the first reminder or only the final notice, none for
   * somebody who may not write to tenants at all.
   */
  stages: readonly LetterId[];
}) {
  const { notify } = useToast();
  const { wording } = useLetterWording();

  const [find, setFind] = useState("");
  const [tenant, setTenant] = useState<Account | null>(null);
  const [stage, setStage] = useState<LetterId>(stages[0] ?? "first-reminder");
  const canAct = stages.includes(stage);
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  /* True once somebody types in the letter, so changing the tenant or the
     letter does not throw their words away without asking. */
  const [touched, setTouched] = useState(false);
  const [sending, setSending] = useState(false);

  const matches = useMemo(() => {
    const q = find.trim().toLowerCase();
    if (q === "") return [];
    return accounts
      .filter((a) => a.companyName.toLowerCase().includes(q) || a.customerCode.toLowerCase().includes(q))
      .slice(0, 8);
  }, [accounts, find]);

  /* The tenant's open bills: what the letter is about, and what it covers. */
  const bills = useMemo(
    () => (tenant ? billRuns(invoicesForAccount(tenant, invoices)) : []),
    [tenant, invoices],
  );

  const today = inSingapore().iso;
  const owed = Number(amount.replace(/,/g, ""));
  const amountOk = amount.trim() !== "" && Number.isFinite(owed) && owed > 0;

  function fill(next: { tenant?: Account | null; stage?: LetterId; amount?: number }) {
    const t = next.tenant === undefined ? tenant : next.tenant;
    const s = next.stage ?? stage;
    const n = next.amount ?? (amountOk ? owed : 0);
    if (!t) return;
    const letter = renderWording(s, wording[s], { companyName: t.companyName, grandTotal: n, sentOn: today });
    setSubject(letter.subject);
    setBody(letter.body);
    setTouched(false);
  }

  function pickTenant(a: Account) {
    setTenant(a);
    setFind("");
    setTo(a.emails.join(", "));
    const n = Math.max(0, Math.round(a.total * 100) / 100);
    setAmount(n > 0 ? n.toFixed(2) : "");
    fill({ tenant: a, amount: n });
  }

  function pickStage(s: LetterId) {
    if (touched && !window.confirm("Switch letter? The changes you typed will be replaced by the saved wording.")) return;
    setStage(s);
    fill({ stage: s });
  }

  /* Wording saved on Settings while this is open: picked up unless edited. */
  useEffect(() => {
    if (tenant && !touched) fill({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wording]);

  const addresses = to
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const badAddress = addresses.find((a) => !EMAIL.test(a));
  const leftovers = Array.from(new Set((subject + body).match(/\{\{\w+\}\}/g) ?? []));

  const problem = !tenant
    ? "Pick the client first."
    : addresses.length === 0
      ? "Type the address to send it to."
      : badAddress
        ? `${badAddress} is not an email address.`
        : subject.trim() === "" || body.trim() === ""
          ? "The subject or the letter is empty."
          : leftovers.length > 0
            ? `${leftovers.join(", ")} did not fill in. The client would see it as typed.`
            : null;

  function reset() {
    setTenant(null);
    setTo("");
    setAmount("");
    setSubject("");
    setBody("");
    setTouched(false);
  }

  async function send() {
    if (!tenant || problem) return;
    setSending(true);
    const name = `${NAMES[stage]} (by hand)`;
    const report = await sendLetters([
      {
        tenantId: tenant.id,
        companyName: tenant.companyName,
        to: addresses,
        subject,
        body,
        /* The reminder's own ids, so the 12pm run counts it as this letter. */
        templateId: stage === "final-notice" ? "final-21st" : "reminder-7th",
        templateName: name,
        period: currentPeriod(),
        billedOn: bills.map((b) => b.billedOn),
      },
    ]);
    setSending(false);
    const said = describe(report, name);
    notify(report.sent > 0 ? `${NAMES[stage]} sent to ${tenant.companyName}` : said.title, report.sent > 0 ? `To ${addresses.join(", ")}.` : said.detail);
    await hydrateActivity(true);
    if (report.sent > 0) reset();
  }

  return (
    <Card>
      <CardHeader
        title="Write and send an email"
        hint="Pick a client and a letter. It starts in the wording saved on Settings, and you can change anything before sending."
      />
      <div className="space-y-4 px-4 py-4 sm:px-5">
        {/* 1. The tenant */}
        <div>
          <span className="mb-1.5 block text-xs font-medium text-ink-secondary">Client</span>
          {tenant ? (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-line-hair bg-surface-alt px-3 py-2 text-sm">
              <span className="font-medium text-ink">{tenant.companyName}</span>
              <span className="mono text-[11px] text-ink-muted">{tenant.customerCode}</span>
              <span className="tabular text-[11px] text-ink-secondary">owes SGD {formatSgd(tenant.total)}</span>
              <button
                type="button"
                onClick={() => {
                  if (touched && !window.confirm("Pick another client? The letter you typed will be cleared.")) return;
                  reset();
                }}
                className="ml-auto rounded border border-line-hair px-2 py-0.5 text-[11px] text-ink-secondary hover:border-line-strong"
              >
                Change
              </button>
            </div>
          ) : (
            <div className="relative">
              <input
                type="search"
                value={find}
                onChange={(e) => setFind(e.target.value)}
                placeholder="Type a company name or DORM code"
                aria-label="Find the client"
                className="w-full rounded-md border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-muted"
              />
              {matches.length > 0 ? (
                <ul className="mt-1 divide-y divide-line-grid rounded-md border border-line-hair bg-surface">
                  {matches.map((a) => (
                    <li key={a.id}>
                      <button
                        type="button"
                        onClick={() => pickTenant(a)}
                        className="flex w-full flex-wrap items-center gap-2 px-3 py-2 text-left text-sm hover:bg-surface-alt"
                      >
                        <span className="text-ink">{a.companyName}</span>
                        <span className="mono text-[11px] text-ink-muted">{a.customerCode}</span>
                        <span className="ml-auto text-[11px] text-ink-muted">
                          {a.emails.length === 0 ? "no address on file" : a.emails.join(", ")}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : find.trim() !== "" ? (
                <p className="mt-1.5 text-[11px] text-ink-muted">No client matches.</p>
              ) : null}
            </div>
          )}
        </div>

        {tenant ? (
          <>
            {/* 2. Which letter, and how much it asks for */}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <div>
                <span className="mb-1.5 block text-xs font-medium text-ink-secondary">Letter</span>
                <div className="inline-flex gap-1 rounded-md bg-surface-alt p-1" role="group" aria-label="Which letter">
                  {(["first-reminder", "final-notice"] as const).filter((s) => stages.includes(s)).map((s) => (
                    <button
                      key={s}
                      type="button"
                      aria-pressed={stage === s}
                      onClick={() => pickStage(s)}
                      className={`whitespace-nowrap rounded px-3 py-1.5 text-xs ${
                        stage === s
                          ? "bg-surface font-medium text-accent-text shadow-sm"
                          : "text-ink-muted hover:text-ink-secondary"
                      }`}
                    >
                      {NAMES[s]}
                    </button>
                  ))}
                </div>
              </div>
              <label className="block sm:w-48">
                <span className="mb-1.5 block text-xs font-medium text-ink-secondary">Amount in the letter (SGD)</span>
                <input
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  onBlur={() => {
                    if (amountOk && !touched) fill({ amount: owed });
                  }}
                  className="tabular w-full rounded-md border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
                />
              </label>
              {touched ? (
                <button
                  type="button"
                  onClick={() => fill({})}
                  className="self-start rounded-md border border-line-hair px-3 py-2 text-xs text-ink-secondary hover:border-line-strong sm:self-end"
                >
                  Start again from the saved wording
                </button>
              ) : null}
            </div>

            {/* 3. Where it goes */}
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-ink-secondary">Send to</span>
              <input
                value={to}
                onChange={(e) => setTo(e.target.value)}
                placeholder="name@company.com, second@company.com"
                className="w-full rounded-md border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-muted"
              />
              <span className="mt-1 block text-[11px] text-ink-muted">
                Several addresses can be separated by commas. This sends this one letter only; it does not
                save the address for the automatic run.
              </span>
            </label>

            {/* 4. The letter itself */}
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-ink-secondary">Subject</span>
              <input
                value={subject}
                onChange={(e) => {
                  setSubject(e.target.value);
                  setTouched(true);
                }}
                className="w-full rounded-md border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
              />
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-ink-secondary">
                Letter, change anything you want before sending
              </span>
              <textarea
                value={body}
                onChange={(e) => {
                  setBody(e.target.value);
                  setTouched(true);
                }}
                rows={14}
                className="w-full rounded-md border border-line-strong bg-surface px-3 py-2 text-sm leading-relaxed text-ink"
              />
            </label>

            <div className="flex flex-wrap items-center gap-2 border-t border-line-hair pt-4">
              <button
                type="button"
                onClick={() => void send()}
                disabled={!canAct || sending || problem !== null}
                className="rounded-md border border-accent bg-accent px-4 py-2 text-sm font-medium text-accent-ink disabled:cursor-not-allowed disabled:opacity-40"
              >
                {sending ? "Sending..." : `Send the ${NAMES[stage].toLowerCase()}`}
              </button>
              <span className="text-[11px] text-ink-muted">
                {!canAct
                  ? "Your login cannot send this letter."
                  : problem ??
                    `Counts as this client's ${NAMES[stage].toLowerCase()} for their open bills, so the 12pm run will not send it again.`}
              </span>
            </div>
          </>
        ) : null}
      </div>
    </Card>
  );
}
