import { NextResponse } from "next/server";

import { callerCan, identify } from "@/lib/api-auth";
import { seesDorm } from "@/lib/access";
import { serverSupabase } from "@/lib/supabase-server";

/**
 * Report Warnings: what the checks said about each AR report uploaded, newest
 * first (18 December 2026).
 *
 * MES asked for one place that says what is wrong with the report in use and
 * what to do about it - starting with a charge line that has lost its date,
 * which has to be fixed in the file and uploaded again. The findings were
 * already stored with each upload (uploads.checks, 0021) so the 12pm run could
 * read the verdict. This reads the same record for people.
 *
 * For whoever may upload: the action every warning ends in is "upload the
 * report again", so the screen belongs to the people who can. A login narrowed
 * to some dormitories sees only their dormitories' lines.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** How many uploads the log goes back. */
const UPLOADS = 12;

interface StoredLine {
  sheet?: string;
  row?: number;
  customerCode?: string;
  companyName?: string;
  property?: string;
  transactionType?: string;
  documentNumber?: string;
  description?: string;
  amount?: number;
  missing?: string[];
}

interface StoredFinding {
  severity?: string;
  title?: string;
  detail?: string;
  reupload?: boolean;
  lines?: StoredLine[];
  lineCount?: number;
}

export async function GET(request: Request) {
  const who = await identify(request);
  if (!who.ok) {
    return NextResponse.json({ ok: false, error: who.error }, { status: who.status });
  }
  if (!callerCan(who.caller, "upload-reports")) {
    return NextResponse.json(
      { ok: false, error: "Report Warnings is for the people who upload the AR report." },
      { status: 403 },
    );
  }

  let db;
  try {
    db = serverSupabase();
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }

  const r = await db
    .from("uploads")
    .select("id, uploaded_at, ar_filename, report_date, checks, verdict, override_at, override_note")
    .order("uploaded_at", { ascending: false })
    .limit(UPLOADS);
  if (r.error) {
    return NextResponse.json(
      { ok: false, error: `The uploads could not be read: ${r.error.message}` },
      { status: 502 },
    );
  }

  /* Who uploaded each, from the Activity Log: the upload row's own uploaded_by
     is written by the import function, which runs as the service role. */
  const by = new Map<string, string>();
  const log = await db
    .from("audit_log")
    .select("actor_name, meta")
    .eq("action", "report.upload")
    .order("at", { ascending: false })
    .limit(UPLOADS * 3);
  for (const row of (log.data ?? []) as { actor_name: string; meta: { uploadId?: string } | null }[]) {
    const id = row.meta?.uploadId;
    if (id && !by.has(id)) by.set(id, row.actor_name);
  }

  const caller = who.caller;
  const narrowed = caller.access.dorms !== null;

  const uploads = ((r.data ?? []) as {
    id: string;
    uploaded_at: string;
    ar_filename: string | null;
    report_date: string | null;
    checks: StoredFinding[] | null;
    verdict: string | null;
    override_at: string | null;
    override_note: string | null;
  }[]).map((u) => ({
    id: u.id,
    uploadedAt: u.uploaded_at,
    fileName: u.ar_filename,
    reportDate: u.report_date,
    verdict: u.verdict,
    overriddenAt: u.override_at,
    overrideNote: u.override_note,
    by: by.get(u.id) ?? null,
    findings: (Array.isArray(u.checks) ? u.checks : []).map((f) => {
      const all = Array.isArray(f.lines) ? f.lines : [];
      const lines = narrowed
        ? all.filter((l) => seesDorm(caller.role, caller.access, l.property ?? null))
        : all;
      return {
        severity: f.severity === "error" || f.severity === "warning" ? f.severity : "note",
        title: String(f.title ?? ""),
        detail: String(f.detail ?? ""),
        reupload: f.reupload === true,
        lines: lines.map((l) => ({
          row: Number(l.row ?? 0),
          customerCode: String(l.customerCode ?? ""),
          companyName: String(l.companyName ?? ""),
          property: String(l.property ?? ""),
          transactionType: String(l.transactionType ?? ""),
          documentNumber: String(l.documentNumber ?? ""),
          description: String(l.description ?? ""),
          amount: Number(l.amount ?? 0),
          missing: Array.isArray(l.missing) ? l.missing.map(String) : [],
        })),
        /* Every line the finding is about, including any not stored and any
           in dormitories this login does not see. */
        lineCount: Math.max(Number(f.lineCount ?? 0), all.length),
        hiddenLines: all.length - lines.length,
      };
    }),
  }));

  return NextResponse.json({ ok: true, uploads });
}
