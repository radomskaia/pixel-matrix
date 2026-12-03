#!/usr/bin/env node
// pixel-matrix: capture | report. Exit codes: 0 all good, 1 differences found (by --fail-on) or
// shots failed, 2 a usage or setup error.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, type ParseArgsConfig } from 'node:util';

import { capture } from './capture/capture.ts';
import { changedPages, DEFAULT_BASE } from './capture/changed.ts';
import { type Category, CATEGORIES, type CompareOptions, isCategory } from './compare/compare.ts';
import { type CaptureConfig, findConfig, loadConfig, pagesTagged } from './config.ts';
import { setupWindows } from './matrix/hosts/windows-setup.ts';
import { captureMatrix, probeMatrix, SITES } from './matrix/matrix.ts';
import { packageFile } from './package-files.ts';
import {
  DEFAULT_JOBS,
  DEFAULT_REPORT_OPTIONS,
  type ReportOptions,
  type ReportResult,
  writeMatrixReport,
  writeReport,
} from './report/report.ts';
import { hasVersion, isRecord, toError } from './shared/narrow.ts';
import type { TreeMode } from './shared/tree.ts';

const VERSION = readVersion();

const HELP = `pixel-matrix ${VERSION}: visual regression in two steps

Usage
  pixel-matrix capture --out <dir> [--config <file>] [--base-url <url>] [selection] [--add | --new]
  pixel-matrix matrix  --out <dir> [--candidate-url <url>] [--baseline-url <url>] [--browsers <name,…>]
                       [selection] [--add | --new] [--skip-baseline | --skip-candidate] [--probe]
  pixel-matrix report  --baseline <dir> --candidate <dir> [--out <file.html>] [options]
  pixel-matrix report  --root <dir> [--out <file.html>] [--jobs <n>] [options]
  pixel-matrix setup-windows --vm <Parallels VM> [--port <n>] [--allow-from <address,…>]

capture
  Takes every page of the config in each state and size: <out>/<state>/<size>/<id>.png and
  <out>/manifest.json. The config is pixel-matrix.config.{js,mjs,ts} in the working folder.

matrix
  The capture in each browser of the config's matrix (here, in Docker, on other machines): the
  baseline site, then the candidate, back to back: <out>/<browser>/{baseline,candidate}, ready
  for report --root. --probe only opens each site once in each browser and takes a screenshot.

Selection (capture, matrix): all by default, each narrows the others
  --only <id,…>              these pages
  --tag <tag,…>              the pages with any of these tags (a page's \`tags\` in the config)
  --states <state,…>         these states
  --sizes <size,…>           these sizes, as their folders are named: 1440, 1024x600, iphone-15;
                             in a matrix each browser takes those it has

--add (by default) | --new (capture, matrix)
  --add keeps the shots at --out this run doesn't take: the tree is the last shot of each, and a
  part of the run (above) updates its part. --new starts --out anew with this run's shots alone;
  in a matrix, the sites it takes in every browser.

--changed [--base <ref>]
  Only the pages the changes since the merge-base with <ref> (${DEFAULT_BASE}) reach, by their
  sources in the config.

setup-windows
  Sets up a Parallels Windows VM as a matrix host: Node.js, Chrome, Edge, Firefox and Playwright's
  run-server as a scheduled task. On another Windows machine, run windows/setup.ps1 there.

report
  --baseline/--candidate  two capture trees → one self-contained HTML (images embedded)
  --root                  a matrix: <root>/<column>/{baseline,candidate}, a column per browser or
                          device → one HTML with a tab per column, images next to it,
                          compared --jobs columns at once in worker threads (default here ${DEFAULT_JOBS})

Report options
  --out <file>               default pixel-matrix-report.html, or <root>/pixel-matrix-report.html
  --threshold <0…1>          pixelmatch's per-pixel colour threshold (${DEFAULT_REPORT_OPTIONS.threshold})
  --max-diff-ratio <0…1>     share of differing pixels a pair still passes with (${DEFAULT_REPORT_OPTIONS.maxDiffRatio})
  --crop-height <screen|px>  compare the first screen (default), the top N px, or 0: the full page
  --window-height <px>       a width-only shot's window height without a manifest (${DEFAULT_REPORT_OPTIONS.windowHeight})
  --max-panels <n>           pairs given a baseline | candidate | diff panel, CHANGED first (${DEFAULT_REPORT_OPTIONS.maxPanels})
  --panel-width <px>         panels' shown width (${DEFAULT_REPORT_OPTIONS.panelWidth})
  --panel-scale <n>          embedded resolution × shown width, 2 for hi-DPI (${DEFAULT_REPORT_OPTIONS.panelScale})
  --panel-max-height <px>    panels' height cap (${DEFAULT_REPORT_OPTIONS.panelMaxHeight})
  --panel-quality <1…100>    panels' JPEG quality: the main file-size dial (${DEFAULT_REPORT_OPTIONS.panelQuality})
  --thumb-width <px>         one-sided pairs' thumbnails (${DEFAULT_REPORT_OPTIONS.thumbWidth})
  --thumb-max-height <px>    (${DEFAULT_REPORT_OPTIONS.thumbMaxHeight})
  --lite                     leave PASS out: counted, not shown; cached PASS pairs aren't decoded
  --display-origin <url>     show the candidate's URLs on this origin
  --title <text>             (${DEFAULT_REPORT_OPTIONS.title})
  --baseline-label <text>    (${DEFAULT_REPORT_OPTIONS.baselineLabel})
  --candidate-label <text>   (${DEFAULT_REPORT_OPTIONS.candidateLabel})
  --fail-on <list|none>      categories that exit with 1 (changed,missing,failed)

  -h, --help                 this help
  -v, --version              the version
`;

