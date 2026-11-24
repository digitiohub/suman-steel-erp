// CI audit step: "Known weaknesses in third-party libraries" (.github/workflows/ci.yml).
//
// Runs `npm audit` and fails on every advisory of severity high or critical, exactly as `npm audit
// --audit-level=high` did, EXCEPT an advisory listed in AUDIT_EXCEPTIONS below, and only while:
//   1. today (UTC) is on or before its expiry date (after that the step fails again, so it cannot be forgotten);
//   2. the vulnerable package is reached only through the development / build tools named in `onlyVia`, never
//      through a production dependency (the running server, or React shipped to the browser), and package-lock.json
//      marks every copy of it as development-only ("dev": true).
// Moderate and low advisories are listed but do not fail the step (unchanged from before).
// An exception whose advisory no longer appears gives a warning: remove it.
// See docs/ops/dependency_updates.md. Usage: npx tsx tools/audit/auditGate.ts

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

export interface AuditException {
  ref: string;
  ghsa: string;
  pkg: string;
  reason: string;
  added: string; // YYYY-MM-DD
  expires: string; // YYYY-MM-DD, last day the exception holds
  onlyVia: readonly string[]; // the only direct (development) dependencies allowed to bring the package in
}

export const AUDIT_EXCEPTIONS: readonly AuditException[] = [
  {
    ref: 'EXCEPTION D-PICOMATCH',
    ghsa: 'GHSA-fc5q-39xc-vjpf',
    pkg: 'picomatch',
    reason:
      'picomatch ReDoS (a crafted file-name pattern can make it slow). No patched picomatch exists yet (4.0.7 is the ' +
      'newest and is affected). picomatch is used only by development tools to find files while building, testing ' +
      'and linting (Vite, Vitest, and the linter typescript-eslint through tinyglobby); the running server never ' +
      'loads it. Owner decision, option 2 (18 Nov 2026). Remove when Dependabot brings a patched picomatch to main.',
    added: '2026-11-18',
    expires: '2026-12-18',
    onlyVia: ['vite', 'vitest', '@vitejs/plugin-react', 'typescript-eslint'],
  },
];

const FAILING = new Set(['high', 'critical']);

interface Advisory {
  ghsa: string;
  pkg: string;
  severity: string;
  title: string;
  url: string;
}

interface LockPackage {
  dev?: boolean;
  link?: boolean;
  resolved?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}
export interface Lockfile {
  packages: Record<string, LockPackage>;
}

export interface Verdict {
  ok: boolean;
  failures: string[];
  allowed: string[];
  warnings: string[];
  notes: string[];
}

/** Every advisory in an `npm audit --json` report (the objects in `via`; the strings only point at other packages). */
export function advisoriesOf(report: unknown): Advisory[] {
  const r = report as { error?: unknown; vulnerabilities?: Record<string, { via?: unknown[] }> };
  if (r.error || !r.vulnerabilities) throw new Error(`npm audit did not give a report: ${JSON.stringify(r.error ?? r)}`);
  const seen = new Map<string, Advisory>();
  for (const v of Object.values(r.vulnerabilities)) {
    for (const via of v.via ?? []) {
      if (typeof via !== 'object' || via === null) continue;
      const a = via as { name?: string; severity?: string; title?: string; url?: string; source?: number };
      const url = a.url ?? '';
      const ghsa = /GHSA-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}/i.exec(url)?.[0] ?? `npm-${a.source ?? '?'}`;
      const key = `${ghsa} ${a.name}`;
      if (!seen.has(key)) {
        seen.set(key, { ghsa, pkg: a.name ?? '?', severity: a.severity ?? 'unknown', title: a.title ?? '', url });
      }
    }
  }
  return [...seen.values()];
}

/** Where Node would find `dep` when required from the package installed at `from` (nested node_modules, then upwards). */
function resolve(lock: Lockfile, from: string, dep: string): string | undefined {
  let dir = from;
  for (;;) {
    const key = dir ? `${dir}/node_modules/${dep}` : `node_modules/${dep}`;
    const hit = lock.packages[key];
    if (hit) return hit.link && hit.resolved !== undefined ? hit.resolved : key;
    if (!dir) return undefined;
    const i = dir.lastIndexOf('/node_modules/');
    dir = i >= 0 ? dir.slice(0, i) : '';
  }
}

function isPkg(key: string, pkg: string): boolean {
  return key === `node_modules/${pkg}` || key.endsWith(`/node_modules/${pkg}`);
}

/**
 * Which direct dependencies (of the root or a workspace) bring `pkg` in, split into production and development.
 * Follows dependencies, optional and peer dependencies (npm installs peers too), so nothing is missed.
 */
