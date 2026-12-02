// A comparison of two trees as one self-contained page: every image is embedded.

import { type Comparison, shownPath } from '../../compare/compare.ts';

import { countsLabel, settingsNote } from './format.ts';
import type { HtmlOptions } from './options.ts';
import { page } from './page.ts';
import { sections } from './size-section.ts';
import { html } from './template.ts';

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
