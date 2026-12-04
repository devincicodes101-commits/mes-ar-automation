import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { siteAddress } from "../site-address.ts";

/**
 * Connecting a Google account, so letters can be sent as the person who
 * connected it.
 *
 * Three things happen here and nowhere else: building the URL that sends
 * somebody to Google, swapping the code Google hands back for a refresh token,
 * and reading which address actually authorised.
 *
 * ---------------------------------------------------------------------------
 * Why the refresh token is kept rather than the session
 *
 * The obvious design is to send as whoever is signed in. It does not work
 * here, and the reason is the whole point of the schedule: on the 7th at 12pm
 * nobody is signed in. A send that depends on a live session cannot happen on
 * a timer, which would leave the two days that send the most letters unable to
 * send any.
 *
 * So the token is stored, exactly one connected account is nominated as the
 * one the schedule uses, and the cron sends as that person whether or not they
 * are at their desk. Everything else about per-user sending still holds: each
 * officer connects their own account, replies come back to them, and revoking
 * is one click in their Google settings.
 *
 * ---------------------------------------------------------------------------
 * Scope
 *
 * https://mail.google.com/ is asked for because SMTP with XOAUTH2 requires it.
 * The narrower gmail.send scope works with the Gmail REST API but not with
 * SMTP, and SMTP is what the existing connector already speaks. Worth knowing
 * when the consent screen asks somebody to approve something broad sounding.
 */

/** SMTP with XOAUTH2 will not accept anything narrower. */
export const SCOPES = [
  "https://mail.google.com/",
  "openid",
  "email",
  "profile",
].join(" ");

const AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN = "https://oauth2.googleapis.com/token";
const USERINFO = "https://openidconnect.googleapis.com/v1/userinfo";

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  /** Must match one of the redirect URIs on the Google Cloud credential. */
  redirectUri: string;
}

/**
 * The client stored in the database, or nothing.
 *
 * Preferred over the environment, so MES can paste in their own client and
 * rotate the secret without a deploy and without anybody from DeVinci being
 * available. The environment stays as a fallback: it is what got this working
 * in the first place, and removing it would mean a half finished settings form
 * could leave the system unable to sign anybody in.
 *
 * Read with the service role. The table has row level security on and no
 * policy, so nothing else can reach it.
 */
export async function storedClient(
  db: SupabaseClient,
  env: NodeJS.ProcessEnv = process.env,
  request?: Request | null,
): Promise<GoogleConfig | null> {
  const { data, error } = await db
    .from("oauth_client")
    .select("client_id,client_secret,redirect_uri")
    .maybeSingle();

  // A missing table means 0016 has not been applied, which is not a fault in
  // itself: the environment may still be configured.
  if (error || !data) return null;

  const clientId = String(data.client_id ?? "").trim();
  const clientSecret = String(data.client_secret ?? "").trim();
  if (!clientId || !clientSecret) return null;

  const base = siteAddress(env, request);
  const stored = String(data.redirect_uri ?? "").trim();

  return {
    clientId,
    clientSecret,
    /*
     * The stored address wins. It is the one somebody pasted into Google, and
     * if it disagrees with APP_URL then APP_URL is the thing that is wrong:
     * Google will refuse anything that does not match its own list exactly.
     */
    redirectUri: stored || `${base}/api/mail/callback`,
  };
}

/** The client from the environment, which is the fallback. */
export function googleConfig(
  env: NodeJS.ProcessEnv = process.env,
  request?: Request | null,
): GoogleConfig | { error: string } {
  const base = siteAddress(env, request);
  const clientId = (env.GOOGLE_CLIENT_ID ?? "").trim();
  const clientSecret = (env.GOOGLE_CLIENT_SECRET ?? "").trim();

  if (!clientId || !clientSecret) {
    /*
     * Written for the person pressing the button, not for whoever wrote the
     * code. They are almost never the same person, and "not configured" sends
     * somebody looking in the app for a setting that does not live there.
     */
    return {
      error:
        "Google sign in has not been set up for this system yet, so there is " +
        "nothing to sign in to. Somebody has to create an OAuth client at " +
        "console.cloud.google.com, add " +
        `${base || "<the site address>"}/api/mail/callback as an authorised ` +
        "redirect address, and put the client id and secret into the " +
        "environment as GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.",
    };
  }
  if (!base) {
    return {
      error:
        "APP_URL is not set, so there is no address for Google to send people " +
        "back to. It must match the redirect URI on the Google credential exactly.",
    };
  }

  return { clientId, clientSecret, redirectUri: `${base}/api/mail/callback` };
}

