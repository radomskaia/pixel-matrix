// The HTML of the report: one page, no scripts beyond the matrix tabs, no external assets. A size
// section lists CHANGED, FAILED and MISSING pairs first, PASS folded below them.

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
} from './compare.ts';
import type { EmbeddedImage } from './image.ts';
import { compareSizes } from './tree.ts';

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

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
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

function truncationNote(image: EmbeddedImage): string {
  return image.truncated
    ? `<div class="trunc">top ${escapeHtml(image.height)}px of ${escapeHtml(image.fullHeight)}px shown, the full page is on disk</div>`
    : '';
}

function thumbCell(thumb: Thumb, label: string): string {
  let inner: string;

  if (!thumb) {
    inner = '<div class="ph">(none)</div>';
  } else if ('error' in thumb) {
    inner = `<div class="ph">(image error)<br><small>${escapeHtml(thumb.error)}</small></div>`;
  } else {
    inner = `<img loading="lazy" src="${thumb.uri}" alt="${escapeHtml(label)}">${truncationNote(thumb)}`;
  }

  return `<figure class="thumb"><figcaption>${escapeHtml(label)}</figcaption>${inner}</figure>`;
}

function pathsList(entry: Entry, options: HtmlOptions): string {
  return `<ul class="paths">
      <li><b>${escapeHtml(options.baselineLabel)}:</b> <code>${escapeHtml(shownPath(entry.baselinePath))}</code></li>
      <li><b>${escapeHtml(options.candidateLabel)}:</b> <code>${escapeHtml(shownPath(entry.candidatePath))}</code></li>
    </ul>`;
}

function panelBlock(entry: Entry, options: HtmlOptions): string {
  const panel: Panel | null = entry.panel;

  if (!panel) {
    return '';
  }

  if ('omitted' in panel) {
    return `<details class="fr"><summary>Panel left out (over the --max-panels budget)</summary>
      <p class="note">The files on disk:</p>${pathsList(entry, options)}</details>`;
  }

  const cell = (image: EmbeddedImage, label: string) =>
    `<figure class="frcell"><figcaption>${escapeHtml(label)}</figcaption><img loading="lazy" src="${image.uri}" alt="${escapeHtml(label)}">${truncationNote(image)}</figure>`;
  const narrow = entry.viewport ? entry.viewport.width <= NARROW_SHOT_WIDTH : false;

  // CHANGED panels open: they're what the report is for; PASS ones stay folded
  return `<details class="fr"${entry.category === 'changed' ? ' open' : ''}>
    <summary>${escapeHtml(options.baselineLabel)} | ${escapeHtml(options.candidateLabel)} | diff · ${percent(entry.ratio)}${entry.sizeChanged ? ' · size changed' : ''}</summary>
    <div class="frscroll${narrow ? ' frscroll--fit' : ''}">
      ${cell(panel.baseline, options.baselineLabel)}
      ${cell(panel.candidate, options.candidateLabel)}
      ${cell(panel.diff, 'diff')}
    </div>
    ${pathsList(entry, options)}
  </details>`;
}

function failureSide(label: string, failure: SideFailure | null): string {
  if (!failure) {
    return '';
  }

  const artifacts = [
    failure.failedPng
      ? `<li><b>failed png:</b> <code>${escapeHtml(shownPath(failure.failedPng))}</code></li>`
      : '',
    failure.errorText
      ? `<li><b>error:</b> <code>${escapeHtml(shownPath(failure.errorText))}</code></li>`
      : '',
  ].join('');

  return `<div class="failside"><b>${escapeHtml(label)}</b> — ${escapeHtml(failure.status)}: <span class="reason">${escapeHtml(failure.reason)}</span>
      ${artifacts ? `<ul class="paths">${artifacts}</ul>` : ''}</div>`;
}

function failureBlock(entry: Entry, options: HtmlOptions): string {
  if (!entry.failure) {
    return '';
  }

  return `<div class="failure">${failureSide(options.baselineLabel, entry.failure.baseline)}${failureSide(options.candidateLabel, entry.failure.candidate)}</div>`;
}

/**
 * A pair's card. `idPrefix` keeps the ids unique on a matrix page, where every column has the same
 * pairs.
 */
function card(entry: Entry, entries: Entry[], options: HtmlOptions, idPrefix: string): string {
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

  const oneSided = entry.category === 'missing' || entry.category === 'failed';

  return `<article class="card ${entry.category}" id="${escapeHtml(idPrefix + entry.key)}">
    <header>
      <span class="badge ${entry.category}">${CATEGORY_LABELS[entry.category]}</span>
      <span class="id">${escapeHtml(entry.id)}</span>
      <span class="tag">${escapeHtml(entry.state)}</span>
      <span class="tag">${escapeHtml(sizeCaption(entry.size, entries))}</span>
      ${entry.url ? `<a class="url" href="${escapeHtml(entry.url)}" target="_blank" rel="noopener">${escapeHtml(entry.url)}</a>` : ''}
      ${entry.altUrl ? `<span class="alturl">(${escapeHtml(options.candidateLabel)}: ${escapeHtml(entry.altUrl)})</span>` : ''}
      <span class="sub">${notes.length > 0 ? ` · ${notes.map((note) => escapeHtml(note)).join(' · ')}` : ''}</span>
    </header>
    ${oneSided ? `<div class="thumbs">${thumbCell(entry.baselineThumb, options.baselineLabel)}${thumbCell(entry.candidateThumb, options.candidateLabel)}</div>` : ''}
    ${failureBlock(entry, options)}
    ${panelBlock(entry, options)}
  </article>`;
}

