// The capture in several browsers: for each one, the baseline site and then the candidate,
// back to back in the same browser, so the pair shares its fonts and anti-aliasing and a column of
// the report shows real drift, including drift of that browser alone. The result is the tree
// `report --root` reads: `<out>/<browser>/{baseline,candidate}`.

import fs from 'node:fs';
import path from 'node:path';

import { capture, type CaptureResult, importPlaywright } from '../capture/capture.ts';
import type { CaptureConfig, MatrixBrowser, MatrixConfig } from '../config.ts';
import { toError } from '../shared/narrow.ts';

import {
  connectBrowser,
  DOCKER_HOST,
  ensureRemote,
  LOCAL_HOST,
  startDocker,
  stopDocker,
  urlFromHost,
} from './connect.ts';

export const SITES = ['baseline', 'candidate'] as const;
export type Site = (typeof SITES)[number];

export const MATRIX_SUMMARY_NAME = 'matrix.json';
const PROBE_TIMEOUT_MS = 60_000;
const PREFLIGHT_TIMEOUT_MS = 5000;

export interface MatrixOptions {
  outDir: string;
  baselineUrl?: string;
  candidateUrl?: string;
  /** browser names; all of the matrix by default */
  browsers?: string[];
  /** page ids */
  only?: string[];
  sites?: Site[];
  log?: (message: string) => void;
}

export interface MatrixRun {
  browser: string;
  site: Site;
  url: string;
  totals: CaptureResult['totals'] | null;
  /** why the browser couldn't be had at all */
  error: string | null;
}

export interface MatrixResult {
  summaryFile: string;
  runs: MatrixRun[];
}

export interface ProbeResult {
  browser: string;
  site: Site;
  ok: boolean;
  error: string | null;
}

export function matrixOf(config: CaptureConfig): MatrixConfig {
  if (!config.matrix?.browsers.length) {
    throw new Error('the config has no matrix.browsers');
  }

  return config.matrix;
}

export function selectBrowsers(matrix: MatrixConfig, names?: string[]): MatrixBrowser[] {
  if (!names?.length) {
    return matrix.browsers;
  }

  const known = matrix.browsers.map((browser) => browser.name);
  const unknown = names.filter((name) => !known.includes(name));

  if (unknown.length > 0) {
    throw new Error(`unknown browser ${unknown.join(', ')}: the matrix has ${known.join(', ')}`);
  }

  return matrix.browsers.filter((browser) => names.includes(browser.name));
}

/** The site URLs, as seen from this machine. */
export function siteUrls(
  config: CaptureConfig,
  options: Pick<MatrixOptions, 'baselineUrl' | 'candidateUrl'>
): Record<Site, string | undefined> {
  return {
    baseline: options.baselineUrl ?? config.matrix?.baselineUrl ?? config.baseUrl,
    candidate: options.candidateUrl ?? config.matrix?.candidateUrl,
  };
}

/**
 * The config one browser captures with: its own sizes, and a phone or tablet only in its own engine
 * (Playwright's `defaultBrowserType` of the device), unless the matrix says otherwise.
 */
export async function browserConfig(
  config: CaptureConfig,
  browser: MatrixBrowser
): Promise<CaptureConfig> {
  const matrix = matrixOf(config);
  const viewports = browser.viewports ?? config.viewports;
  let devices = browser.devices ?? config.devices ?? [];

  if (matrix.devicesInOwnEngine !== false && devices.length > 0) {
    const { devices: descriptors } = await importPlaywright();
    devices = devices.filter(
      (name) => !descriptors[name] || descriptors[name].defaultBrowserType === browser.type
    );
  }

  // with no devices left, the browser still takes the config's windows, or the default ones
  return { ...config, browser: browser.type, ...(viewports ? { viewports } : {}), devices };
}

/** GET a URL from this machine: any answer will do, only an unreachable server fails. */
/** What failed underneath: fetch wraps the network's error as its cause */
function failureReason(error: Error): Error {
  return error.cause instanceof Error ? error.cause : error;
}

export async function preflight(url: string): Promise<void> {
  try {
    await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(PREFLIGHT_TIMEOUT_MS) });
  } catch (error) {
    throw new Error(`${url} doesn't answer: ${failureReason(toError(error)).message}`);
  }
}

/** Starts the Docker run-server and checks the remote ones that the browsers need; returns the teardown. */
export async function prepareHosts(
  matrix: MatrixConfig,
  browsers: MatrixBrowser[],
  log: (message: string) => void
): Promise<() => void> {
  const hosts = new Set(browsers.map((browser) => browser.host ?? LOCAL_HOST));

  for (const host of hosts) {
    if (host === LOCAL_HOST || host === DOCKER_HOST) {
      continue;
    }

    log(`[${host}] checking its run-server…`);
    await ensureRemote(host, matrix.hosts![host]!);
  }

  if (!hosts.has(DOCKER_HOST)) {
    return () => {};
  }

  log('[docker] starting the Playwright run-server…');
  await startDocker(matrix.docker);
  log('[docker] up');

  return () => {
    log('[docker] stopping');
    stopDocker(matrix.docker);
  };
}

