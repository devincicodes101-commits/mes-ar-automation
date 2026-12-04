import { NextResponse } from "next/server";

import { identify } from "@/lib/api-auth";
import { can } from "@/lib/auth";
import { serverSupabase } from "@/lib/supabase-server";
import { readLetterWording, writeLetterWording } from "@/lib/letter-wording-server";
import { LETTER_STAGES, checkWording } from "@/lib/letter-wording";
import type { LetterId } from "@/lib/letters";

/**
 * The wording of the first reminder and the final notice.
 *
 * GET for anyone signed in, because Reminder Emails sends letters in this
 * wording. PUT only for the roles that may edit the email wording: it changes
 * what every tenant is told, by the 12pm run as well as by hand.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const who = await identify(request);
  if (!who.ok) {
    return NextResponse.json({ ok: false, error: who.error }, { status: who.status });
  }

  let db;
  try {
    db = serverSupabase();
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }

  const stored = await readLetterWording(db);
  return NextResponse.json({ ok: true, ...stored });
}

export async function PUT(request: Request) {
  const who = await identify(request);
  if (!who.ok) {
    return NextResponse.json({ ok: false, error: who.error }, { status: who.status });
  }
  if (!can(who.caller.role, "edit-templates")) {
    return NextResponse.json(
      { ok: false, error: "Only an admin can change what the letters say." },
      { status: 403 },
    );
  }

  let body: { stage?: unknown; subject?: unknown; body?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "The request was not JSON." }, { status: 400 });
  }

  const stage = body.stage as LetterId;
  if (!LETTER_STAGES.includes(stage)) {
    return NextResponse.json(
      { ok: false, error: "Say which letter: first-reminder or final-notice." },
      { status: 400 },
    );
  }
  const subject = typeof body.subject === "string" ? body.subject : "";
  const text = typeof body.body === "string" ? body.body : "";
  const refused = checkWording(subject, text);
  if (refused) return NextResponse.json({ ok: false, error: refused }, { status: 400 });

  let db;
  try {
    db = serverSupabase();
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status: 500 });
  }

  const saved = await writeLetterWording(db, stage, { subject, body: text }, {
    userId: who.caller.userId,
    name: who.caller.email ?? who.caller.role,
  });
  if (!saved.ok) return NextResponse.json({ ok: false, error: saved.error }, { status: 502 });
  return NextResponse.json({ ok: true, wording: saved.wording });
}
