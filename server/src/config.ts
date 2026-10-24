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

  const appUrl = (env.APP_URL ?? DEFAULT_APP_URL).replace(/\/$/, '');
  const origins = (env.APP_ORIGINS ?? appUrl).split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean);

  const erpEnv = (env.ERP_ENV ?? 'dev') as ErpEnv;
  if (!ERP_ENVS.includes(erpEnv)) {
    throw new Error(`ERP_ENV must be dev, demo, test or live, not "${env.ERP_ENV}".`);
  }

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
    },
  };
}
