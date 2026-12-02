// Takes the screenshot tree a report compares: every page of the config in each of its states, at
// each size, as `<out>/<state>/<size>/<id>.png`, with a manifest.json of what was taken. A failed
// shot leaves its error, the page's HTML and a screenshot of what there was, and the run goes on.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Browser, BrowserContext, BrowserContextOptions, Page } from 'playwright';

import type { CaptureConfig, HookContext, PageConfig, StabilizeConfig } from './config.ts';
import { toError } from './narrow.ts';
import { runPool } from './pool.ts';
import {
  ERROR_TEXT_SUFFIX,
  FAILED_PNG_SUFFIX,
  type Manifest,
  MANIFEST_NAME,
  shotBase,
  type ShotRecord,
  type Viewport,
} from './tree.ts';

const DEFAULT_WINDOW_HEIGHT = 900;
const DEFAULT_VIEWPORTS = [1440, 768];
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_STATE = 'default';

export interface CaptureOptions {
  outDir: string;
  /** overrides the config's baseUrl: the same pages from another build */
  baseUrl?: string;
  /** page ids to take; all by default */
  only?: string[];
  log?: (message: string) => void;
  /** a browser already opened or connected (a matrix's): used as is and left open */
  browser?: Browser;
}

export interface Size {
  /** the shots' folder */
  label: string;
  /** a Playwright device's name, or null for a plain window */
  device: string | null;
  contextOptions: BrowserContextOptions;
}

export interface CaptureResult {
  manifestFile: string;
  manifest: Manifest;
  totals: Record<ShotRecord['status'], number>;
}

/** 'iPhone 15 Pro Max' → 'iphone-15-pro-max' */
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-|-$/g, '');
}

/** The sizes a config asks for: its windows, then its devices. */
export async function resolveSizes(config: CaptureConfig): Promise<Size[]> {
  const windowHeight = config.windowHeight ?? DEFAULT_WINDOW_HEIGHT;
  const sizes: Size[] = (config.viewports ?? (config.devices?.length ? [] : DEFAULT_VIEWPORTS)).map(
    (viewport) => {
      const { width, height } =
        typeof viewport === 'number' ? { width: viewport, height: windowHeight } : viewport;
      const label = typeof viewport === 'number' ? String(width) : `${width}x${height}`;

      return {
        label,
        device: null,
        contextOptions: { viewport: { width, height }, deviceScaleFactor: 1 },
      };
    }
  );

  if (config.devices?.length) {
    const { devices } = await importPlaywright();

    for (const name of config.devices) {
      const descriptor = devices[name];

      if (!descriptor) {
        throw new Error(`unknown Playwright device "${name}"`);
      }

      // a device's own browser type is ignored: the run's browser takes every shot
      const { defaultBrowserType: _browserType, ...contextOptions } = descriptor;
      sizes.push({ label: slugify(name), device: name, contextOptions });
    }
  }

  // a size is its shots' folder: two of the same would write over each other
  const labels = new Set<string>();

  for (const { label } of sizes) {
    if (labels.has(label)) {
      throw new Error(`size "${label}" is listed twice`);
    }

    labels.add(label);
  }

  return sizes;
}

async function launchBrowser(type: CaptureConfig['browser'] = 'chromium'): Promise<Browser> {
  const playwright = await importPlaywright();

  return playwright[type].launch();
}

export async function importPlaywright(): Promise<typeof import('playwright')> {
  try {
    return await import('playwright');
  } catch {
    throw new Error(
      'capture needs Playwright: npm install --save-dev playwright && npx playwright install chromium'
    );
  }
}

