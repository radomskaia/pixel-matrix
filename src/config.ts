// The capture's config file: which pages, in which states (signed out, signed in…), at which
// sizes, and how to make a page still enough to compare.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import type { BrowserContext, Page } from 'playwright';

import { isRecord } from './shared/narrow.ts';

export const CONFIG_NAMES = [
  'pixel-matrix.config.js',
  'pixel-matrix.config.mjs',
  'pixel-matrix.config.ts',
];

/** A window of `width` px at the default height, or a window of its own */
export type ViewportConfig = number | { width: number; height: number };

export interface HookContext {
  page: Page;
  context: BrowserContext;
  baseUrl: string;
  state: string;
}

export interface PageConfig {
  /** the file name of its shots: unique, safe for a path */
  id: string;
  /** relative to baseUrl */
  path: string;
  /** the states it's taken in; all of them by default */
  states?: string[];
  /** a selector that is there once the page is ready to take */
  ready?: string;
  /** selectors hidden for its shot, on top of `stabilize.hide` */
  hide?: string[];
  /** selectors painted over in its shot: dates, counters, ads */
  mask?: string[];
  /** false: the window only; true by default */
  fullPage?: boolean;
  /** take the page even when it answers 4xx/5xx: an error page on purpose */
  allowErrorStatus?: boolean;
  /** runs after the page is ready, before it's stabilized: open a menu, fill a form */
  prepare?: (context: HookContext) => Promise<void>;
  /**
   * the source files that render it, as globs from the repository's root (`src/pages/home/**`):
   * `--changed` takes it when a change reaches one of them; a page without them is always taken
   */
  sources?: string[];
  /** names of the sets it belongs to (`smoke`, `player`): `--tag` takes the pages of a set */
  tags?: string[];
}

export interface StateConfig {
  /** a Playwright storage state (cookies, localStorage) to start with */
  storageState?: string;
  /** runs once in each new context of this state, before any page: sign in, accept cookies */
  setup?: (context: HookContext) => Promise<void>;
}

export interface StabilizeConfig {
  /** stop CSS animations and transitions, hide the caret; true by default */
  disableAnimations?: boolean;
  /** screens scrolled down and back before a shot, to load what loads lazily; 3 by default */
  scrolls?: number;
  /** a pause after each scroll step; 300 ms by default */
  scrollPauseMs?: number;
  /** a pause before the shot, once fonts are ready; 300 ms by default */
  settleMs?: number;
  /** selectors hidden on every page */
  hide?: string[];
}

export type BrowserType = 'chromium' | 'firefox' | 'webkit';

export interface MatrixBrowser {
  /** its column: `<out>/<name>/{baseline,candidate}` */
  name: string;
  type: BrowserType;
  /** an installed branded browser instead of Playwright's build: 'chrome', 'msedge' */
  channel?: string;
  /** where it runs: 'local' (by default), 'docker', or a name in `matrix.hosts` */
  host?: string;
  /** instead of the config's: narrow windows for a browser that can't emulate phones */
  viewports?: ViewportConfig[];
  /** instead of the config's */
  devices?: string[];
}

export interface RemoteHost {
  /** its Playwright run-server: `ws://10.211.55.3:3000/` */
  wsEndpoint: string;
  /** how that machine reaches this one: localhost in the URLs is replaced with it */
  localhostAs?: string;
  /** brings the run-server up when nothing listens yet, e.g. `startParallelsTask(…)` */
  start?: () => Promise<void> | void;
  /** how long to wait for it after `start`; 180 000 ms by default */
  startTimeoutMs?: number;
}

export interface DockerHost {
  /** Playwright's image, tagged with the installed version; mcr.microsoft.com/playwright by default */
  image?: string;
  /** the image's flavour, the tag's suffix; 'noble' by default */
  flavor?: string;
  /** the run-server's port on 127.0.0.1; 3100 by default */
  port?: number;
  containerName?: string;
  /** how the container reaches this machine; 'host.docker.internal' by default */
  localhostAs?: string;
}

export interface MatrixConfig {
  browsers: MatrixBrowser[];
  /** the site the candidate is compared with; the config's baseUrl by default */
  baselineUrl?: string;
  /** the build under test, as seen from this machine */
  candidateUrl?: string;
  /** run-servers on other machines, by name */
  hosts?: Record<string, RemoteHost>;
  docker?: DockerHost;
  /**
   * true by default: a phone or tablet is taken only in its own engine (an iPhone in WebKit, a
   * Pixel in Chromium), the windows in every browser
   */
  devicesInOwnEngine?: boolean;
}

export interface ChangedConfig {
  /** globs of files whose change reaches every page: layouts, global styles, the build config */
  global?: string[];
  /** globs of the files that can change a page at all; the rest (tests, docs) is ignored */
  include?: string[];
  /** git pathspecs searched for the files that use a changed one; the whole repository by default */
  searchIn?: string[];
  /**
   * how else a file is used, besides its import path: extended regexes for `git grep -E`, e.g. a
   * component's tag where components are registered by name
   */
  references?: (file: string) => string[];
}

export interface CaptureConfig {
  baseUrl: string;
  pages: PageConfig[];
  /** the states, by name; one plain 'default' state when not given */
  states?: Record<string, StateConfig>;
  viewports?: ViewportConfig[];
  /** Playwright device names: 'iPhone 15', 'Pixel 7'… */
  devices?: string[];
  browser?: BrowserType;
  /** the height of a window given by its width alone; 900 by default */
  windowHeight?: number;
  /** a page's navigation and readiness, ms; 30 000 by default */
  timeout?: number;
  /** state × size contexts taken at once; 2 by default */
  concurrency?: number;
  stabilize?: StabilizeConfig;
  /** `pixel-matrix matrix`: the same capture in several browsers, here, in Docker or remotely */
  matrix?: MatrixConfig;
  /** `--changed`: which pages a branch's changes reach */
  changed?: ChangedConfig;
}

