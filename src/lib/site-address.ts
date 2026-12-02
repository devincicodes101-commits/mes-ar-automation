/**
 * The address people reach this system at, for anything that has to bring
 * them back to it: the Microsoft and Google sign-in redirect, and the return
 * to Settings afterwards.
 *
 * APP_URL wins, except when it names this machine (localhost) and the request
 * plainly came from somewhere else. That was 3 December: the live site carried
 * the development address in APP_URL, so Microsoft sent everybody who pressed
 * Connect Outlook to http://localhost:3000 and the connection failed. A
 * development address can only ever be right for a request that came from the
 * development machine, so on the live site the address the person is actually
 * on is used instead, and failing that Vercel's own production address.
 */

const LOCAL = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])$|\.localhost$/i;

const trimmed = (s: string | undefined | null) => (s ?? "").trim().replace(/\/+$/, "");

/** True for http://localhost:3000 and the like; false for anything unreadable. */
export function isLocalAddress(address: string): boolean {
  try {
    return LOCAL.test(new URL(address).hostname);
  } catch {
    return false;
  }
}

/**
 * The origin a request arrived at. Behind Vercel the forwarded headers carry
 * the address the browser used; request.url is the fallback.
 */
export function requestOrigin(request: Request | null | undefined): string {
  if (!request) return "";
  const host = (request.headers.get("x-forwarded-host") ?? "").split(",")[0].trim();
  if (host) {
    const proto = (request.headers.get("x-forwarded-proto") ?? "https").split(",")[0].trim();
    return trimmed(`${proto || "https"}://${host}`);
  }
  try {
    return trimmed(new URL(request.url).origin);
  } catch {
    return "";
  }
}

export function siteAddress(
  env: NodeJS.ProcessEnv = process.env,
  request?: Request | null,
): string {
  const configured = trimmed(env.APP_URL ?? env.NEXT_PUBLIC_APP_URL);
  if (configured && !isLocalAddress(configured)) return configured;

  // The live site on Vercel: its own production address, which is the one
  // registered with Microsoft, even if somebody opened a one-off deployment
  // address whose redirect Microsoft would refuse.
  const vercel = trimmed(env.VERCEL_PROJECT_PRODUCTION_URL);
  if (vercel && env.VERCEL_ENV === "production") {
    return /^https?:\/\//i.test(vercel) ? vercel : `https://${vercel}`;
  }

  const from = requestOrigin(request);
  if (from && !isLocalAddress(from)) return from;

  return configured || from;
}
