// Builds the reports. A pair of trees becomes one self-contained HTML with every image embedded.
// A matrix (`<root>/<column>/{baseline,candidate}`, a column per browser or device) is compared a
// column per worker thread and becomes one HTML with a tab per column, its images files next to it,
// plus a JSON summary for scripts and CI.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

import {
  CACHE_NAME,
  cacheSlice,
  collectVerdicts,
  readVerdictCache,
  writeVerdictCache,
} from '../compare/cache.ts';
import {
  CATEGORIES,
  compareTrees,
  type Comparison,
  type CompareOptions,
  DEFAULT_COMPARE_OPTIONS,
  emptyTotals,
  type Entry,
  type Totals,
} from '../compare/compare.ts';
import type { EmbeddedImage } from '../compare/image.ts';
import { runPool } from '../shared/pool.ts';
import { treeBytes } from '../shared/tree.ts';

import { type HtmlOptions, type MatrixColumn, renderMatrixReport, renderReport } from './html.ts';

export const BASELINE_DIR = 'baseline';
export const CANDIDATE_DIR = 'candidate';

/** Comparing a column peaks at about this much memory: full-page PNGs decoded */
const COLUMN_MEMORY_BYTES = 2 * 1024 ** 3;

/** Columns compared at once by default: bounded by the cores and by the memory */
export const DEFAULT_JOBS = Math.max(
  1,
  Math.min(os.availableParallelism() - 1, Math.floor((os.totalmem() * 0.6) / COLUMN_MEMORY_BYTES))
);

export type ReportOptions = HtmlOptions;

export const DEFAULT_REPORT_OPTIONS: Readonly<Omit<ReportOptions, 'verdicts'>> = {
  ...DEFAULT_COMPARE_OPTIONS,
  title: 'Visual diff',
  baselineLabel: 'baseline',
  candidateLabel: 'candidate',
};

export interface ShotSummary {
  state: string;
  size: string;
  id: string;
  url: string | null;
  category: Entry['category'];
  diffRatio: number | null;
  heightDelta: number | null;
  missingSide: Entry['missingSide'];
  reason: string | null;
  images: { baseline: string | null; candidate: string | null; diff: string | null };
}

/** The machine-readable side of a report: worst first, for a CI step or a script. */
export interface ReportSummary {
  totals: Totals;
  maxDiffRatio: number;
  cropHeight: CompareOptions['cropHeight'];
  columns: Array<{ column: string; totals: Totals; shots: ShotSummary[] }>;
}

export interface ReportResult {
  htmlFile: string;
  jsonFile: string;
  summary: ReportSummary;
  panelsGiven: number;
  panelsOmitted: number;
}

const SEVERITY: Record<Entry['category'], number> = { failed: 3, missing: 2, changed: 1, pass: 0 };

function imageUri(image: EmbeddedImage | { error: string } | null | undefined): string | null {
  return image && 'uri' in image ? image.uri : null;
}

function summarizeEntries(entries: Entry[]): ShotSummary[] {
  return entries
    .map((entry): ShotSummary => {
      const panel = entry.panel && !('omitted' in entry.panel) ? entry.panel : null;
      const failure = entry.failure
        ? [entry.failure.baseline, entry.failure.candidate]
            .filter((side) => side !== null)
            .map((side) => `${side.status}: ${side.reason}`)
            .join(' | ')
        : null;

      return {
        state: entry.state,
        size: entry.size,
        id: entry.id,
        url: entry.url,
        category: entry.category,
        diffRatio: entry.ratio,
        heightDelta: entry.heightDelta,
        missingSide: entry.missingSide,
        reason: failure,
        // a single report embeds its images: only the matrix's are files worth listing
        images: panel
          ? {
              baseline: linkOnly(panel.baseline.uri),
              candidate: linkOnly(panel.candidate.uri),
              diff: linkOnly(panel.diff.uri),
            }
          : {
              baseline: linkOnly(imageUri(entry.baselineThumb)),
              candidate: linkOnly(imageUri(entry.candidateThumb)),
              diff: null,
            },
      };
    })
    .sort(
      (first, second) =>
        SEVERITY[second.category] - SEVERITY[first.category] ||
        (second.diffRatio ?? 0) - (first.diffRatio ?? 0)
    );
}

