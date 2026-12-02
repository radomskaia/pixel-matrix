// Pairs a baseline tree with a candidate tree shot by shot and classifies every pair:
// PASS (within the ratio gate), CHANGED, MISSING (on one side only) or FAILED (a capture problem
// or a file that won't decode). One bad shot never aborts the comparison.

import fs from 'node:fs';
import path from 'node:path';

import { toError } from '../shared/narrow.ts';
import {
  compareSizes,
  compareText,
  ERROR_TEXT_SUFFIX,
  FAILED_PNG_SUFFIX,
  type Manifest,
  manifestRecords,
  readManifest,
  shotBase,
  type ShotRecord,
  type Viewport,
  walkTree,
  widthOf,
} from '../shared/tree.ts';

import { cropTop, diffPair, embed, type EmbeddedImage, loadPng, type RgbaImage } from './image.ts';

export type Category = 'pass' | 'changed' | 'missing' | 'failed';

export const CATEGORIES: readonly Category[] = ['pass', 'changed', 'missing', 'failed'];

const CATEGORY_NAMES = new Set<string>(CATEGORIES);

export function isCategory(value: string): value is Category {
  return CATEGORY_NAMES.has(value);
}

export type Totals = Record<Category, number>;

/** What a pair's diff found: kept between runs, so an unchanged PASS isn't decoded again. */
export interface Verdict {
  ratio: number;
  sizeChanged: boolean;
  heightDelta: number;
}

/** Verdicts by verdictKey() */
export type VerdictCache = Record<string, Verdict>;

export interface CompareOptions {
  /** pixelmatch's per-pixel colour threshold, 0…1 */
  threshold: number;
  /** the share of differing pixels up to which a pair still passes, 0…1 */
  maxDiffRatio: number;
  /**
   * The rows both the diff and the images keep: 'screen' is each shot's first screen, a number
   * that many pixels, 0 the full page
   */
  cropHeight: 'screen' | number;
  /** the window height a width-only shot is taken to have, for 'screen', without a manifest */
  windowHeight: number;
  thumbWidth: number;
  thumbMaxHeight: number;
  /** the panels' shown width; the image data is embedded at panelWidth × panelScale */
  panelWidth: number;
  panelScale: number;
  panelMaxHeight: number;
  panelQuality: number;
  /** how many pairs get a baseline | candidate | diff panel, CHANGED first */
  maxPanels: number;
  /** the origin the candidate's URLs are shown with, instead of the one it was captured at */
  displayOrigin: string | null;
  /** leave the PASS pairs out: counted, not shown */
  lite: boolean;
  verdicts: VerdictCache;
}

export const DEFAULT_COMPARE_OPTIONS: Readonly<Omit<CompareOptions, 'verdicts'>> = {
  threshold: 0.1,
  maxDiffRatio: 0.02,
  cropHeight: 'screen',
  windowHeight: 900,
  thumbWidth: 512,
  thumbMaxHeight: 2600,
  panelWidth: 830,
  panelScale: 2,
  panelMaxHeight: 2800,
  panelQuality: 78,
  maxPanels: 200,
  displayOrigin: null,
  lite: false,
};

export type Thumb = EmbeddedImage | { error: string } | null;

export interface SideFailure {
  status: string;
  reason: string;
  errorText: string | null;
  failedPng: string | null;
}

export type Panel =
  { baseline: EmbeddedImage; candidate: EmbeddedImage; diff: EmbeddedImage } | { omitted: true };

export interface Entry {
  key: string;
  state: string;
  size: string;
  id: string;
  url: string | null;
  /** the candidate's URL when it differs from the baseline's */
  altUrl: string | null;
  viewport: Viewport | null;
  category: Category;
  ratio: number | null;
  sizeChanged: boolean;
  /** the candidate's full-page height minus the baseline's */
  heightDelta: number | null;
  baselinePath: string | null;
  candidatePath: string | null;
  /** a MISSING pair: the side it's missing on */
  missingSide: 'baseline' | 'candidate' | 'both' | null;
  failure: { baseline: SideFailure | null; candidate: SideFailure | null } | null;
  /** one-sided pairs show a thumbnail of what there is */
  baselineThumb: Thumb;
  candidateThumb: Thumb;
  panel: Panel | null;
  /** a compared pair's verdict and its cache key */
  verdict: (Verdict & { key: string }) | null;
}

export interface Comparison {
  entries: Entry[];
  totals: Totals;
  panelsGiven: number;
  panelsOmitted: number;
}

