export interface Health {
  status: string;
  database: string;
  /** True only on a demo server (ERP_ENV=demo). */
  demo?: boolean;
}

export type HealthResult =
  | { kind: 'answered'; health: Health }
  | { kind: 'no-answer'; reason: string };

/** Asks the server's /health endpoint. Never throws: a server that is down is a result, not a crash. */
export async function fetchHealth(): Promise<HealthResult> {
  try {
    const res = await fetch('/health');
    const health = (await res.json()) as Health;
    return { kind: 'answered', health };
  } catch (err) {
    return { kind: 'no-answer', reason: err instanceof Error ? err.message : String(err) };
  }
}
