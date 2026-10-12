// Talks to the server. The session cookie travels automatically; the server
// decides what the logged-in person may do.

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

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
  const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'Something went wrong.', data.code);
  return data as T;
}

export interface Me {
  user: { id: number; fullName: string; email: string | null; username: string | null; roles: string[]; isOwner: boolean; permissions: string[] };
  totpSetUp: boolean;
  totpVerified: boolean;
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