interface DecodedPair {
  baseline: RgbaImage;
  candidate: RgbaImage;
  diff: RgbaImage;
}

export function emptyTotals(): Totals {
  return { pass: 0, changed: 0, missing: 0, failed: 0 };
}

export function countCategories(entries: Entry[]): Totals {
  const totals = emptyTotals();

  for (const entry of entries) {
    totals[entry.category]++;
  }

  return totals;
}

export function sumTotals(list: Totals[]): Totals {
  const sum = emptyTotals();

  for (const totals of list) {
    for (const category of CATEGORIES) {
      sum[category] += totals[category];
    }
  }

  return sum;
}

/** Which side a pair lacks */
function missingSide(
  baselinePng: string | null,
  candidatePng: string | null
): Entry['missingSide'] {
  if (baselinePng) {
    return 'candidate';
  }

  return candidatePng ? 'baseline' : 'both';
}

/** A file's identity in the verdict cache: a recaptured shot is another file */
function fileId(file: string): string {
  const stat = fs.statSync(file);

  return `${file}:${stat.size}:${stat.mtimeMs}`;
}

/**
 * A pair's identity in the verdict cache: both files (path, size, modification time) and the
 * settings the diff depends on, so a recaptured shot or another threshold misses it.
 */
export function verdictKey(
  baselinePng: string,
  candidatePng: string,
  options: Pick<CompareOptions, 'threshold' | 'cropHeight' | 'windowHeight'>
): string {
  // the window height sets the first screen's rows when a shot's manifest has no viewport
  return [
    fileId(baselinePng),
    fileId(candidatePng),
    options.threshold,
    options.cropHeight,
    options.windowHeight,
  ].join('|');
}

/** The rows a shot keeps under `cropHeight`; 0 for the whole page. */
export function cropRows(
  image: { width: number },
  viewport: Viewport | null,
  options: Pick<CompareOptions, 'cropHeight'>
): number {
  if (options.cropHeight !== 'screen') {
    return Math.max(0, options.cropHeight);
  }

  // the image is the viewport times the device's pixel density: its width tells the scale
  return viewport ? Math.round((image.width * viewport.height) / viewport.width) : 0;
}

