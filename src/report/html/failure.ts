// Why a pair's capture failed, on each side that did, with the files it left.

import { type Entry, shownPath, type SideFailure } from '../../compare/compare.ts';

import type { HtmlOptions } from './options.ts';
import { type Html, html } from './template.ts';

function failureSide(label: string, failure: SideFailure | null): Html | false {
  if (!failure) {
    return false;
  }

  const artifacts: Html[] = [];

  if (failure.failedPng) {
    artifacts.push(html`<li><b>failed png:</b> <code>${shownPath(failure.failedPng)}</code></li>`);
  }

  if (failure.errorText) {
    artifacts.push(html`<li><b>error:</b> <code>${shownPath(failure.errorText)}</code></li>`);
  }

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

export function failureBlock(entry: Entry, options: HtmlOptions): Html | false {
  return (
    !!entry.failure &&
    html`
      <div class="failure">
        ${failureSide(options.baselineLabel, entry.failure.baseline)}${failureSide(options.candidateLabel, entry.failure.candidate)}
      </div>
    `
  );
}