export class UsageError extends Error {}

function readVersion(): string {
  try {
    const packageJson: unknown = JSON.parse(fs.readFileSync(packageFile('package.json'), 'utf8'));

    return hasVersion(packageJson) ? packageJson.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const OPTIONS = {
  // capture
  'config': { type: 'string' },
  'base-url': { type: 'string' },
  'only': { type: 'string' },
  'tag': { type: 'string' },
  'states': { type: 'string' },
  'sizes': { type: 'string' },
  'changed': { type: 'boolean' },
  'base': { type: 'string' },
  'add': { type: 'boolean' },
  'new': { type: 'boolean' },
  // matrix
  'baseline-url': { type: 'string' },
  'candidate-url': { type: 'string' },
  'browsers': { type: 'string' },
  'skip-baseline': { type: 'boolean' },
  'skip-candidate': { type: 'boolean' },
  'probe': { type: 'boolean' },
  // setup-windows
  'vm': { type: 'string' },
  'port': { type: 'string' },
  'allow-from': { type: 'string' },
  // report
  'baseline': { type: 'string' },
  'candidate': { type: 'string' },
  'root': { type: 'string' },
  'out': { type: 'string' },
  'threshold': { type: 'string' },
  'max-diff-ratio': { type: 'string' },
  'crop-height': { type: 'string' },
  'window-height': { type: 'string' },
  'max-panels': { type: 'string' },
  'panel-width': { type: 'string' },
  'panel-scale': { type: 'string' },
  'panel-max-height': { type: 'string' },
  'panel-quality': { type: 'string' },
  'thumb-width': { type: 'string' },
  'thumb-max-height': { type: 'string' },
  'display-origin': { type: 'string' },
  'title': { type: 'string' },
  'baseline-label': { type: 'string' },
  'candidate-label': { type: 'string' },
  'fail-on': { type: 'string' },
  'lite': { type: 'boolean' },
  'jobs': { type: 'string' },
  'help': { type: 'boolean', short: 'h' },
  'version': { type: 'boolean', short: 'v' },
} satisfies ParseArgsConfig['options'];

type Values = ReturnType<
  typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>
>['values'];

/** A number option within [min, max], or its default when not given. */
export function numberOption(
  values: Values,
  name: keyof Values,
  fallback: number,
  min: number,
  max = Infinity
): number {
  const raw = values[name];

  if (raw === undefined) {
    return fallback;
  }

  const value = Number(raw);

  if (
    typeof raw !== 'string' ||
    raw.trim() === '' ||
    !Number.isFinite(value) ||
    value < min ||
    value > max
  ) {
    throw new UsageError(
      `--${name} must be a number from ${min}${max === Infinity ? '' : ` to ${max}`}, got "${String(raw)}"`
    );
  }

  return value;
}

export function reportOptions(values: Values): Omit<ReportOptions, 'verdicts'> {
  const defaults = DEFAULT_REPORT_OPTIONS;
  const crop = values['crop-height'];
  let cropHeight: CompareOptions['cropHeight'] = defaults.cropHeight;

  if (crop !== undefined && crop !== 'screen') {
    cropHeight = Math.round(numberOption(values, 'crop-height', 0, 0));
  }

  return {
    ...defaults,
    threshold: numberOption(values, 'threshold', defaults.threshold, 0, 1),
    maxDiffRatio: numberOption(values, 'max-diff-ratio', defaults.maxDiffRatio, 0, 1),
    cropHeight,
    windowHeight: numberOption(values, 'window-height', defaults.windowHeight, 1),
    maxPanels: Math.floor(numberOption(values, 'max-panels', defaults.maxPanels, 0)),
    panelWidth: numberOption(values, 'panel-width', defaults.panelWidth, 1),
    panelScale: numberOption(values, 'panel-scale', defaults.panelScale, 0.1, 8),
    panelMaxHeight: numberOption(values, 'panel-max-height', defaults.panelMaxHeight, 1),
    panelQuality: numberOption(values, 'panel-quality', defaults.panelQuality, 1, 100),
    thumbWidth: numberOption(values, 'thumb-width', defaults.thumbWidth, 1),
    thumbMaxHeight: numberOption(values, 'thumb-max-height', defaults.thumbMaxHeight, 1),
    displayOrigin: values['display-origin'] ?? defaults.displayOrigin,
    title: values.title ?? defaults.title,
    baselineLabel: values['baseline-label'] ?? defaults.baselineLabel,
    candidateLabel: values['candidate-label'] ?? defaults.candidateLabel,
    lite: values.lite ?? false,
  };
}

export function failOn(value: string | undefined): Category[] {
  if (value === undefined) {
    return ['changed', 'missing', 'failed'];
  }

  if (value === 'none') {
    return [];
  }

  const categories = value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  const unknown = categories.filter((category) => !isCategory(category));

  if (unknown.length > 0) {
    throw new UsageError(
      `--fail-on takes ${CATEGORIES.join(', ')} or none, not ${unknown.join(', ')}`
    );
  }

  return categories.filter((category) => isCategory(category));
}

function printReport(result: ReportResult, failing: Category[]): number {
  const { totals } = result.summary;
  const sizeMb = (fs.statSync(result.htmlFile).size / 1024 / 1024).toFixed(1);

  console.log(
    `report: ${path.relative(process.cwd(), result.htmlFile)} (${sizeMb} MB), summary: ${path.relative(process.cwd(), result.jsonFile)}`
  );

  for (const column of result.summary.columns.filter((column) => column.column)) {
    console.log(
      `  ${column.column}: ${CATEGORIES.map((category) => `${category} ${column.totals[category]}`).join(', ')}`
    );
  }

  console.log(
    `total: ${CATEGORIES.map((category) => `${category} ${totals[category]}`).join(', ')}`
  );

  if (result.panelsOmitted > 0) {
    console.log(
      `panels: ${result.panelsGiven} shown, ${result.panelsOmitted} left out over --max-panels`
    );
  }

  return failing.some((category) => totals[category] > 0) ? 1 : 0;
}

async function runReport(values: Values): Promise<number> {
  const options = reportOptions(values);
  const failing = failOn(values['fail-on']);

  if (values.root) {
    const root = path.resolve(values.root);
    const htmlFile = path.resolve(
      values.out ??
        path.join(root, options.lite ? 'pixel-matrix-report-lite.html' : 'pixel-matrix-report.html')
    );
    const jobs = Math.floor(numberOption(values, 'jobs', DEFAULT_JOBS, 1));
    const result = await writeMatrixReport(root, htmlFile, {
      ...options,
      jobs,
      log: (message) => console.log(message),
    });

    return printReport(result, failing);
  }

  if (!values.baseline || !values.candidate) {
    throw new UsageError('report needs --baseline and --candidate, or --root');
  }

  const htmlFile = path.resolve(values.out ?? 'pixel-matrix-report.html');
  const result = writeReport(
    path.resolve(values.baseline),
    path.resolve(values.candidate),
    htmlFile,
    options
  );

  return printReport(result, failing);
}

function list(value: string | undefined): string[] | undefined {
  return value
    ?.split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

/** The pages --only names, each one the config has; undefined: every page */
function knownPages(config: CaptureConfig, only: string[] | undefined): string[] | undefined {
  if (!only) {
    return undefined;
  }

  if (only.length === 0) {
    throw new UsageError('--only names no page');
  }

  const ids = config.pages.map((page) => page.id);

  for (const id of only) {
    if (!ids.includes(id)) {
      throw new UsageError(`unknown page "${id}": the config has ${ids.join(', ')}`);
    }
  }

  return only;
}

/** --only narrowed to the pages with any of the tags; undefined: every page */
function withTags(
  config: CaptureConfig,
  only: string[] | undefined,
  tags: string[] | undefined
): string[] | undefined {
  if (!tags) {
    return only;
  }

  if (tags.length === 0) {
    throw new UsageError('--tag names no tag');
  }

  const tagged = pagesTagged(config.pages, tags);
  const ids = only ? tagged.filter((id) => only.includes(id)) : tagged;

  // every tag is a page's, so only --only can leave nothing
  if (ids.length === 0) {
    throw new UsageError(`none of --only ${only?.join(',')} is tagged ${tags.join(',')}`);
  }

  return ids;
}

/** --add or --new: what the run does to the shots at --out */
function treeMode(values: Values): { mode: TreeMode } {
  if (values.add && values.new) {
    throw new UsageError('--add and --new: pass one of them');
  }

  return { mode: values.new ? 'new' : 'add' };
}

/** The states and sizes to take; all of them when not given */
function statesAndSizes(values: Values): { states?: string[]; sizes?: string[] } {
  const states = list(values.states);
  const sizes = list(values.sizes);

  if (states?.length === 0) {
    throw new UsageError('--states names no state');
  }

  if (sizes?.length === 0) {
    throw new UsageError('--sizes names no size');
  }

  return { ...(states ? { states } : {}), ...(sizes ? { sizes } : {}) };
}

/**
 * The page ids to take: --only and --tag, narrowed to the pages --changed reaches. Null: --changed
 * found no page to take.
 */
export function selectPages(config: CaptureConfig, values: Values): string[] | undefined | null {
  const only = withTags(config, knownPages(config, list(values.only)), list(values.tag));

  if (!values.changed) {
    return only;
  }

  const base = values.base ?? DEFAULT_BASE;
  const affected = changedPages(config.pages, config.changed, base);

  if (affected.all) {
    console.log(`changed: ${affected.reason} is shared by every page`);

    return only;
  }

  const ids = affected.ids.filter((id) => !only || only.includes(id));

  if (ids.length === 0) {
    console.log(
      `changed: no page is reached by the ${affected.files.length} file(s) changed since ${base}`
    );

    return null;
  }

  console.log(`changed: ${ids.join(', ')}`);

  return ids;
}

async function runCapture(values: Values): Promise<number> {
  if (!values.out) {
    throw new UsageError('capture needs --out <dir>');
  }

  const configFile = findConfig(process.cwd(), values.config);
  const config = await loadConfig(configFile);
  const only = selectPages(config, values);

  if (only === null) {
    return 0;
  }

  const result = await capture(config, {
    outDir: path.resolve(values.out),
    ...(values['base-url'] ? { baseUrl: values['base-url'] } : {}),
    ...(only ? { only } : {}),
    ...statesAndSizes(values),
    ...treeMode(values),
    log: (message) => console.log(message),
  });

  console.log(
    `captured: ok ${result.totals.ok}, failed ${result.totals.failed}, skipped ${result.totals.skipped} → ${path.relative(process.cwd(), result.manifestFile)}`
  );

  return result.totals.failed + result.totals.skipped > 0 ? 1 : 0;
}

async function runMatrix(values: Values): Promise<number> {
  if (!values.out) {
    throw new UsageError('matrix needs --out <dir>');
  }

  if (values['skip-baseline'] && values['skip-candidate']) {
    throw new UsageError('--skip-baseline and --skip-candidate leave nothing to capture');
  }

  const config = await loadConfig(findConfig(process.cwd(), values.config));
  const sites = SITES.filter((site) => !values[`skip-${site}`]);
  const outDir = path.resolve(values.out);
  const options = {
    outDir,
    sites,
    ...(values['baseline-url'] ? { baselineUrl: values['baseline-url'] } : {}),
    ...(values['candidate-url'] ? { candidateUrl: values['candidate-url'] } : {}),
    ...(values.browsers ? { browsers: list(values.browsers)! } : {}),
    log: (message: string) => console.log(message),
  };

  if (values.probe) {
    const results = await probeMatrix(config, options);
    console.log(
      `probe: ${results.filter((result) => result.ok).length} of ${results.length} ok → ${path.relative(process.cwd(), path.join(outDir, 'probe'))}`
    );

    return results.every((result) => result.ok) ? 0 : 1;
  }

  const only = selectPages(config, values);

  if (only === null) {
    return 0;
  }

  const result = await captureMatrix(config, {
    ...options,
    ...(only ? { only } : {}),
    ...statesAndSizes(values),
    ...treeMode(values),
  });

  console.log('\nmatrix:');

  for (const run of result.runs) {
    console.log(
      `  ${run.browser} → ${run.site}: ${run.totals ? `ok ${run.totals.ok}, failed ${run.totals.failed}, skipped ${run.totals.skipped}` : `FAILED: ${run.error}`}`
    );
  }

  console.log(
    `summary: ${path.relative(process.cwd(), result.summaryFile)}; next: pixel-matrix report --root ${path.relative(process.cwd(), outDir) || '.'}`
  );

  return result.runs.every((run) => run.totals && run.totals.failed + run.totals.skipped === 0)
    ? 0
    : 1;
}

function runSetupWindows(values: Values): number {
  if (!values.vm) {
    throw new UsageError('setup-windows needs --vm <Parallels VM name>');
  }

  setupWindows({
    vm: values.vm,
    ...(values.port ? { port: numberOption(values, 'port', 3000, 1, 65_535) } : {}),
    ...(values['allow-from'] ? { allowFrom: list(values['allow-from'])! } : {}),
  });

  return 0;
}

export async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    options: OPTIONS,
    allowPositionals: true,
    strict: true,
  });
  const [command, ...extra] = positionals;

  if (values.version) {
    console.log(VERSION);

    return 0;
  }

  if (values.help || !command) {
    console.log(HELP);

    return command || values.help ? 0 : 2;
  }

  if (extra.length > 0) {
    throw new UsageError(`unexpected argument: ${extra.join(' ')}`);
  }

  switch (command) {
    case 'capture': {
      return runCapture(values);
    }

    case 'report': {
      return runReport(values);
    }

    case 'matrix': {
      return runMatrix(values);
    }

    case 'setup-windows': {
      return runSetupWindows(values);
    }

    default: {
      throw new UsageError(
        `unknown command "${command}": capture, matrix, report or setup-windows`
      );
    }
  }
}

// run as a command (an npm bin is a symlink to this file), not imported by a test
const isEntryPoint =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;

if (isEntryPoint) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    const usage =
      error instanceof UsageError ||
      (isRecord(error) &&
        typeof error.code === 'string' &&
        error.code.startsWith('ERR_PARSE_ARGS'));
    console.error(`pixel-matrix: ${toError(error).message}`);

    if (!usage && process.env.DEBUG) {
      console.error(error);
    }

    process.exitCode = 2;
  }
}