/** Types the config in an editor; returns it as is. */
export function defineConfig(config: CaptureConfig): CaptureConfig {
  return config;
}

/** The config file given, or the first default one in `cwd`. */
export function findConfig(cwd: string, given?: string): string {
  if (given) {
    const file = path.resolve(cwd, given);

    if (!fs.existsSync(file)) {
      throw new Error(`config not found: ${file}`);
    }

    return file;
  }

  const found = CONFIG_NAMES.map((name) => path.join(cwd, name)).find((file) =>
    fs.existsSync(file)
  );

  if (!found) {
    throw new Error(`no config: pass --config, or add ${CONFIG_NAMES.join(' / ')}`);
  }

  return found;
}

export async function loadConfig(file: string): Promise<CaptureConfig> {
  const loaded: unknown = await import(pathToFileURL(file).href);
  const config = isRecord(loaded) ? loaded.default : undefined;

  if (config === undefined) {
    throw new Error(`${file} has no default export`);
  }

  validateConfig(config, file);

  return config;
}

/** A name that becomes a folder or a file: `.` and `..` would point out of their folder */
const SAFE_ID = /^(?!\.+$)[\w.-]+$/;
const SAFE_ID_RULE = 'must be letters, digits, ".", "_" or "-", and not only dots';
/** Hosts a matrix browser can name without `matrix.hosts`: this machine, and the tool's container */
const BUILT_IN_HOSTS = new Set(['local', 'docker']);
const BROWSER_TYPES = new Set<unknown>(['chromium', 'firefox', 'webkit']);

function isSafeId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID.test(value);
}

/** A value's fields to check; none when it isn't an object */
function recordOf(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

/** The ids of the pages with any of the tags; a tag no page has is a mistake. */
export function pagesTagged(pages: PageConfig[], tags: string[]): string[] {
  const known = [...new Set(pages.flatMap((page) => page.tags ?? []))];

  for (const tag of tags) {
    if (!known.includes(tag)) {
      const have =
        known.length > 0 ? `the tags are ${known.join(', ')}` : 'no page in the config has tags';

      throw new Error(`no page is tagged "${tag}": ${have}`);
    }
  }

  return pages
    .filter((page) => page.tags?.some((tag) => tags.includes(tag)))
    .map((page) => page.id);
}

/**
 * Checks what the run depends on (the URL, the pages and states, the matrix's browsers and hosts),
 * every problem at once. The hooks and options are the user's code, typed by defineConfig.
 */
export function validateConfig(config: unknown, file = 'config'): asserts config is CaptureConfig {
  if (!isRecord(config)) {
    throw new Error(`${file}: the config must be an object`);
  }

  const problems: string[] = [];

  if (typeof config.baseUrl !== 'string' || !config.baseUrl) {
    problems.push('baseUrl is required');
  }

  const pages = Array.isArray(config.pages) ? config.pages.map((page) => recordOf(page)) : [];

  if (pages.length === 0) {
    problems.push('pages must list at least one page');
  }

  const states = Object.keys(isRecord(config.states) ? config.states : { default: {} });
  const ids = new Set<unknown>();

  for (const page of pages) {
    if (!isSafeId(page.id)) {
      problems.push(`page id "${String(page.id)}" ${SAFE_ID_RULE}`);
    }

    if (
      page.tags !== undefined &&
      !(Array.isArray(page.tags) && page.tags.every((tag) => typeof tag === 'string'))
    ) {
      problems.push(`page "${String(page.id)}" has tags that are not a list of names`);
    }

    if (ids.has(page.id)) {
      problems.push(`page id "${String(page.id)}" is used twice`);
    }

    ids.add(page.id);

    for (const state of Array.isArray(page.states) ? page.states : []) {
      if (!states.includes(state)) {
        problems.push(`page "${String(page.id)}" names an unknown state "${String(state)}"`);
      }
    }
  }

  const matrix = recordOf(config.matrix);
  const hosts = Object.keys(recordOf(matrix.hosts));
  const browsers = Array.isArray(matrix.browsers)
    ? matrix.browsers.map((browser) => recordOf(browser))
    : [];
  const columns = new Set<unknown>();

  for (const host of hosts) {
    if (BUILT_IN_HOSTS.has(host)) {
      problems.push(`matrix host "${host}" is built in: give the host another name`);
    }
  }

  for (const browser of browsers) {
    const name = String(browser.name);

    if (!isSafeId(browser.name)) {
      problems.push(`matrix browser "${name}" ${SAFE_ID_RULE}`);
    }

    if (columns.has(browser.name)) {
      problems.push(`matrix browser "${name}" is used twice`);
    }

    columns.add(browser.name);

    if (!BROWSER_TYPES.has(browser.type)) {
      problems.push(
        `matrix browser "${name}" has type "${String(browser.type)}": chromium, firefox or webkit`
      );
    }

    if (browser.host === '') {
      problems.push(
        `matrix browser "${name}" has an empty host: leave it out to run the browser here`
      );
    }

    if (
      typeof browser.host === 'string' &&
      browser.host &&
      !BUILT_IN_HOSTS.has(browser.host) &&
      !hosts.includes(browser.host)
    ) {
      problems.push(`matrix browser "${name}" runs on an unknown host "${browser.host}"`);
    }
  }

  for (const state of states) {
    if (!SAFE_ID.test(state)) {
      problems.push(`state "${state}" ${SAFE_ID_RULE}`);
    }
  }

  if (problems.length > 0) {
    throw new Error(`${file}:\n  - ${problems.join('\n  - ')}`);
  }
}