export function reachersOf(lock: Lockfile, pkg: string): { production: string[]; development: string[] } {
  const workspaces = Object.keys(lock.packages).filter((k) => !k.includes('node_modules'));
  const production = new Set<string>();
  const development = new Set<string>();
  for (const ws of workspaces) {
    const w = lock.packages[ws] ?? {};
    const direct: [string, boolean][] = [
      ...Object.keys(w.dependencies ?? {}).map((d): [string, boolean] => [d, true]),
      ...Object.keys(w.optionalDependencies ?? {}).map((d): [string, boolean] => [d, true]),
      ...Object.keys(w.peerDependencies ?? {}).map((d): [string, boolean] => [d, true]),
      ...Object.keys(w.devDependencies ?? {}).map((d): [string, boolean] => [d, false]),
    ];
    for (const [d, prod] of direct) {
      const start = resolve(lock, ws, d);
      if (!start) continue;
      const seen = new Set<string>();
      const queue = [start];
      let reaches = false;
      while (queue.length > 0) {
        const at = queue.pop() as string;
        if (seen.has(at)) continue;
        seen.add(at);
        if (isPkg(at, pkg)) {
          reaches = true;
          break;
        }
        const p = lock.packages[at] ?? {};
        for (const next of [
          ...Object.keys(p.dependencies ?? {}),
          ...Object.keys(p.optionalDependencies ?? {}),
          ...Object.keys(p.peerDependencies ?? {}),
        ]) {
          const r = resolve(lock, at, next);
          if (r && !seen.has(r)) queue.push(r);
        }
      }
      if (reaches) (prod ? production : development).add(`${d} (${ws || 'root'})`);
    }
  }
  return { production: [...production].sort(), development: [...development].sort() };
}

export function judge(report: unknown, lock: Lockfile, today: string, exceptions = AUDIT_EXCEPTIONS): Verdict {
  const v: Verdict = { ok: true, failures: [], allowed: [], warnings: [], notes: [] };
  const advisories = advisoriesOf(report);
  for (const a of advisories) {
    const label = `${a.ghsa} (${a.pkg}, ${a.severity}): ${a.title} ${a.url}`.trim();
    if (!FAILING.has(a.severity)) {
      v.notes.push(`Below the line (${a.severity}, does not fail the step): ${label}`);
      continue;
    }
    const ex = exceptions.find((e) => e.ghsa.toLowerCase() === a.ghsa.toLowerCase() && e.pkg === a.pkg);
    if (!ex) {
      v.failures.push(`Not allowed: ${label}`);
      continue;
    }
    const why = exceptionProblems(ex, lock, today);
    if (why.length > 0) v.failures.push(`[${ex.ref}] no longer covers ${label}: ${why.join('; ')}`);
    else v.allowed.push(`[${ex.ref}] allowed until ${ex.expires} (added ${ex.added}): ${label}. ${ex.reason}`);
  }
  for (const ex of exceptions) {
    if (!advisories.some((a) => a.ghsa.toLowerCase() === ex.ghsa.toLowerCase() && a.pkg === ex.pkg)) {
      v.warnings.push(
        `[${ex.ref}] ${ex.ghsa} (${ex.pkg}) is no longer reported: remove the exception from tools/audit/auditGate.ts ` +
          'and docs/ops/dependency_updates.md.',
      );
    }
  }
  v.ok = v.failures.length === 0;
  return v;
}

function exceptionProblems(ex: AuditException, lock: Lockfile, today: string): string[] {
  const why: string[] = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) why.push(`today's date is unreadable (${today})`);
  if (today > ex.expires) why.push(`it expired on ${ex.expires}; fix the library or the owner decides again`);
  if (today < ex.added) why.push(`it starts only on ${ex.added}`);
  const copies = Object.entries(lock.packages).filter(([k]) => isPkg(k, ex.pkg));
  if (copies.length === 0) why.push(`${ex.pkg} is not in package-lock.json`);
  for (const [k, p] of copies) if (p.dev !== true) why.push(`${k} is not marked development-only in package-lock.json`);
  const { production, development } = reachersOf(lock, ex.pkg);
  if (production.length > 0) why.push(`${ex.pkg} is reached by a production dependency: ${production.join(', ')}`);
  const other = development.filter((d) => !ex.onlyVia.includes(d.replace(/ \(.*\)$/, '')));
  if (other.length > 0) why.push(`${ex.pkg} is also reached through ${other.join(', ')} (allowed: ${ex.onlyVia.join(', ')})`);
  return why;
}

function main(): void {
  const root = path.resolve(import.meta.dirname, '../..');
  let out: string;
  try {
    out = execFileSync('npm', ['audit', '--json'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    // npm audit exits with 1 whenever it finds anything; the report is still on stdout.
    out = String((e as { stdout?: string }).stdout ?? '');
    if (!out) throw e;
  }
  const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8')) as Lockfile;
  const today = new Date().toISOString().slice(0, 10);
  const v = judge(JSON.parse(out), lock, today);
  for (const n of v.notes) console.log(n);
  for (const a of v.allowed) console.log(`Allowed by a dated exception: ${a}`);
  for (const w of v.warnings) console.log(`::warning::${w}`);
  for (const f of v.failures) console.log(`::error::${f}`);
  console.log(
    v.ok
      ? `Audit passed on ${today}: no high or critical advisory outside the dated exceptions.`
      : `Audit failed on ${today}: ${v.failures.length} advisory(ies) not allowed.`,
  );
  process.exitCode = v.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) main();
