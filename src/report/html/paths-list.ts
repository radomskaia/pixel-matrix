// Where a pair's files are on disk.

import { type Entry, shownPath } from '../../compare/compare.ts';

import type { HtmlOptions } from './options.ts';
import { type Html, html } from './template.ts';

export function pathsList(entry: Entry, options: HtmlOptions): Html {
  return html`
    <ul class="paths">
      <li><b>${options.baselineLabel}:</b> <code>${shownPath(entry.baselinePath)}</code></li>
      <li><b>${options.candidateLabel}:</b> <code>${shownPath(entry.candidatePath)}</code></li>
    </ul>
  `;
}
