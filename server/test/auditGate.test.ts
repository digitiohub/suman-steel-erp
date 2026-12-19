// [EXCEPTION D-PICOMATCH] — the CI audit step (tools/audit/auditGate.ts, docs/ops/dependency_updates.md).
// Owner decision, option 2 (18 Nov 2026): one dated exception for GHSA-fc5q-39xc-vjpf (picomatch), valid until
// 18 Dec 2026 and only while picomatch is reached through development tools; every other high or critical
// advisory still fails the step. Removed on 19 Dec 2026: the advisory is no longer reported (the list is empty).

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AUDIT_EXCEPTIONS, judge as judgeWith, reachersOf, type AuditException, type Lockfile } from '../../tools/audit/auditGate.js';

const PICO = 'GHSA-fc5q-39xc-vjpf';
// The exception as it was, kept here to show how a dated exception works. It is no longer in the list.
const PAST: readonly AuditException[] = [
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
const judge = (report: unknown, lock: Lockfile, today: string) => judgeWith(report, lock, today, PAST);

function advisory(name: string, ghsa: string, severity: string) {
  return { source: 1, name, dependency: name, title: `${name} problem`, url: `https://github.com/advisories/${ghsa}`, severity, range: '*' };
}

/** An npm audit --json report: the advisory on its own package, and the packages that only point at it. */
function report(...advisories: ReturnType<typeof advisory>[]) {
  const vulnerabilities: Record<string, { via: unknown[] }> = {};
  for (const a of advisories) {
    vulnerabilities[a.name] = { via: [a] };
    vulnerabilities[`${a.name}-user`] = { via: [a.name] };
  }
  return { auditReportVersion: 2, vulnerabilities };
}

/** Demo workspace layout like ours: root (dev tools), web (React; Vite to build), server (production libraries). */
function lock(extra: Partial<Record<string, object>> = {}): Lockfile {
  return {
    packages: {
      '': { devDependencies: { vitest: '^5', 'typescript-eslint': '^8' } },
      web: { dependencies: { react: '^19' }, devDependencies: { vite: '^8' } },
      server: { dependencies: { fastify: '^5' } },
      'node_modules/vitest': { dev: true, dependencies: { picomatch: '^4', tinyglobby: '^0.2' } },
      'node_modules/vite': { dev: true, dependencies: { picomatch: '^4' } },
      'node_modules/typescript-eslint': { dev: true, dependencies: { tinyglobby: '^0.2' } },
      'node_modules/tinyglobby': { dev: true, dependencies: { picomatch: '^4' } },
      'node_modules/picomatch': { dev: true },
      'node_modules/react': {},
      'node_modules/fastify': {},
      ...extra,
    } as Lockfile['packages'],
  };
}

describe('EXCEPTION D-PICOMATCH — CI audit step', () => {
  it('D-PICOMATCH — The picomatch advisory is allowed until 18 Dec 2026 while only development tools bring picomatch in', () => {
    for (const day of ['2026-11-18', '2026-12-01', '2026-12-18']) {
      const v = judge(report(advisory('picomatch', PICO, 'high')), lock(), day);
      expect(v.ok, day).toBe(true);
      expect(v.allowed[0]).toContain('[EXCEPTION D-PICOMATCH] allowed until 2026-12-18');
    }
  });

  it('D-PICOMATCH — From 19 Dec 2026 the exception no longer holds and the step fails again', () => {
    const v = judge(report(advisory('picomatch', PICO, 'high')), lock(), '2026-12-19');
    expect(v.ok).toBe(false);
    expect(v.failures[0]).toContain('it expired on 2026-12-18');
  });

  it('D-PICOMATCH — Every other high or critical advisory still fails the step, even next to the excepted one', () => {
    const v = judge(
      report(advisory('picomatch', PICO, 'high'), advisory('fastify', 'GHSA-aaaa-bbbb-cccc', 'critical'), advisory('vite', 'GHSA-dddd-eeee-ffff', 'high')),
      lock(),
      '2026-11-18',
    );
    expect(v.ok).toBe(false);
    expect(v.failures).toHaveLength(2);
    expect(v.failures.join('\n')).toContain('Not allowed: GHSA-aaaa-bbbb-cccc (fastify, critical)');
    expect(v.failures.join('\n')).toContain('Not allowed: GHSA-dddd-eeee-ffff (vite, high)');
  });

  it('D-PICOMATCH — The exception covers only its own advisory: another advisory on picomatch still fails', () => {
    const v = judge(report(advisory('picomatch', 'GHSA-1111-2222-3333', 'high')), lock(), '2026-11-18');
    expect(v.ok).toBe(false);
    expect(v.failures[0]).toContain('Not allowed: GHSA-1111-2222-3333 (picomatch, high)');
  });

  it('D-PICOMATCH — If the running server (a production dependency) reaches picomatch, the step fails', () => {
    const l = lock({
      'node_modules/fastify': { dependencies: { picomatch: '^4' } },
      'node_modules/picomatch': {}, // npm no longer marks it development-only
    });
    expect(reachersOf(l, 'picomatch').production).toEqual(['fastify (server)']);
    const v = judge(report(advisory('picomatch', PICO, 'high')), l, '2026-11-18');
    expect(v.ok).toBe(false);
    expect(v.failures[0]).toContain('picomatch is reached by a production dependency: fastify (server)');
    expect(v.failures[0]).toContain('node_modules/picomatch is not marked development-only');
  });

  it('D-PICOMATCH — A nested copy of picomatch under a production library is found too', () => {
    const l = lock({
      'node_modules/react': { dependencies: { picomatch: '^2' } },
      'node_modules/react/node_modules/picomatch': {},
    });
    const v = judge(report(advisory('picomatch', PICO, 'high')), l, '2026-11-18');
    expect(v.ok).toBe(false);
    expect(v.failures[0]).toContain('reached by a production dependency: react (web)');
  });

  it('D-PICOMATCH — A development tool not on the list that starts to bring picomatch in fails the step until it is reviewed', () => {
    const l = lock({
      '': { devDependencies: { vitest: '^5', 'typescript-eslint': '^8', 'some-new-tool': '^1' } },
      'node_modules/some-new-tool': { dev: true, dependencies: { picomatch: '^4' } },
    });
    const v = judge(report(advisory('picomatch', PICO, 'high')), l, '2026-11-18');
    expect(v.ok).toBe(false);
    expect(v.failures[0]).toContain('also reached through some-new-tool (root)');
  });

  it('D-PICOMATCH — Moderate and low advisories are listed but do not fail the step (as before)', () => {
    const v = judge(report(advisory('minimatch', 'GHSA-g3hv-75wg-m249', 'moderate'), advisory('x', 'GHSA-4444-5555-6666', 'low')), lock(), '2026-11-18');
    expect(v.ok).toBe(true);
    expect(v.notes).toHaveLength(2);
  });

  it('D-PICOMATCH — Once a patched picomatch reaches main, a warning says to remove the exception', () => {
    const v = judge(report(), lock(), '2026-11-18');
    expect(v.ok).toBe(true);
    expect(v.warnings[0]).toContain('[EXCEPTION D-PICOMATCH] GHSA-fc5q-39xc-vjpf (picomatch) is no longer reported: remove the exception');
  });

  it('D-PICOMATCH — An audit that could not run (no report) fails, never passes silently', () => {
    expect(() => judge({ error: { code: 'ENOTFOUND' } }, lock(), '2026-11-18')).toThrow(/did not give a report/);
  });

  it('D-PICOMATCH — Today no weakness is allowed: the list of exceptions is empty', () => {
    expect(AUDIT_EXCEPTIONS).toEqual([]);
    expect(judgeWith(report(advisory('picomatch', PICO, 'high')), lock(), '2026-12-19').ok).toBe(false);
  });

  it('D-UNZIP — The Excel library uses the unzip library with the fix (GHSA-2756-j7rr-9464)', () => {
    const real = JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../../package-lock.json'), 'utf8')) as { packages: Record<string, { version?: string }> };
    const copies = Object.entries(real.packages).filter(([k]) => k.endsWith('node_modules/unzipper'));
    expect(copies.length).toBeGreaterThan(0);
    for (const [k, p] of copies) expect(p.version, k).toMatch(/^0\.(12\.([5-9]|\d\d)|1[3-9]|[2-9]\d)/);
  });

  it('D-PICOMATCH — In our real package-lock.json, picomatch is development-only; the running server never brings it in', () => {
    const real = JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../../package-lock.json'), 'utf8')) as Lockfile;
    expect(reachersOf(real, 'picomatch').production).toEqual([]);
    for (const [k, p] of Object.entries(real.packages)) {
      if (k.endsWith('node_modules/picomatch')) expect(p.dev, k).toBe(true);
    }
  });
});
