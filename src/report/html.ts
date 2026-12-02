// The HTML of the report: one page, no scripts beyond the matrix tabs, no external assets. A size
// section lists CHANGED, FAILED and MISSING pairs first, PASS folded below them.
//
// Markup is built with the `html` template tag, which escapes every value put into it unless the
// value is markup itself, so text from manifests and paths can never become markup.

import fs from 'node:fs';

import {
  type Category,
  CATEGORIES,
  type Comparison,
  emptyTotals,
  type CompareOptions,
  type Entry,
  type Panel,
  shownPath,
  type SideFailure,
  type Thumb,
  type Totals,
} from '../compare/compare.ts';
import type { EmbeddedImage } from '../compare/image.ts';
import { packageFile } from '../package-files.ts';
import { compareSizes } from '../shared/tree.ts';

export interface HtmlOptions extends CompareOptions {
  title: string;
  baselineLabel: string;
  candidateLabel: string;
}

export interface MatrixColumn {
  column: string;
  entries: Entry[];
  totals: Totals;
}

/** Shots up to this wide (phones, tablets) show their three panels side by side, a third each */
const NARROW_SHOT_WIDTH = 800;

const CATEGORY_LABELS: Record<Category, string> = {
  pass: 'PASS',
  changed: 'CHANGED',
  missing: 'MISSING',
  failed: 'FAILED',
};

/** The order of the cards in a size section; PASS goes last, folded */
const REVIEW_ORDER: Category[] = ['changed', 'failed', 'missing'];

/** The order of a matrix tab's counts: what needs a look first */
const TAB_ORDER: Category[] = ['changed', 'failed', 'missing', 'pass'];

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** Markup: what `html` returns, or trusted text marked with `raw()`. It goes into a template as is. */
export class Html {
  readonly value: string;

  constructor(value: string) {
    this.value = value;
  }

  toString(): string {
    return this.value;
  }
}

export type Interpolation =
  Html | string | number | boolean | null | undefined | readonly Interpolation[];

/** Trusted markup, put into a template unescaped: only for text this module writes itself. */
export function raw(value: string): Html {
  return new Html(value);
}

function interpolate(value: Interpolation): string {
  if (value instanceof Html) {
    return value.value;
  }

  if (Array.isArray(value)) {
    return value.map((item: Interpolation) => interpolate(item)).join('');
  }

  // `condition && html`…`` gives nothing when the condition is false
  if (value === null || value === undefined || value === false) {
    return '';
  }

  return escapeHtml(value);
}

/**
 * A template of markup: every value is escaped, except markup (`Html`) and lists of it. `null`,
 * `undefined` and `false` give nothing.
 */
export function html(strings: TemplateStringsArray, ...values: Interpolation[]): Html {
  let out = strings[0] ?? '';

  for (const [index, value] of values.entries()) {
    out += interpolate(value) + (strings[index + 1] ?? '');
  }

  return new Html(out);
}

export function countsLabel(totals: Totals): string {
  return CATEGORIES.map((category) => `${totals[category]} ${category}`).join(' / ');
}

function percent(ratio: number | null): string {
  return `${((ratio ?? 0) * 100).toFixed(2)}%`;
}

/** The size's caption: "1440px", or a device with its screen, "iphone-15 · 393×852". */
export function sizeCaption(size: string, entries: Entry[]): string {
  if (/^\d+$/.test(size)) {
    return `${size}px`;
  }

  const viewport = entries.find((entry) => entry.size === size && entry.viewport)?.viewport;

  return viewport ? `${size} · ${viewport.width}×${viewport.height}` : size;
}

function truncationNote(image: EmbeddedImage): Html | false {
  return (
    image.truncated &&
    html`
      <div class="trunc">
        top ${image.height}px of ${image.fullHeight}px shown, the full page is on disk
      </div>
    `
  );
}