function linkOnly(uri: string | null): string | null {
  return uri && !uri.startsWith('data:') ? uri : null;
}

function summarize(columns: MatrixColumn[], options: ReportOptions): ReportSummary {
  const totals = emptyTotals();

  for (const column of columns) {
    for (const category of CATEGORIES) {
      totals[category] += column.totals[category];
    }
  }

  return {
    totals,
    maxDiffRatio: options.maxDiffRatio,
    cropHeight: options.cropHeight,
    columns: columns.map(({ column, entries, totals: columnTotals }) => ({
      column,
      totals: columnTotals,
      shots: summarizeEntries(entries),
    })),
  };
}

function jsonFileFor(htmlFile: string): string {
  return htmlFile.replace(/\.html?$/i, '') + '.json';
}

/**
 * Compares a baseline tree with a candidate tree into one self-contained HTML, a JSON summary next
 * to it, and the verdict cache in the candidate tree.
 */
export function writeReport(
  baselineDir: string,
  candidateDir: string,
  htmlFile: string,
  options: Omit<ReportOptions, 'verdicts'>
): ReportResult {
  for (const [label, dir] of [
    ['baseline', baselineDir],
    ['candidate', candidateDir],
  ] as const) {
    if (!fs.existsSync(dir)) {
      throw new Error(`${label} folder not found: ${dir}`);
    }
  }

  const cacheFile = path.join(candidateDir, CACHE_NAME);
  const reportOptions: ReportOptions = { ...options, verdicts: readVerdictCache(cacheFile) };
  const comparison = compareTrees(baselineDir, candidateDir, reportOptions);

  writeVerdictCache(cacheFile, collectVerdicts(comparison.entries));
  fs.mkdirSync(path.dirname(htmlFile), { recursive: true });
  fs.writeFileSync(
    htmlFile,
    renderReport(comparison, { ...reportOptions, baselineDir, candidateDir })
  );

  const summary = summarize(
    [{ column: '', entries: comparison.entries, totals: comparison.totals }],
    reportOptions
  );
  const jsonFile = jsonFileFor(htmlFile);
  fs.writeFileSync(jsonFile, JSON.stringify(summary, null, 2));

  return {
    htmlFile,
    jsonFile,
    summary,
    panelsGiven: comparison.panelsGiven,
    panelsOmitted: comparison.panelsOmitted,
  };
}

/**
 * Writes the embedded images of a column's entries to files under `assetsDir` and points the
 * entries at them, so a whole matrix stays one light page.
 */
export function externalizeImages(entries: Entry[], assetsDir: string, assetsHref: string): void {
  fs.mkdirSync(assetsDir, { recursive: true });
  let index = 0;

  const write = (image: EmbeddedImage | { error: string } | null) => {
    if (!image || !('uri' in image) || !image.uri.startsWith('data:')) {
      return;
    }

    const file = `${String(index++).padStart(4, '0')}.jpg`;
    fs.writeFileSync(
      path.join(assetsDir, file),
      Buffer.from(image.uri.slice(image.uri.indexOf(',') + 1), 'base64')
    );
    image.uri = `${assetsHref}/${file}`;
  };

  for (const entry of entries) {
    write(entry.baselineThumb);
    write(entry.candidateThumb);

    if (entry.panel && !('omitted' in entry.panel)) {
      write(entry.panel.baseline);
      write(entry.panel.candidate);
      write(entry.panel.diff);
    }
  }
}

export interface ColumnTask {
  root: string;
  column: string;
  assetsRoot: string;
  assetsName: string;
  options: ReportOptions;
}

