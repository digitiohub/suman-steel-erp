// Does a state-changing request (POST, PUT, PATCH, DELETE) come from the ERP's own web app?
//
// Everywhere: the browser's Origin header (or, without one, the Referer's origin) must be one of the
// configured origins (APP_URL / APP_ORIGINS). The session cookie is SameSite=Strict as well.
//
// The DEMO preview in GitHub Codespaces adds a second, equally strict test, because the Codespaces
// port-forwarding service is reported to rewrite the browser's Origin header to
// https://localhost:<port>, so the codespace's own address never arrives in it. On a demo server only:
//   - Sec-Fetch-Site: same-origin is accepted. The browser itself sets it (a page cannot), and it says
//     the request comes from a page with the very same address it is sent to;
//   - a Referer whose origin is an allowed origin is accepted even when Origin was rewritten;
//   - Sec-Fetch-Site: cross-site or same-site is always refused, whatever Origin says.
// Dev, test and live keep the Origin rule alone.

export const REFUSED = 'This request did not come from the ERP itself and was refused.';

export interface OriginHeaders {
  origin?: string;
  referer?: string;
  host?: string;
  'x-forwarded-host'?: string | string[];
  'x-forwarded-proto'?: string | string[];
  'sec-fetch-site'?: string;
}

export interface OriginVerdict {
  ok: boolean;
  /** Which rule decided, in words, for the demo log and the diagnostics page. */
  reason: string;
  /** What the request said about where it came from. */
  seen: { origin: string | null; refererOrigin: string | null; secFetchSite: string | null; host: string | null; forwardedHost: string | null; forwardedProto: string | null };
}

export function originVerdict(headers: OriginHeaders, allowed: string[], demo: boolean): OriginVerdict {
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.split(',')[0]?.trim() || null;
  const seen = {
    origin: headers.origin ?? null,
    refererOrigin: originOf(headers.referer),
    secFetchSite: headers['sec-fetch-site'] ?? null,
    host: headers.host ?? null,
    forwardedHost: first(headers['x-forwarded-host']),
    forwardedProto: first(headers['x-forwarded-proto']),
  };
  const claimed = seen.origin ?? seen.refererOrigin;

  if (!demo) {
    return claimed && allowed.includes(claimed)
      ? { ok: true, reason: 'Origin is an allowed origin', seen }
      : { ok: false, reason: claimed ? 'Origin is not an allowed origin' : 'no Origin or Referer', seen };
  }
  if (seen.secFetchSite === 'cross-site' || seen.secFetchSite === 'same-site') {
    return { ok: false, reason: `the browser says the request comes from another site (Sec-Fetch-Site: ${seen.secFetchSite})`, seen };
  }
  if (seen.origin && allowed.includes(seen.origin)) return { ok: true, reason: 'Origin is an allowed origin', seen };
  if (seen.secFetchSite === 'same-origin') return { ok: true, reason: 'the browser says the request comes from this same address (Sec-Fetch-Site: same-origin)', seen };
  if (seen.refererOrigin && allowed.includes(seen.refererOrigin)) return { ok: true, reason: 'Referer is an allowed origin', seen };
  return { ok: false, reason: claimed ? 'neither Origin, Referer nor Sec-Fetch-Site shows the ERP itself' : 'no Origin, Referer or Sec-Fetch-Site', seen };
}

export function originOf(referer: string | undefined): string | null {
  if (!referer) return null;
  const url = URL.parse(referer);
  return url ? url.origin : null;
}