function thumbCell(thumb: Thumb, label: string): Html {
  let inner: Html;

  if (!thumb) {
    inner = html`<div class="ph">(none)</div>`;
  } else if ('error' in thumb) {
    inner = html`<div class="ph">(image error)<br /><small>${thumb.error}</small></div>`;
  } else {
    inner = html`
      <img
        loading="lazy"
        src="${thumb.uri}"
        alt="${label}"
      />${truncationNote(thumb)}
    `;
  }

  return html`
    <figure class="thumb">
      <figcaption>${label}</figcaption>
      ${inner}
    </figure>
  `;
}

function pathsList(entry: Entry, options: HtmlOptions): Html {
  return html`
    <ul class="paths">
      <li><b>${options.baselineLabel}:</b> <code>${shownPath(entry.baselinePath)}</code></li>
      <li><b>${options.candidateLabel}:</b> <code>${shownPath(entry.candidatePath)}</code></li>
    </ul>
  `;
}

function panelCell(image: EmbeddedImage, label: string): Html {
  return html`
    <figure class="frcell">
      <figcaption>${label}</figcaption>
      <img
        loading="lazy"
        src="${image.uri}"
        alt="${label}"
      />${truncationNote(image)}
    </figure>
  `;
}

function panelBlock(entry: Entry, options: HtmlOptions): Html | false {
  const panel: Panel | null = entry.panel;

  if (!panel) {
    return false;
  }

  if ('omitted' in panel) {
    return html`
      <details class="fr">
        <summary>Panel left out (over the --max-panels budget)</summary>
        <p class="note">The files on disk:</p>
        ${pathsList(entry, options)}
      </details>
    `;
  }

  const narrow = entry.viewport ? entry.viewport.width <= NARROW_SHOT_WIDTH : false;

  // CHANGED panels open: they're what the report is for; PASS ones stay folded
  return html`
    <details
      class="fr"
      ${entry.category === 'changed' && raw(' open')}
    >
      <summary>
        ${options.baselineLabel} | ${options.candidateLabel} | diff ·
        ${percent(entry.ratio)}${entry.sizeChanged && ' · size changed'}
      </summary>
      <div class="frscroll${narrow && ' frscroll--fit'}">
        ${panelCell(panel.baseline, options.baselineLabel)}
        ${panelCell(panel.candidate, options.candidateLabel)} ${panelCell(panel.diff, 'diff')}
      </div>
      ${pathsList(entry, options)}
    </details>
  `;
}

function failureSide(label: string, failure: SideFailure | null): Html | false {
  if (!failure) {
    return false;
  }

  const artifacts = [
    failure.failedPng &&
      html`<li><b>failed png:</b> <code>${shownPath(failure.failedPng)}</code></li>`,
    failure.errorText && html`<li><b>error:</b> <code>${shownPath(failure.errorText)}</code></li>`,
  ].filter((item) => item instanceof Html);

  return html`
    <div class="failside">
      <b>${label}</b> — ${failure.status}: <span class="reason">${failure.reason}</span> ${
        artifacts.length > 0 &&
        html`
          <ul class="paths">
            ${artifacts}
          </ul>
        `
      }
    </div>
  `;
}

function failureBlock(entry: Entry, options: HtmlOptions): Html | false {
  return (
    !!entry.failure &&
    html`
      <div class="failure">
        ${failureSide(options.baselineLabel, entry.failure.baseline)}${failureSide(options.candidateLabel, entry.failure.candidate)}
      </div>
    `
  );
}

function cardNotes(entry: Entry, options: HtmlOptions): string[] {
  const notes: string[] = [];

  if (entry.category === 'changed') {
    notes.push(`diff ${percent(entry.ratio)}`);
  }

  if (entry.category === 'pass' && (entry.ratio ?? 0) > 0) {
    notes.push(`diff ${percent(entry.ratio)} within the gate`);
  }

  if (entry.category === 'missing') {
    notes.push(
      {
        baseline: `only in ${options.candidateLabel} (added)`,
        candidate: `only in ${options.baselineLabel} (removed)`,
        both: 'on neither side',
      }[entry.missingSide ?? 'both']
    );
  }

  if (entry.sizeChanged) {
    notes.push(
      entry.heightDelta
        ? `size changed · Δh ${entry.heightDelta > 0 ? '+' : ''}${entry.heightDelta}px`
        : 'size changed'
    );
  }

  return notes;
}