/** One matrix column, compared and its images written out: a worker's whole job. */
export function reportColumn({
  root,
  column,
  assetsRoot,
  assetsName,
  options,
}: ColumnTask): MatrixColumn {
  const comparison: Comparison = compareTrees(
    path.join(root, column, BASELINE_DIR),
    path.join(root, column, CANDIDATE_DIR),
    options
  );
  externalizeImages(
    comparison.entries,
    path.join(assetsRoot, column),
    `${encodeURIComponent(assetsName)}/${encodeURIComponent(column)}`
  );

  return { column, entries: comparison.entries, totals: comparison.totals };
}

/** The worker module next to this one: `.ts` when running from the sources, `.js` once built. */
function workerUrl(): URL {
  return new URL(import.meta.url.endsWith('.ts') ? './worker.ts' : './worker.js', import.meta.url);
}

function reportColumnInWorker(task: ColumnTask): Promise<MatrixColumn> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerUrl(), { workerData: task });

    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once(
      'exit',
      (code) =>
        code === 0 ||
        reject(new Error(`the worker for column "${task.column}" exited with ${code}`))
    );
  });
}

/** The columns of a matrix root: its folders holding both a baseline and a candidate tree. */
export function matrixColumns(root: string): string[] {
  if (!fs.existsSync(root)) {
    return [];
  }

  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        fs.existsSync(path.join(root, entry.name, BASELINE_DIR)) &&
        fs.existsSync(path.join(root, entry.name, CANDIDATE_DIR))
    )
    .map((entry) => entry.name)
    .sort();
}

export interface MatrixReportOptions extends Omit<ReportOptions, 'verdicts'> {
  /** columns compared at once; 1 compares them in this thread */
  jobs: number;
  log?: (message: string) => void;
}

/**
 * Compares every column of a matrix root, `jobs` at once in worker threads, into one HTML with a
 * tab per column. Its images go to `<report>-assets/`, its summary to `<report>.json`, the verdict
 * cache to the root.
 */
export async function writeMatrixReport(
  root: string,
  htmlFile: string,
  { jobs, log = () => {}, ...options }: MatrixReportOptions
): Promise<ReportResult> {
  const columnNames = matrixColumns(root);

  if (columnNames.length === 0) {
    throw new Error(`no <column>/{${BASELINE_DIR},${CANDIDATE_DIR}} folders under ${root}`);
  }

  const assetsName = `${path.basename(htmlFile).replace(/\.html?$/i, '')}-assets`;
  const assetsRoot = path.join(path.dirname(htmlFile), assetsName);
  const cacheFile = path.join(root, CACHE_NAME);
  const verdicts = readVerdictCache(cacheFile);

  fs.rmSync(assetsRoot, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(htmlFile), { recursive: true });

  const tasks = columnNames.map((column) => ({
    input: {
      root,
      column,
      assetsRoot,
      assetsName,
      // a worker gets only its own column's verdicts: the message stays small
      options: { ...options, verdicts: cacheSlice(verdicts, path.join(root, column) + path.sep) },
    },
    weight: treeBytes(path.join(root, column)),
  }));

  const columns = await runPool(tasks, jobs, async (task) => {
    log(`comparing ${task.column}`);

    return jobs > 1 ? reportColumnInWorker(task) : reportColumn(task);
  });

  writeVerdictCache(cacheFile, collectVerdicts(columns.flatMap((column) => column.entries)));

  const reportOptions: ReportOptions = { ...options, verdicts: {} };
  fs.writeFileSync(htmlFile, renderMatrixReport(columns, root, reportOptions));

  const summary = summarize(columns, reportOptions);
  const jsonFile = jsonFileFor(htmlFile);
  fs.writeFileSync(jsonFile, JSON.stringify(summary, null, 2));

  const panels = columns
    .flatMap((column) => column.entries)
    .map((entry) => entry.panel)
    .filter((panel) => panel !== null);

  return {
    htmlFile,
    jsonFile,
    summary,
    panelsGiven: panels.filter((panel) => !('omitted' in panel)).length,
    panelsOmitted: panels.filter((panel) => 'omitted' in panel).length,
  };
}
