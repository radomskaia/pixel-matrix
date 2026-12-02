// A matrix as one page: a tab per column (a browser, a device), its images as files next to it.

import {
  type Category,
  type Entry,
  shownPath,
  sumTotals,
  type Totals,
} from '../../compare/compare.ts';

import { asset } from './asset.ts';
import { countsLabel, settingsNote } from './format.ts';
import type { HtmlOptions } from './options.ts';
import { page } from './page.ts';
import { REVIEW_ORDER, sections } from './size-section.ts';
import { type Html, html, raw } from './template.ts';

export interface MatrixColumn {
  column: string;
  entries: Entry[];
  totals: Totals;
}

/** The order of a matrix tab's counts: what needs a look first */
const TAB_ORDER: Category[] = [...REVIEW_ORDER, 'pass'];

function tabCounts(totals: Totals): Html[] {
  return TAB_ORDER.map(
    (category, index) => html`${index > 0 && ' · '}<i class="${category}">${totals[category]}</i>`
  );
}

export function renderMatrixReport(
  columns: MatrixColumn[],
  root: string,
  options: HtmlOptions
): string {
  const all = sumTotals(columns.map((column) => column.totals));
  const script = raw(`<script>${asset('matrix-tabs.js')}</script>`);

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
          <code>baseline/</code> and <code>candidate/</code>. Tab counts: ${TAB_ORDER.join(' · ')}.
          ${settingsNote(options)}
        </p>
      </div>
      <nav
        class="tabs"
        role="tablist"
      >
        ${tabs}
      </nav>
      ${panes} ${script}
    `,
    options
  );
}
