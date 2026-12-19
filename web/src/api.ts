// Talks to the server. The session cookie travels automatically; the server
// decides what the logged-in person may do.

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
    /** One plain message per form field, when the server refused a form. */
    readonly fields: Record<string, string> = {},
  ) {
    super(message);
  }
}

/**
 * Plain business words on screen (owner's rule SC04). The server and the database name the rule behind a refusal, like
 * "(O14)", for the tests and the log; the person reading it does not need the code.
 */
const RULE = '(?:Q-\\w+-\\d+|(?:TL|RP|RM|CT|JW|SK|BT|MC)\\d\\d|[CVTPGRONQBFADLXESKMIWU][01]\\d)';
const RULES = new RegExp(`\\s?\\(${RULE}(?:(?:, | and |–)${RULE})*\\)`, 'g');
export const plain = (text: string) => text.replace(RULES, '');

export async function api<T = unknown>(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError(0, 'The server is not answering. Check the connection and try again.');
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string; fields?: Record<string, string> };
  if (!res.ok) throw new ApiError(res.status, plain(data.error ?? 'Something went wrong.'), data.code, Object.fromEntries(Object.entries(data.fields ?? {}).map(([k, v]) => [k, plain(v)])));
  return data as T;
}

/** POSTs and saves the reply as a file (for Excel downloads made from an upload). */
export async function downloadPost(path: string, body: unknown, fallbackName: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'The server is not answering. Check the connection and try again.');
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(res.status, plain(data.error ?? 'Something went wrong.'));
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function message(err: unknown): string {
  return err instanceof ApiError ? err.message : 'Something went wrong.';
}

export interface Me {
  user: { id: number; fullName: string; email: string | null; username: string | null; roles: string[]; isOwner: boolean; permissions: string[] };
  totpSetUp: boolean;
  totpVerified: boolean;
  /** False while the server runs with TWO_STEP_LOGIN=off: password alone logs in. */
  twoStepLogin: boolean;
}

/** Null when nobody is logged in. */
export async function whoAmI(): Promise<Me | null> {
  try {
    return await api<Me>('GET', '/auth/me');
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return null;
    throw err;
  }
}
