// What the hosts share: the Playwright version a run-server must have, connecting to a run-server,
// how a host sees this machine's localhost, and waiting for something to come up.

import { createRequire } from 'node:module';

import type { Browser } from 'playwright';

import type { MatrixBrowser } from '../../config.ts';
import { hasVersion } from '../../shared/narrow.ts';
import { importPlaywright } from '../../shared/playwright.ts';

const LOCALHOST_NAMES = new Set(['localhost', '127.0.0.1', '[::1]', '0.0.0.0']);
export const POLL_MS = 1000;
export const DEFAULT_START_TIMEOUT_MS = 180_000;

/** The Playwright version the run-servers must have: the client and the server must match. */
export function playwrightVersion(): string {
  const packageJson: unknown = createRequire(import.meta.url)('playwright/package.json');

  if (!hasVersion(packageJson)) {
    throw new Error("Playwright's package.json has no version");
  }

  return packageJson.version;
}

export async function connectToServer(endpoint: string, browser: MatrixBrowser): Promise<Browser> {
  const playwright = await importPlaywright();
  // a branded channel reaches the run-server as its launch options
  const headers = browser.channel
    ? { 'x-playwright-launch-options': JSON.stringify({ channel: browser.channel }) }
    : undefined;

  return playwright[browser.type].connect(endpoint, headers ? { headers } : {});
}

/** A URL as a host sees it: this machine's localhost under the address it has there. */
export function rewriteLocalhost(url: string, localhostAs: string | undefined): string {
  const parsed = new URL(url);

  if (!localhostAs || !LOCALHOST_NAMES.has(parsed.hostname)) {
    return url;
  }

  parsed.hostname = localhostAs;

  return parsed.href;
}

/** Checks every `pollMs` until `check` passes or `timeoutMs` is over; whether it passed. */
export async function waitUntil(
  check: () => boolean | Promise<boolean>,
  { timeoutMs, pollMs }: { timeoutMs: number; pollMs: number }
): Promise<boolean> {
  const deadline = performance.now() + timeoutMs;

  while (performance.now() < deadline) {
    if (await check()) {
      return true;
    }

    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }

  return false;
}
