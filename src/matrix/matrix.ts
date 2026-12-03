// The capture in several browsers: for each one, the baseline site and then the candidate,
// back to back in the same browser, so the pair shares its fonts and anti-aliasing and a column of
// the report shows real drift, including drift of that browser alone. The result is the tree
// `report --root` reads: `<out>/<browser>/{baseline,candidate}`.

import fs from 'node:fs';
import path from 'node:path';

import {
  capture,
  type CaptureOptions,
  checkSomethingToTake,
  type CaptureResult,
  pickKnown,
  resolveSizes,
  stateNamesOf,
} from '../capture/capture.ts';
import type { CaptureConfig, MatrixBrowser, MatrixConfig } from '../config.ts';
import { isRecord, toError } from '../shared/narrow.ts';
import { importPlaywright } from '../shared/playwright.ts';
import type { TreeMode } from '../shared/tree.ts';

import { type Host, hostOf, LOCAL_HOST } from './hosts/host.ts';
import { unavailableHost } from './hosts/unavailable.ts';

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
  /** state names */
  states?: string[];
  /** size labels: each browser takes those it has */
  sizes?: string[];
  sites?: Site[];
  /**
   * 'add' (by default): every tree keeps the shots this run doesn't take, matrix.json the runs of
   * the browsers it leaves out; 'new': the sites taken start anew in every browser
   */
  mode?: TreeMode;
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

export interface PreparedHosts {
  hostFor(browser: MatrixBrowser): Host;
  /** releases every prepared host; never throws */
  release(): void;
}

/**
 * Prepares each host the browsers need, once. A host that can't be prepared doesn't stop the run:
 * its browsers are recorded as failed with the reason, and the other hosts go on.
 */
export async function prepareHosts(
  matrix: MatrixConfig,
  browsers: MatrixBrowser[],
  log: (message: string) => void
): Promise<PreparedHosts> {
  const hosts = new Map<string, Host>();

  for (const name of new Set(browsers.map((browser) => browser.host ?? LOCAL_HOST))) {
    const host = hostOf(name, matrix);

    try {
      await host.prepare(log);
      hosts.set(name, host);
    } catch (error) {
      const reason = toError(error);
      log(`[${name}] unavailable: ${reason.message.split('\n')[0]}`);
      hosts.set(name, unavailableHost(host, reason));
    }
  }

  return {
    hostFor: (browser) => hosts.get(browser.host ?? LOCAL_HOST)!,
    release() {
      for (const host of hosts.values()) {
        host.release(log);
      }
    },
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

interface BrowserPlan {
  browser: MatrixBrowser;
  /** the config it captures with: its own sizes */
  own: CaptureConfig;
  /** the pages, states and sizes it takes */
  selection: Pick<CaptureOptions, 'only' | 'states' | 'sizes'>;
}

/** A browser whose own sizes can't be had (a device Playwright doesn't know, a size twice) */
interface BrokenBrowser {
  browser: MatrixBrowser;
  error: string;
}

/** A browser's size labels, or why its sizes can't be had */
async function sizeLabels(own: CaptureConfig): Promise<string[] | Error> {
  try {
    const sizes = await resolveSizes(own);

    return sizes.map((size) => size.label);
  } catch (error) {
    return toError(error);
  }
}

/**
 * Each browser with what it takes, in their order: the states asked for, and the sizes asked for
 * that it has. A browser with none of them sits the run out; one whose sizes can't be had is
 * recorded as failed; a name no browser has is a mistake.
 */
async function planBrowsers(
  config: CaptureConfig,
  browsers: MatrixBrowser[],
  options: MatrixOptions,
  log: (message: string) => void
): Promise<Array<BrowserPlan | BrokenBrowser>> {
  const owns = await Promise.all(browsers.map((browser) => browserConfig(config, browser)));
  const sizesOf = await Promise.all(owns.map((own) => sizeLabels(own)));
  const known = sizesOf.flatMap((labels) => (labels instanceof Error ? [] : labels));
  const states = pickKnown(options.states, stateNamesOf(config), 'state', 'the config has');
  const sizes = pickKnown(options.sizes, [...new Set(known)], 'size', 'the browsers have');

  checkSomethingToTake(
    config.pages.filter((page) => !options.only || options.only.includes(page.id)),
    states
  );
  const plans: Array<BrowserPlan | BrokenBrowser> = [];

  for (const [index, browser] of browsers.entries()) {
    const labels = sizesOf[index]!;

    if (labels instanceof Error) {
      plans.push({ browser, error: labels.message });
      continue;
    }

    const taken = labels.filter((label) => sizes.includes(label));

    if (taken.length === 0) {
      log(`[${browser.name}] has none of the sizes ${sizes.join(', ')}: left out`);
      continue;
    }

    plans.push({
      browser,
      own: owns[index]!,
      selection: { states, sizes: taken, ...(options.only ? { only: options.only } : {}) },
    });
  }

  return plans;
}

/** Captures every browser of the matrix: baseline and candidate back to back in each. */
const SITE_NAMES = new Set<unknown>(SITES);

function isMatrixRun(value: unknown): value is MatrixRun {
  return (
    isRecord(value) &&
    typeof value.browser === 'string' &&
    SITE_NAMES.has(value.site) &&
    typeof value.url === 'string'
  );
}

/** The runs an earlier matrix.json recorded; none when there is none, or it can't be read */
function readRuns(file: string): MatrixRun[] {
  try {
    const summary: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));

    return isRecord(summary) && Array.isArray(summary.runs)
      ? summary.runs.filter((run) => isMatrixRun(run))
      : [];
  } catch {
    return [];
  }
}