function sitesToRun(
  config: CaptureConfig,
  options: MatrixOptions
): Array<{ site: Site; url: string }> {
  const urls = siteUrls(config, options);
  const sites = options.sites ?? [...SITES];

  return sites.map((site) => {
    const url = urls[site];

    if (!url) {
      throw new Error(`no ${site} URL: pass --${site}-url or set matrix.${site}Url`);
    }

    return { site, url };
  });
}

/** Captures every browser of the matrix: baseline and candidate back to back in each. */
export async function captureMatrix(
  config: CaptureConfig,
  options: MatrixOptions
): Promise<MatrixResult> {
  const { outDir, only, log = () => {} } = options;
  const matrix = matrixOf(config);
  const browsers = selectBrowsers(matrix, options.browsers);
  const sites = sitesToRun(config, options);

  for (const { url } of sites) {
    await preflight(url);
  }

  const runs: MatrixRun[] = [];
  const teardown = await prepareHosts(matrix, browsers, log);

  try {
    for (const browser of browsers) {
      const own = await browserConfig(config, browser);

      for (const { site, url } of sites) {
        const hostUrl = urlFromHost(url, browser, matrix);
        log(`\n[${browser.name} → ${site}] ${hostUrl}`);
        runs.push(
          await captureOne(own, browser, matrix, {
            site,
            url: hostUrl,
            outDir: path.join(outDir, browser.name, site),
            only,
            log,
          })
        );
      }
    }
  } finally {
    teardown();
  }

  fs.mkdirSync(outDir, { recursive: true });
  const summaryFile = path.join(outDir, MATRIX_SUMMARY_NAME);
  fs.writeFileSync(
    summaryFile,
    JSON.stringify({ tool: 'pixel-matrix', version: 1, runs }, null, 2)
  );

  return { summaryFile, runs };
}

interface OneRun {
  site: Site;
  url: string;
  outDir: string;
  only: string[] | undefined;
  log: (message: string) => void;
}

/** One browser on one site; a browser that can't be had is recorded, and the matrix goes on. */
async function captureOne(
  config: CaptureConfig,
  browser: MatrixBrowser,
  matrix: MatrixConfig,
  { site, url, outDir, only, log }: OneRun
): Promise<MatrixRun> {
  let connected;

  try {
    connected = await connectBrowser(browser, matrix);
  } catch (error) {
    const message = toError(error).message.split('\n')[0]!;
    log(`  FAILED to get ${browser.name}: ${message}`);

    return { browser: browser.name, site, url, totals: null, error: message };
  }

  try {
    const result = await capture(config, {
      outDir,
      baseUrl: url,
      browser: connected,
      log,
      ...(only ? { only } : {}),
    });

    return { browser: browser.name, site, url, totals: result.totals, error: null };
  } catch (error) {
    const message = toError(error).message.split('\n')[0]!;
    log(`  FAILED ${browser.name} → ${site}: ${message}`);

    return { browser: browser.name, site, url, totals: null, error: message };
  } finally {
    await connected.close().catch(() => {});
  }
}

/**
 * The cheap check before a long run: each browser opens each site and takes one screenshot, to
 * `<out>/probe/<browser>-<site>.png`. No states, no pages.
 */
export async function probeMatrix(
  config: CaptureConfig,
  options: MatrixOptions
): Promise<ProbeResult[]> {
  const { outDir, log = () => {} } = options;
  const matrix = matrixOf(config);
  const browsers = selectBrowsers(matrix, options.browsers);
  const sites = sitesToRun(config, options);
  const results: ProbeResult[] = [];
  const teardown = await prepareHosts(matrix, browsers, log);

  try {
    for (const browser of browsers) {
      for (const { site, url } of sites) {
        const result = await probeOne(
          browser,
          matrix,
          site,
          urlFromHost(url, browser, matrix),
          outDir
        );
        log(`[probe] ${browser.name} → ${site}: ${result.ok ? 'ok' : `FAILED: ${result.error}`}`);
        results.push(result);
      }
    }
  } finally {
    teardown();
  }

  return results;
}

async function probeOne(
  browser: MatrixBrowser,
  matrix: MatrixConfig,
  site: Site,
  url: string,
  outDir: string
): Promise<ProbeResult> {
  let connected;

  try {
    connected = await connectBrowser(browser, matrix);
    const context = await connected.newContext();
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: PROBE_TIMEOUT_MS });

    const dir = path.join(outDir, 'probe');
    fs.mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: path.join(dir, `${browser.name}-${site}.png`) });

    return { browser: browser.name, site, ok: true, error: null };
  } catch (error) {
    return {
      browser: browser.name,
      site,
      ok: false,
      error: toError(error).message.split('\n')[0]!,
    };
  } finally {
    await connected?.close().catch(() => {});
  }
}