/**
 * A pair's card. `idPrefix` keeps the ids unique on a matrix page, where every column has the same
 * pairs.
 */
function card(entry: Entry, caption: string, idPrefix: string, options: HtmlOptions): Html {
  const notes = cardNotes(entry, options);
  const oneSided = entry.category === 'missing' || entry.category === 'failed';

  return html`
    <article
      class="card ${entry.category}"
      id="${idPrefix}${entry.key}"
    >
      <header>
        <span class="badge ${entry.category}">${CATEGORY_LABELS[entry.category]}</span>
        <span class="id">${entry.id}</span>
        <span class="tag">${entry.state}</span>
        <span class="tag">${caption}</span>
        ${
          entry.url &&
          html`
            <a
              class="url"
              href="${entry.url}"
              target="_blank"
              rel="noopener"
              >${entry.url}</a
            >
          `
        }
        ${entry.altUrl && html`<span class="alturl">(${options.candidateLabel}: ${entry.altUrl})</span>`}
        <span class="sub">${notes.length > 0 && ` · ${notes.join(' · ')}`}</span>
      </header>
      ${oneSided && html`<div class="thumbs">${thumbCell(entry.baselineThumb, options.baselineLabel)}${thumbCell(entry.candidateThumb, options.candidateLabel)}</div>`}
      ${failureBlock(entry, options)} ${panelBlock(entry, options)}
    </article>
  `;
}

function sizeSection(
  group: Entry[],
  caption: string,
  idPrefix: string,
  options: HtmlOptions
): Html {
  const totals = emptyTotals();

  for (const entry of group) {
    totals[entry.category]++;
  }

  const cards = (entries: Entry[]) =>
    entries.map((entry) => [card(entry, caption, idPrefix, options), raw('\n')]);
  const reviewed = REVIEW_ORDER.flatMap((category) =>
    group.filter((entry) => entry.category === category)
  );
  const passed = group.filter((entry) => entry.category === 'pass');
  let passList: Html | false = false;

  if (passed.length > 0 && options.lite) {
    passList = html`<p class="note">PASS — ${passed.length}, not listed in the lite report</p>`;
  } else if (passed.length > 0) {
    passList = html`
      <details class="passgroup">
        <summary>PASS — ${passed.length}</summary>
        ${cards(passed)}
      </details>
    `;
  }

  return html`
    <details
      class="wgroup"
      open
    >
      <summary>
        <span class="wtitle">${caption}</span><span class="wcounts">${countsLabel(totals)}</span>
      </summary>
      ${cards(reviewed)} ${passList}
    </details>
  `;
}

function sections(entries: Entry[], options: HtmlOptions, idPrefix = ''): Html {
  const groups = new Map<string, Entry[]>();

  for (const entry of entries) {
    const group = groups.get(entry.size);

    if (group) {
      group.push(entry);
    } else {
      groups.set(entry.size, [entry]);
    }
  }

  return html`${[...groups.keys()]
    .sort(compareSizes)
    .map((size) => [
      sizeSection(groups.get(size) ?? [], sizeCaption(size, entries), idPrefix, options),
      raw('\n'),
    ])}`;
}

/** A file of assets/ that the page inlines */
function asset(name: string): string {
  return fs.readFileSync(packageFile(`assets/${name}`), 'utf8');
}

/** The stylesheet, after the sizes it takes from the options */
function styles(options: HtmlOptions): Html {
  const sizes = `:root { --panel-max-height: ${options.panelMaxHeight}px; --panel-max-width: ${Math.max(320, options.panelWidth)}px; }`;

  return raw(`${sizes}\n${asset('report.css')}`);
}