/** The URL shown for the candidate: on `origin` instead of the address it was captured at. */
export function displayUrl(url: string | null, origin: string | null): string | null {
  if (!url || !origin) {
    return url;
  }

  try {
    const parsed = new URL(url);

    return `${origin.replace(/\/$/, '')}${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return url;
  }
}

/**
 * Compares two screenshot trees. The entries come in a stable order (state as the manifests list
 * them, then id, then size widest first), so the same trees always give the same report.
 */
export function compareTrees(
  baselineDir: string,
  candidateDir: string,
  options: CompareOptions
): Comparison {
  const baselineManifest = readManifest(baselineDir);
  const candidateManifest = readManifest(candidateDir);
  const baselineRecords = manifestRecords(baselineManifest);
  const candidateRecords = manifestRecords(candidateManifest);
  const baselineFiles = walkTree(baselineDir);
  const candidateFiles = walkTree(candidateDir);

  const shots = new Map<string, { state: string; size: string; id: string }>();

  for (const source of [baselineFiles, candidateFiles, baselineRecords, candidateRecords]) {
    for (const [key, { state, size, id }] of source) {
      if (!shots.has(key)) {
        shots.set(key, { state, size, id });
      }
    }
  }

  const stateRank = stateOrder(baselineManifest, candidateManifest);
  const keys = [...shots.keys()].sort((firstKey, secondKey) => {
    const first = shots.get(firstKey)!;
    const second = shots.get(secondKey)!;

    return (
      stateRank(first.state) - stateRank(second.state) ||
      compareText(first.state, second.state) ||
      compareText(first.id, second.id) ||
      compareSizes(first.size, second.size)
    );
  });

  const decoded = new Map<string, DecodedPair>();
  const entries = keys.map((key) => {
    const { state, size, id } = shots.get(key)!;

    return compareShot(
      {
        key,
        state,
        size,
        id,
        baselineBase: shotBase(baselineDir, state, size, id),
        candidateBase: shotBase(candidateDir, state, size, id),
        baselinePng: baselineFiles.get(key)?.png ?? null,
        candidatePng: candidateFiles.get(key)?.png ?? null,
        baselineRecord: baselineRecords.get(key) ?? null,
        candidateRecord: candidateRecords.get(key) ?? null,
      },
      options,
      decoded
    );
  });

  const totals = countCategories(entries);
  const { panelsGiven, panelsOmitted } = attachPanels(entries, decoded, options);

  return { entries, totals, panelsGiven, panelsOmitted };
}

/** The states in the manifests' order, unknown ones after them. */
function stateOrder(...manifests: Array<Manifest | null>): (state: string) => number {
  const states = [...new Set(manifests.flatMap((manifest) => manifest?.states ?? []))];

  return (state) => {
    const index = states.indexOf(state);

    return index === -1 ? states.length : index;
  };
}

interface ShotPair {
  key: string;
  state: string;
  size: string;
  id: string;
  baselineBase: string;
  candidateBase: string;
  baselinePng: string | null;
  candidatePng: string | null;
  baselineRecord: ShotRecord | null;
  candidateRecord: ShotRecord | null;
}

function isCaptureProblem(record: ShotRecord | null): boolean {
  return record?.status === 'failed' || record?.status === 'skipped';
}

function describeFailure(record: ShotRecord, base: string): SideFailure {
  const errorText = `${base}${ERROR_TEXT_SUFFIX}`;
  const failedPng = `${base}${FAILED_PNG_SUFFIX}`;

  return {
    status: record.status,
    reason:
      record.status === 'skipped'
        ? (record.reason ?? 'skipped')
        : [record.step, record.error].filter(Boolean).join(': ') || 'failed',
    errorText: fs.existsSync(errorText) ? errorText : null,
    failedPng: fs.existsSync(failedPng) ? failedPng : null,
  };
}

/** The viewport a shot was taken in: its manifest's, else a width at the default window height. */
function viewportOf(pair: ShotPair, options: CompareOptions): Viewport | null {
  const recorded = pair.baselineRecord?.viewport ?? pair.candidateRecord?.viewport;

  if (recorded) {
    return recorded;
  }

  const width = widthOf(pair.size);

  return width === null ? null : { width, height: options.windowHeight };
}

function cropToScreen(
  image: RgbaImage,
  viewport: Viewport | null,
  options: CompareOptions
): RgbaImage {
  const rows = cropRows(image, viewport, options);

  return rows > 0 ? cropTop(image, rows).image : image;
}

/** A thumbnail of one side's PNG; an unreadable file becomes an error note, never a throw. */
function safeThumb(png: string | null, viewport: Viewport | null, options: CompareOptions): Thumb {
  if (!png) {
    return null;
  }

  try {
    return thumbOf(loadPng(png), viewport, options);
  } catch (error) {
    return { error: toError(error).message };
  }
}

function thumbOf(
  image: RgbaImage,
  viewport: Viewport | null,
  options: CompareOptions
): EmbeddedImage {
  return embed(cropToScreen(image, viewport, options), {
    width: options.thumbWidth,
    maxHeight: options.thumbMaxHeight,
    quality: 86,
  });
}

function compareShot(
  pair: ShotPair,
  options: CompareOptions,
  decoded: Map<string, DecodedPair>
): Entry {
  const viewport = viewportOf(pair, options);
  const candidateUrl = displayUrl(pair.candidateRecord?.url ?? null, options.displayOrigin);
  const baselineUrl = pair.baselineRecord?.url ?? null;

  const entry: Entry = {
    key: pair.key,
    state: pair.state,
    size: pair.size,
    id: pair.id,
    url: baselineUrl ?? candidateUrl,
    altUrl: baselineUrl && candidateUrl && baselineUrl !== candidateUrl ? candidateUrl : null,
    viewport,
    category: 'missing',
    ratio: null,
    sizeChanged: false,
    heightDelta: null,
    baselinePath: pair.baselinePng,
    candidatePath: pair.candidatePng,
    missingSide: null,
    failure: null,
    baselineThumb: null,
    candidateThumb: null,
    panel: null,
    verdict: null,
  };

  // 1. A capture problem on either side: its reason and artifacts, and a thumbnail of what there is
  if (isCaptureProblem(pair.baselineRecord) || isCaptureProblem(pair.candidateRecord)) {
    const baseline = isCaptureProblem(pair.baselineRecord)
      ? describeFailure(pair.baselineRecord!, pair.baselineBase)
      : null;
    const candidate = isCaptureProblem(pair.candidateRecord)
      ? describeFailure(pair.candidateRecord!, pair.candidateBase)
      : null;

    entry.category = 'failed';
    entry.failure = { baseline, candidate };
    entry.baselineThumb = safeThumb(
      pair.baselinePng ?? baseline?.failedPng ?? null,
      viewport,
      options
    );
    entry.candidateThumb = safeThumb(
      pair.candidatePng ?? candidate?.failedPng ?? null,
      viewport,
      options
    );

    return entry;
  }

  // 2. On one side only: added or removed
  if (!pair.baselinePng || !pair.candidatePng) {
    entry.category = 'missing';
    entry.missingSide = missingSide(pair.baselinePng, pair.candidatePng);
    entry.baselineThumb = safeThumb(pair.baselinePng, viewport, options);
    entry.candidateThumb = safeThumb(pair.candidatePng, viewport, options);

    return entry;
  }

  // 3. On both sides: the lite report shows no PASS, so a pair cached as one needs no decoding
  const cacheKey = verdictKey(pair.baselinePng, pair.candidatePng, options);
  const cached = options.verdicts[cacheKey];

  if (options.lite && cached && cached.ratio <= options.maxDiffRatio) {
    return { ...entry, ...cached, category: 'pass', verdict: { key: cacheKey, ...cached } };
  }

  let baseline: RgbaImage | null = null;
  let candidate: RgbaImage | null = null;

  try {
    baseline = loadPng(pair.baselinePng);
  } catch (error) {
    entry.baselineThumb = { error: toError(error).message };
  }

  try {
    candidate = loadPng(pair.candidatePng);
  } catch (error) {
    entry.candidateThumb = { error: toError(error).message };
  }

  if (!baseline || !candidate) {
    const decodeFailure = (file: string): SideFailure => ({
      status: 'decode-error',
      reason: `cannot decode ${shownPath(file)}`,
      errorText: null,
      failedPng: null,
    });

    entry.category = 'failed';
    entry.failure = {
      baseline: baseline ? null : decodeFailure(pair.baselinePng),
      candidate: candidate ? null : decodeFailure(pair.candidatePng),
    };
    entry.baselineThumb = baseline ? thumbOf(baseline, viewport, options) : entry.baselineThumb;
    entry.candidateThumb = candidate ? thumbOf(candidate, viewport, options) : entry.candidateThumb;

    return entry;
  }

  // Only the first screen is compared by default: below it one taller block shifts everything
  // after it, and the whole rest of a page would differ while looking the same. The full-page
  // height difference is still reported, taken before the crop.
  entry.heightDelta = candidate.height - baseline.height;
  baseline = cropToScreen(baseline, viewport, options);
  candidate = cropToScreen(candidate, viewport, options);

  const diff = diffPair(baseline, candidate, { threshold: options.threshold });

  entry.ratio = diff.ratio;
  entry.sizeChanged = diff.sizeChanged || entry.heightDelta !== 0;
  entry.category = diff.ratio <= options.maxDiffRatio ? 'pass' : 'changed';
  entry.verdict = {
    key: cacheKey,
    ratio: entry.ratio,
    sizeChanged: entry.sizeChanged,
    heightDelta: entry.heightDelta,
  };
  decoded.set(entry.key, { baseline, candidate, diff: diff.diffImage });

  return entry;
}

/**
 * Gives the compared pairs their baseline | candidate | diff panels under the `maxPanels` budget:
 * CHANGED first, then PASS (not in a lite report). Each pair's decoded images are let go as soon as
 * its panel is built.
 */
function attachPanels(
  entries: Entry[],
  decoded: Map<string, DecodedPair>,
  options: CompareOptions
): { panelsGiven: number; panelsOmitted: number } {
  const embedOptions = {
    width: Math.round(options.panelWidth * options.panelScale),
    maxHeight: Math.round(options.panelMaxHeight * options.panelScale),
    quality: options.panelQuality,
  };
  let panelsGiven = 0;
  let panelsOmitted = 0;

  for (const category of options.lite ? ['changed'] : ['changed', 'pass']) {
    for (const entry of entries) {
      const images = decoded.get(entry.key);

      if (entry.category !== category || !images) {
        continue;
      }

      if (panelsGiven < options.maxPanels) {
        entry.panel = {
          baseline: embed(images.baseline, embedOptions),
          candidate: embed(images.candidate, embedOptions),
          diff: embed(images.diff, embedOptions),
        };
        panelsGiven++;
      } else {
        entry.panel = { omitted: true };
        panelsOmitted++;
      }

      decoded.delete(entry.key);
    }
  }

  decoded.clear();

  return { panelsGiven, panelsOmitted };
}

/** A path as the report shows it: relative to the working directory, without the home folder. */
export function shownPath(file: string | null): string {
  return file ? path.relative(process.cwd(), file) || '.' : '—';
}
