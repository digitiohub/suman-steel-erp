// Settings come only from environment variables (see .env.example).

import { parseEncryptionKey } from './auth/crypto.js';

/** Which kind of server this is: dev (a developer's computer), demo (demo data only), test (the office test server), live. */
export type ErpEnv = 'dev' | 'demo' | 'test' | 'live';
export const ERP_ENVS: ErpEnv[] = ['dev', 'demo', 'test', 'live'];

export interface Config {
  databaseUrl: string;
  erpEnv: ErpEnv;
  host: string;
  port: number;
  auth: AuthConfig;
}

export interface AuthConfig {
  /** 32 bytes; encrypts each person's 2-step secret at rest. */
  encryptionKey: Buffer;
  /** Origins allowed to make state-changing requests (the web app's address). */
  origins: string[];
  /** The web app's address, used in set-up links. */
  appUrl: string;
  /** How many proxies sit in front of the server (0 locally; 1 on managed hosting). */
  trustProxy: number;
  /** Shown in the authenticator app. */
  issuer: string;
  /** TWO_STEP_LOGIN=off: password alone logs in (client's request, 17 Dec 2026, until the production build). Absent = 2-step on. */
  twoStepOff?: boolean;
}

const DEFAULT_APP_URL = 'http://localhost:5173';

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is not set. Copy .env.example to .env and fill it in.');
  }

  const port = Number(env.PORT ?? '3000');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT must be a whole number between 1 and 65535, not "${env.PORT}".`);
  }

  const trustProxy = Number(env.TRUST_PROXY ?? '0');
  if (!Number.isInteger(trustProxy) || trustProxy < 0) {
    throw new Error(`TRUST_PROXY must be 0 or the number of proxies in front of the server, not "${env.TRUST_PROXY}".`);
  }

  const erpEnv = (env.ERP_ENV ?? 'dev') as ErpEnv;
  if (!ERP_ENVS.includes(erpEnv)) {
    throw new Error(`ERP_ENV must be dev, demo, test or live, not "${env.ERP_ENV}".`);
  }

  const twoStep = (env.TWO_STEP_LOGIN ?? 'on').trim().toLowerCase();
  if (twoStep !== 'on' && twoStep !== 'off') {
    throw new Error(`TWO_STEP_LOGIN must be on or off, not "${env.TWO_STEP_LOGIN}".`);
  }

  // One list of allowed origins for every state-changing request (login, set-up link, password,
  // 2-step, and every other POST, PUT and DELETE). On the DEMO preview in Codespaces the web app is
  // opened on the codespace's forwarded address: it becomes the web app's address (so the set-up
  // link printed in the terminal has the same origin as the page) and is allowed too. Never on
  // dev, test or live.
  const codespace = codespaceWebOrigin(env, erpEnv);
  const appUrl = codespace ?? (env.APP_URL ?? DEFAULT_APP_URL).replace(/\/$/, '');
  const configured = (env.APP_ORIGINS ?? env.APP_URL ?? appUrl).split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean);
  const origins = [...new Set(codespace ? [...configured, codespace] : configured)];

  return {
    databaseUrl,
    erpEnv,
    host: env.HOST ?? '127.0.0.1',
    port,
    auth: {
      encryptionKey: parseEncryptionKey(env.APP_ENCRYPTION_KEY),
      origins,
      appUrl,
      trustProxy,
      issuer: 'SUMAN STEELS ERP',
      twoStepOff: twoStep === 'off',
    },
  };
}

/** The web port the DEMO preview forwards (ERP_WEB_PORT, 5173 when not given). */
const DEFAULT_WEB_PORT = '5173';

/**
 * The DEMO preview's web address in GitHub Codespaces, https://<codespace>-<port>.<forwarding domain>,
 * from the variables Codespaces sets (CODESPACE_NAME, GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN).
 * Only on a demo server. A name or domain that does not look like one stops the server from starting.
 */
export function codespaceWebOrigin(env: NodeJS.ProcessEnv, erpEnv: ErpEnv): string | undefined {
  if (erpEnv !== 'demo') return undefined;
  const name = env.CODESPACE_NAME?.trim();
  if (!name) return undefined;
  const domain = (env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN?.trim() || 'app.github.dev').toLowerCase();
  const port = env.ERP_WEB_PORT?.trim() || DEFAULT_WEB_PORT;
  if (!/^[a-z0-9][a-z0-9-]{0,99}$/i.test(name)) throw new Error(`CODESPACE_NAME "${name}" is not a codespace name.`);
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) throw new Error(`GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN "${domain}" is not a domain.`);
  if (!/^\d{1,5}$/.test(port)) throw new Error(`ERP_WEB_PORT must be a port number, not "${port}".`);
  return `https://${name.toLowerCase()}-${port}.${domain}`;
}