/** The page's URL: its path on baseUrl. */
export function pageUrl(baseUrl: string, pagePath: string): string {
  return new URL(pagePath, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`).href;
}

/** The classes of assets/capture.css: the page held still, an element hidden in its place */
const STILL_CLASS = 'pixel-matrix-still';
const HIDDEN_CLASS = 'pixel-matrix-hidden';
/** src/ and dist/ are both one level under the package root */
const CAPTURE_CSS = fileURLToPath(new URL('../assets/capture.css', import.meta.url));

/** Adds the capture's stylesheet, and holds the page still unless the config says otherwise. */
async function holdStill(page: Page, stabilize: StabilizeConfig): Promise<void> {
  await page.addStyleTag({ path: CAPTURE_CSS });

  if (stabilize.disableAnimations !== false) {
    await page.evaluate((name) => document.documentElement.classList.add(name), STILL_CLASS);
  }
}

/** Hides the elements the selectors find, without moving the layout. */
async function hideElements(page: Page, selectors: string[]): Promise<void> {
  await page.evaluate(
    ({ selectors, name }) => {
      for (const element of document.querySelectorAll(selectors.join(','))) {
        element.classList.add(name);
      }
    },
    { selectors, name: HIDDEN_CLASS }
  );
}

/** Scrolls down a few screens and back, so lazy content loads, then waits for the fonts. */
async function settle(page: Page, stabilize: StabilizeConfig): Promise<void> {
  const scrolls = stabilize.scrolls ?? 3;
  const pause = stabilize.scrollPauseMs ?? 300;

  for (let step = 0; step < scrolls; step++) {
    await page.evaluate(() => window.scrollBy(0, window.innerHeight));
    await page.waitForTimeout(pause);
  }

  await page.evaluate(() => window.scrollTo(0, 0));
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(stabilize.settleMs ?? 300);
}

async function writeFailureArtifacts(
  page: Page,
  base: string,
  step: string,
  url: string,
  error: Error
): Promise<void> {
  fs.mkdirSync(path.dirname(base), { recursive: true });
  fs.writeFileSync(
    `${base}${ERROR_TEXT_SUFFIX}`,
    [
      `step: ${step}`,
      `url: ${url}`,
      `page url: ${safeUrl(page)}`,
      '',
      error.stack ?? String(error),
    ].join('\n')
  );

  // best effort: a broken page may refuse these too, and the error text is enough evidence
  await page
    .content()
    .then((html) => fs.writeFileSync(`${base}.html`, html))
    .catch(() => {});
  await page.screenshot({ path: `${base}${FAILED_PNG_SUFFIX}`, fullPage: true }).catch(() => {});
}

function safeUrl(page: Page): string {
  try {
    return page.url();
  } catch {
    return '(unavailable)';
  }
}

class StepError extends Error {
  readonly step: string;

  constructor(step: string, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.step = step;
  }
}

async function step<T>(name: string, action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    throw new StepError(name, error);
  }
}

interface ContextJob {
  state: string;
  size: Size;
}

/** Takes every page of the config in each state, at each size. */
export async function capture(
  config: CaptureConfig,
  { outDir, baseUrl = config.baseUrl, only, log = () => {}, browser: givenBrowser }: CaptureOptions
): Promise<CaptureResult> {
  const states = config.states ?? { [DEFAULT_STATE]: {} };
  const stateNames = Object.keys(states);
  const sizes = await resolveSizes(config);
  const pages = config.pages.filter((page) => !only?.length || only.includes(page.id));
  const timeout = config.timeout ?? DEFAULT_TIMEOUT_MS;
  const stabilize = config.stabilize ?? {};

  if (pages.length === 0) {
    throw new Error(`no pages match --only ${only?.join(',')}`);
  }

  fs.mkdirSync(outDir, { recursive: true });

  const browser: Browser = givenBrowser ?? (await launchBrowser(config.browser));
  const shots: ShotRecord[] = [];

  const takeContext = async ({ state, size }: ContextJob): Promise<ShotRecord[]> => {
    const stateConfig = states[state] ?? {};
    const statePages = pages.filter((entry) => !entry.states || entry.states.includes(state));
    const viewport: Viewport | undefined = size.contextOptions.viewport ?? undefined;
    const deviceScaleFactor = size.contextOptions.deviceScaleFactor ?? 1;
    let context: BrowserContext | undefined;

    try {
      let page: Page;

      try {
        context = await browser.newContext({
          ...size.contextOptions,
          ...(stateConfig.storageState ? { storageState: stateConfig.storageState } : {}),
        });
        context.setDefaultTimeout(timeout);
        page = await context.newPage();

        if (stateConfig.setup) {
          await stateConfig.setup({ page, context, baseUrl, state });
        }
      } catch (error) {
        // the state can't be set up: none of its pages can be taken in this context
        const reason = `setup of state "${state}" failed: ${toError(error).message}`;
        log(`  SKIPPED ${state} ${size.label}: ${reason}`);

        return statePages.map((pageConfig): ShotRecord => {
          clearShot(shotBase(outDir, state, size.label, pageConfig.id));

          return {
            id: pageConfig.id,
            state,
            size: size.label,
            url: pageUrl(baseUrl, pageConfig.path),
            status: 'skipped',
            reason,
          };
        });
      }

      const openedContext = context;
      const hookContext = (): HookContext => ({ page, context: openedContext, baseUrl, state });
      const records: ShotRecord[] = [];

      for (const pageConfig of statePages) {
        const url = pageUrl(baseUrl, pageConfig.path);
        const base = shotBase(outDir, state, size.label, pageConfig.id);
        const record: ShotRecord = {
          id: pageConfig.id,
          state,
          size: size.label,
          url,
          status: 'ok',
          ...(viewport ? { viewport } : {}),
          deviceScaleFactor,
        };

        try {
          await takeShot(page, pageConfig, { url, base, stabilize, timeout, hookContext });
          log(`  ok      ${state} ${size.label} ${pageConfig.id}`);
        } catch (error) {
          const stepError = error instanceof StepError ? error : new StepError('capture', error);
          // the manifest holds the error: a failure to leave its artifacts loses only those
          await writeFailureArtifacts(page, base, stepError.step, url, stepError).catch(() => {});
          Object.assign(record, {
            status: 'failed',
            step: stepError.step,
            error: stepError.message,
          });
          log(
            `  FAILED  ${state} ${size.label} ${pageConfig.id} (${stepError.step}: ${stepError.message.split('\n')[0]})`
          );
        }

        records.push(record);
      }

      return records;
    } finally {
      // the shots are on disk: a context that won't close (a browser gone away) loses nothing
      await context?.close().catch(() => {});
    }
  };

  try {
    const jobs = stateNames.flatMap((state) =>
      sizes.map((size) => ({ input: { state, size }, weight: 1 }))
    );
    const results = await runPool(jobs, config.concurrency ?? 2, takeContext);
    shots.push(...results.flat());
  } finally {
    if (!givenBrowser) {
      await browser.close().catch(() => {});
    }
  }

  const manifest: Manifest = {
    tool: 'pixel-matrix',
    version: 1,
    baseUrl,
    states: stateNames,
    shots,
  };
  const manifestFile = path.join(outDir, MANIFEST_NAME);
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));

  const totals = { ok: 0, failed: 0, skipped: 0 };

  for (const shot of shots) {
    totals[shot.status]++;
  }

  return { manifestFile, manifest, totals };
}

interface ShotContext {
  url: string;
  base: string;
  stabilize: StabilizeConfig;
  timeout: number;
  hookContext: () => HookContext;
}

/** Last run's files of a shot: a shot failing now must not leave its old PNG to be compared */
function clearShot(base: string): void {
  for (const suffix of ['.png', FAILED_PNG_SUFFIX, ERROR_TEXT_SUFFIX, '.html']) {
    fs.rmSync(`${base}${suffix}`, { force: true });
  }
}

async function takeShot(
  page: Page,
  pageConfig: PageConfig,
  { url, base, stabilize, timeout, hookContext }: ShotContext
): Promise<void> {
  clearShot(base);

  // one retry: a single network hiccup shouldn't fail the shot
  await step('goto', async () => {
    const response = await page
      .goto(url, { waitUntil: 'load', timeout })
      .catch(() => page.goto(url, { waitUntil: 'load', timeout }));
    const status = response?.status() ?? 0;

    // an error page would be compared as if it were the page
    if (status >= 400 && !pageConfig.allowErrorStatus) {
      throw new Error(`HTTP ${status}`);
    }
  });

  if (pageConfig.ready) {
    await step('ready', () =>
      page.waitForSelector(pageConfig.ready!, { state: 'visible', timeout })
    );
  }

  if (pageConfig.prepare) {
    await step('prepare', () => pageConfig.prepare!(hookContext()));
  }

  await step('stabilize', () => holdStill(page, stabilize));
  await step('settle', () => settle(page, stabilize));

  const hide = [...(stabilize.hide ?? []), ...(pageConfig.hide ?? [])];

  // after settling: an element shown while the page scrolled is hidden too
  if (hide.length > 0) {
    await step('stabilize', () => hideElements(page, hide));
  }

  fs.mkdirSync(path.dirname(base), { recursive: true });
  await step('screenshot', () =>
    page.screenshot({
      path: `${base}.png`,
      fullPage: pageConfig.fullPage !== false,
      animations: 'disabled',
      caret: 'hide',
      mask: (pageConfig.mask ?? []).map((selector) => page.locator(selector)),
    })
  );
}