/**
 * Where to send somebody to approve the connection.
 *
 * access_type=offline and prompt=consent together are what produce a refresh
 * token. Without them Google returns only a short lived access token on a
 * second connection, the stored row ends up with nothing durable in it, and
 * the failure appears weeks later as a scheduled send that stopped working.
 */
export function consentUrl(config: GoogleConfig, state: string): string {
  const q = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: SCOPES,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });
  return `${AUTH}?${q.toString()}`;
}

export interface Connected {
  email: string;
  displayName: string | null;
  refreshToken: string;
  scope: string | null;
}

/** Swaps the code Google redirected back with for a lasting connection. */
export async function exchange(
  config: GoogleConfig,
  code: string,
): Promise<Connected | { error: string }> {
  const res = await fetch(TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: config.redirectUri,
      grant_type: "authorization_code",
    }),
  });

  const body = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    scope?: string;
    error?: string;
    error_description?: string;
  };

  if (!res.ok) {
    /*
     * redirect_uri_mismatch is by far the most common one and its own message
     * does not say what to compare against, so it is answered directly.
     */
    if (body.error === "redirect_uri_mismatch") {
      return {
        error:
          `Google refused because the redirect address does not match. This app ` +
          `sent "${config.redirectUri}". Add exactly that, character for ` +
          "character, to the Authorised redirect URIs on the OAuth client.",
      };
    }
    return { error: body.error_description ?? body.error ?? `Google returned ${res.status}.` };
  }

  if (!body.refresh_token) {
    /*
     * Google issues a refresh token on the first consent and then stops, unless
     * asked again with prompt=consent. If this is ever reached it means an
     * account that was connected before is reconnecting without being asked to
     * approve again, and storing the row without a token would produce a
     * connection that looks fine and cannot send.
     */
    return {
      error:
        "Google did not return a lasting token, which usually means this " +
        "account was connected before. Remove this app at " +
        "myaccount.google.com/permissions and connect again.",
    };
  }

  const who = await fetch(USERINFO, {
    headers: { Authorization: `Bearer ${body.access_token}` },
  });
  if (!who.ok) {
    return { error: "Connected, but Google would not say which account it was." };
  }
  const profile = (await who.json()) as { email?: string; name?: string };
  if (!profile.email) {
    return { error: "Connected, but the account has no email address on it." };
  }

  return {
    email: profile.email,
    displayName: profile.name ?? null,
    refreshToken: body.refresh_token,
    scope: body.scope ?? null,
  };
}

/**
 * Tells Google to forget the connection.
 *
 * Deleting our row alone would leave the app still listed in the person's
 * Google account, which reads as though it can still send. Best effort: a
 * failure here must not stop the row being removed, because the row is the
 * thing this system acts on.
 */
export async function revoke(refreshToken: string): Promise<void> {
  try {
    await fetch("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: refreshToken }),
    });
  } catch {
    /* Revoking is a courtesy to the person; removing our row is the guarantee. */
  }
}

/**
 * The client this installation should use: the stored one, or the environment.
 *
 * Every caller goes through here rather than choosing for itself, so there is
 * one answer to "which Google project are we signing people in to" and it
 * cannot differ between the button and the callback. Those disagreeing would
 * produce a sign in that starts and cannot finish.
 */
export async function clientFor(
  db: SupabaseClient | null,
  env: NodeJS.ProcessEnv = process.env,
  request?: Request | null,
): Promise<GoogleConfig | { error: string }> {
  if (db) {
    const stored = await storedClient(db, env, request);
    if (stored) return stored;
  }
  return googleConfig(env, request);
}