/**
 * This run's runs over the ones before: a browser and site taken now replace theirs, the rest stay.
 * In the order of the matrix's browsers, then of the sites; a browser gone from it at the end.
 */
function mergeRuns(previous: MatrixRun[], runs: MatrixRun[], browsers: string[]): MatrixRun[] {
  const merged = new Map(previous.map((run) => [`${run.browser}|${run.site}`, run]));

  for (const run of runs) {
    merged.set(`${run.browser}|${run.site}`, run);
  }

  const rank = (run: MatrixRun) => {
    const index = browsers.indexOf(run.browser);

    return (index === -1 ? browsers.length : index) * SITES.length + SITES.indexOf(run.site);
  };

  return [...merged.values()].sort((first, second) => rank(first) - rank(second));
}

/**
 * Starts the sites taken anew: every browser's tree of them, the matrix's and the ones the last
 * matrix.json names, and their runs.
 */
function removeSites(outDir: string, previous: MatrixRun[], browsers: string[], sites: Site[]) {
  const names = new Set([...browsers, ...previous.map((run) => run.browser)]);

  for (const name of names) {
    if (name && name !== '.' && name !== '..' && path.basename(name) === name) {
      for (const site of sites) {
        fs.rmSync(path.join(outDir, name, site), { recursive: true, force: true });
      }
    }
  }

  return previous.filter((run) => !sites.includes(run.site));
}

export async function captureMatrix(
  config: CaptureConfig,
  options: MatrixOptions
): Promise<MatrixResult> {
  const { outDir, log = () => {} } = options;
  const matrix = matrixOf(config);
  const browsers = selectBrowsers(matrix, options.browsers);
  const sites = sitesToRun(config, options);
  const plans = await planBrowsers(config, browsers, options, log);

  for (const { url } of sites) {
    await preflight(url);
  }

  const summaryFile = path.join(outDir, MATRIX_SUMMARY_NAME);
  const matrixNames = matrix.browsers.map((browser) => browser.name);
  let previous = readRuns(summaryFile);

  if (options.mode === 'new') {
    previous = removeSites(
      outDir,
      previous,
      matrixNames,
      sites.map(({ site }) => site)
    );
  }

  const runs: MatrixRun[] = [];
  const hosts = await prepareHosts(
    matrix,
    plans.filter((plan) => 'own' in plan).map(({ browser }) => browser),
    log
  );

  try {
    for (const plan of plans) {
      const { browser } = plan;

      if (!('own' in plan)) {
        log(`\n[${browser.name}] FAILED: ${plan.error}`);
        runs.push(
          ...sites.map(({ site, url }) => ({
            browser: browser.name,
            site,
            url,
            totals: null,
            error: plan.error,
          }))
        );
        continue;
      }

      const { own, selection } = plan;
      const host = hosts.hostFor(browser);

      for (const { site, url } of sites) {
        const hostUrl = host.urlFor(url);
        log(`\n[${browser.name} → ${site}] ${hostUrl}`);
        runs.push(
          await captureOne(own, browser, host, {
            site,
            url: hostUrl,
            outDir: path.join(outDir, browser.name, site),
            selection,
            log,
          })
        );
      }
    }
  } finally {
    hosts.release();
  }

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    summaryFile,
    JSON.stringify(
      { tool: 'pixel-matrix', version: 1, runs: mergeRuns(previous, runs, matrixNames) },
      null,
      2
    )
  );

  return { summaryFile, runs };
}

interface OneRun {
  site: Site;
  url: string;
  outDir: string;
  selection: BrowserPlan['selection'];
  log: (message: string) => void;
}

/** One browser on one site; a browser that can't be had is recorded, and the matrix goes on. */
async function captureOne(
  config: CaptureConfig,
  browser: MatrixBrowser,
  host: Host,
  { site, url, outDir, selection, log }: OneRun
): Promise<MatrixRun> {
  let connected;

  try {
    connected = await host.connect(browser);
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
      ...selection,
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
  const hosts = await prepareHosts(matrix, browsers, log);

  try {
    for (const browser of browsers) {
      const host = hosts.hostFor(browser);

      for (const { site, url } of sites) {
        const result = await probeOne(browser, host, site, host.urlFor(url), outDir);
        log(`[probe] ${browser.name} → ${site}: ${result.ok ? 'ok' : `FAILED: ${result.error}`}`);
        results.push(result);
      }
    }
  } finally {
    hosts.release();
  }

  return results;
}

async function probeOne(
  browser: MatrixBrowser,
  host: Host,
  site: Site,
  url: string,
  outDir: string
): Promise<ProbeResult> {
  let connected;

  try {
    connected = await host.connect(browser);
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
