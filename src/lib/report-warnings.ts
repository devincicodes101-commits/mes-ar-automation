"use client";

import { useSyncExternalStore } from "react";

import { authHeader } from "./use-letter-wording";

/**
 * Report Warnings, as /api/warnings gives them, held once for the whole app.
 *
 * Shared rather than fetched by each screen because three places read it: the
 * Report Warnings screen, the count beside it in the menu, and the red line
 * across the top of every screen while the report in use needs uploading
 * again. Refreshed when somebody signs in and after every upload, which is the
 * only thing that changes it.
 */

export interface WarningLine {
  row: number;
  customerCode: string;
  companyName: string;
  property: string;
  transactionType: string;
  documentNumber: string;
  description: string;
  amount: number;
  missing: string[];
}

export interface StoredWarning {
  severity: "error" | "warning" | "note";
  title: string;
  detail: string;
  reupload: boolean;
  lines: WarningLine[];
  lineCount: number;
  /** Lines in dormitories this login does not see. */
  hiddenLines: number;
}

export interface UploadWarnings {
  id: string;
  uploadedAt: string;
  fileName: string | null;
  reportDate: string | null;
  verdict: string | null;
  overriddenAt: string | null;
  overrideNote: string | null;
  by: string | null;
  findings: StoredWarning[];
}

export interface ReportWarningsState {
  loading: boolean;
  error: string | null;
  /** Newest first. The first is the report every screen is using. */
  uploads: UploadWarnings[] | null;
}

let state: ReportWarningsState = { loading: false, error: null, uploads: null };
const listeners = new Set<() => void>();

function set(next: Partial<ReportWarningsState>) {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
}

let inFlight: Promise<void> | null = null;

/** Ask the server again. Safe to call often: calls made meanwhile share one request. */
export function refreshReportWarnings(): Promise<void> {
  if (inFlight) return inFlight;
  set({ loading: true });
  inFlight = (async () => {
    try {
      const r = await fetch("/api/warnings", { headers: await authHeader(), cache: "no-store" });
      const body = (await r.json()) as { ok?: boolean; error?: string; uploads?: UploadWarnings[] };
      if (!r.ok || !body.ok) set({ loading: false, error: body.error ?? `The server answered ${r.status}.` });
      else set({ loading: false, error: null, uploads: body.uploads ?? [] });
    } catch (e) {
      set({ loading: false, error: (e as Error).message });
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const getSnapshot = () => state;

export function useReportWarnings(): ReportWarningsState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** The lines the report in use is missing, counted the way the menu shows them. */
export function reuploadCount(upload: UploadWarnings | null | undefined): number {
  if (!upload) return 0;
  return upload.findings
    .filter((f) => f.reupload)
    .reduce((n, f) => n + Math.max(1, f.lineCount || f.lines.length), 0);
}