function sizeSection(
  size: string,
  entries: Entry[],
  options: HtmlOptions,
  idPrefix: string
): string {
  const group = entries.filter((entry) => entry.size === size);
  const totals = emptyTotals();

  for (const entry of group) {
    totals[entry.category]++;
  }

  const reviewCards = REVIEW_ORDER.flatMap((category) =>
    group.filter((entry) => entry.category === category)
  )
    .map((entry) => card(entry, entries, options, idPrefix))
    .join('\n');

  const passed = group.filter((entry) => entry.category === 'pass');
  let passList = '';

  if (passed.length > 0 && options.lite) {
    passList = `<p class="note">PASS — ${passed.length}, not listed in the lite report</p>`;
  } else if (passed.length > 0) {
    passList = `<details class="passgroup"><summary>PASS — ${passed.length}</summary>
      ${passed.map((entry) => card(entry, entries, options, idPrefix)).join('\n')}
    </details>`;
  }

  return `<details class="wgroup" open>
    <summary><span class="wtitle">${escapeHtml(sizeCaption(size, entries))}</span><span class="wcounts">${escapeHtml(countsLabel(totals))}</span></summary>
    ${reviewCards}
    ${passList}
  </details>`;
}

function sections(entries: Entry[], options: HtmlOptions, idPrefix = ''): string {
  return [...new Set(entries.map((entry) => entry.size))]
    .sort(compareSizes)
    .map((size) => sizeSection(size, entries, options, idPrefix))
    .join('\n');
}

/** A file of assets/ that the page inlines; src/ and dist/ are both one level down */
function asset(name: string): string {
  return fs.readFileSync(new URL(`../assets/${name}`, import.meta.url), 'utf8');
}

/** The stylesheet, after the sizes it takes from the options */
function styles(options: HtmlOptions): string {
  const sizes = `:root { --panel-max-height: ${options.panelMaxHeight}px; --panel-max-width: ${Math.max(320, options.panelWidth)}px; }`;

  return `${sizes}\n${asset('report.css')}`;
}

function cropNote(cropHeight: HtmlOptions['cropHeight']): string {
  if (cropHeight === 'screen') {
    return 'the first screen';
  }

  return cropHeight > 0 ? `the top ${cropHeight}px` : 'the full page';
}

function settingsNote(options: HtmlOptions): string {
  const crop = cropNote(options.cropHeight);

  return `Threshold <code>${escapeHtml(options.threshold)}</code>, PASS up to <code>${escapeHtml(options.maxDiffRatio * 100)}%</code> of pixels, compared over ${crop}.`;
}

function page(title: string, body: string, options: HtmlOptions): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${styles(options)}</style>
</head>
<body>
${body}
</body>
</html>
`;
}

/** One comparison as one self-contained page: every image is embedded. */
export function renderReport(
  comparison: Comparison,
  options: HtmlOptions & { baselineDir: string; candidateDir: string }
): string {
  const { entries, totals, panelsGiven, panelsOmitted } = comparison;
  const omittedNote =
    panelsOmitted > 0
      ? `, <code>${panelsOmitted}</code> left out over the <code>--max-panels ${escapeHtml(options.maxPanels)}</code> budget`
      : '';

  return page(
    `${options.title} — ${countsLabel(totals)}`,
    `
  <h1>${escapeHtml(options.title)}</h1>
  <div class="summary">
    <div class="counts">${escapeHtml(countsLabel(totals))}</div>
    <p>${escapeHtml(options.baselineLabel)} <code>${escapeHtml(shownPath(options.baselineDir))}</code>
      vs ${escapeHtml(options.candidateLabel)} <code>${escapeHtml(shownPath(options.candidateDir))}</code>.
      ${settingsNote(options)} Panels: <code>${panelsGiven}</code>${omittedNote}.</p>
  </div>
  ${sections(entries, options)}`,
    options
  );
}

function tabCounts(totals: Totals): string {
  return (['changed', 'failed', 'missing', 'pass'] as const)
    .map((category) => `<i class="${category}">${totals[category]}</i>`)
    .join(' · ');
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
  const tabs = columns
    .map(({ column, totals }, index) => {
      const first = index === 0;

      return `<button type="button" role="tab" class="tab" id="tab-${escapeHtml(column)}" aria-controls="${escapeHtml(column)}" aria-selected="${first}" tabindex="${first ? 0 : -1}">
      <b>${escapeHtml(column)}</b><span class="tabcounts">${tabCounts(totals)}</span>
    </button>`;
    })
    .join('\n');

  const panes = columns
    .map(
      ({ column, entries, totals }, index) =>
        `<section class="column" role="tabpanel" id="${escapeHtml(column)}" aria-labelledby="tab-${escapeHtml(column)}" data-column="${escapeHtml(column)}"${index === 0 ? '' : ' hidden'}>
      <div class="summary"><div class="counts">${escapeHtml(column)}: ${escapeHtml(countsLabel(totals))}</div></div>
      ${sections(entries, options, `${column}/`)}
    </section>`
    )
    .join('\n');

  return page(
    `${options.title}${options.lite ? ' (lite)' : ''} — ${countsLabel(all)}`,
    `
  <h1>${escapeHtml(options.title)}${options.lite ? ' <small>(lite: PASS left out)</small>' : ''}</h1>
  <div class="summary">
    <div class="counts">${escapeHtml(countsLabel(all))}</div>
    <p>Matrix <code>${escapeHtml(shownPath(root))}</code>: each tab compares a column's
      <code>baseline/</code> and <code>candidate/</code>. Tab counts: changed · failed · missing · pass.
      ${settingsNote(options)}</p>
  </div>
  <nav class="tabs" role="tablist">${tabs}</nav>
  ${panes}
<script>${asset('matrix-tabs.js')}</script>`,
    options
  );
}