function cropNote(cropHeight: HtmlOptions['cropHeight']): string {
  if (cropHeight === 'screen') {
    return 'the first screen';
  }

  return cropHeight > 0 ? `the top ${cropHeight}px` : 'the full page';
}

function settingsNote(options: HtmlOptions): Html {
  return html`
    Threshold <code>${options.threshold}</code>, PASS up to
    <code>${options.maxDiffRatio * 100}%</code> of pixels, compared over
    ${cropNote(options.cropHeight)}.
  `;
}

function page(title: string, body: Html, options: HtmlOptions): string {
  return html`
    <!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1"
        />
        <title>${title}</title>
        <style>
          ${styles(options)}
        </style>
      </head>
      <body>
        ${body}
      </body>
    </html>
  `.value;
}

/** One comparison as one self-contained page: every image is embedded. */
export function renderReport(
  comparison: Comparison,
  options: HtmlOptions & { baselineDir: string; candidateDir: string }
): string {
  const { entries, totals, panelsGiven, panelsOmitted } = comparison;
  const omittedNote =
    panelsOmitted > 0 &&
    html`
      , <code>${panelsOmitted}</code> left out over the
      <code>--max-panels ${options.maxPanels}</code> budget
    `;

  return page(
    `${options.title} — ${countsLabel(totals)}`,
    html`
      <h1>${options.title}</h1>
      <div class="summary">
        <div class="counts">${countsLabel(totals)}</div>
        <p>
          ${options.baselineLabel} <code>${shownPath(options.baselineDir)}</code> vs
          ${options.candidateLabel} <code>${shownPath(options.candidateDir)}</code>.
          ${settingsNote(options)} Panels: <code>${panelsGiven}</code>${omittedNote}.
        </p>
      </div>
      ${sections(entries, options)}
    `,
    options
  );
}

function tabCounts(totals: Totals): Html[] {
  return TAB_ORDER.map(
    (category, index) => html`${index > 0 && ' · '}<i class="${category}">${totals[category]}</i>`
  );
}

/** A matrix: a tab per column (a browser, a device), its images as files next to the page. */
export function renderMatrixReport(
  columns: MatrixColumn[],
  root: string,
  options: HtmlOptions
): string {
  const all = emptyTotals();

  for (const { totals } of columns) {
    for (const category of CATEGORIES) {
      all[category] += totals[category];
    }
  }

  // the pane's id is the column's name, so `report.html#firefox` opens that tab
  const tabs = columns.map(({ column, totals }, index) => {
    const first = index === 0;

    return html`
      <button
        type="button"
        role="tab"
        class="tab"
        id="tab-${column}"
        aria-controls="${column}"
        aria-selected="${String(first)}"
        tabindex="${first ? '0' : '-1'}"
      >
        <b>${column}</b><span class="tabcounts">${tabCounts(totals)}</span>
      </button>
    `;
  });

  const panes = columns.map(
    ({ column, entries, totals }, index) => html`
      <section
        class="column"
        role="tabpanel"
        id="${column}"
        aria-labelledby="tab-${column}"
        data-column="${column}"
        ${index > 0 && raw(' hidden')}
      >
        <div class="summary"><div class="counts">${column}: ${countsLabel(totals)}</div></div>
        ${sections(entries, options, `${column}/`)}
      </section>
    `
  );

  return page(
    `${options.title}${options.lite ? ' (lite)' : ''} — ${countsLabel(all)}`,
    html`
      <h1>${options.title}${options.lite && html` <small>(lite: PASS left out)</small>`}</h1>
      <div class="summary">
        <div class="counts">${countsLabel(all)}</div>
        <p>
          Matrix <code>${shownPath(root)}</code>: each tab compares a column's
          <code>baseline/</code> and <code>candidate/</code>. Tab counts: changed · failed · missing
          · pass. ${settingsNote(options)}
        </p>
      </div>
      <nav
        class="tabs"
        role="tablist"
      >
        ${tabs}
      </nav>
      ${panes}
      <script>
        ${raw(asset('matrix-tabs.js'))};
      </script>
    `,
    options
  );
}
