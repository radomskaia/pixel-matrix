// A pair's card: its verdict, page, state and size, notes, and what there is to look at.

import type { Entry } from '../../compare/compare.ts';

import { failureBlock } from './failure.ts';
import { percent } from './format.ts';
import type { HtmlOptions } from './options.ts';
import { panelBlock } from './panel.ts';
import { type Html, html } from './template.ts';
import { thumbCell } from './thumb.ts';

function missingNote(entry: Entry, options: HtmlOptions): string {
  switch (entry.missingSide) {
    case 'baseline': {
      return `only in ${options.candidateLabel} (added)`;
    }

    case 'candidate': {
      return `only in ${options.baselineLabel} (removed)`;
    }

    default: {
      return 'on neither side';
    }
  }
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
    notes.push(missingNote(entry, options));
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
export function card(entry: Entry, caption: string, idPrefix: string, options: HtmlOptions): Html {
  const notes = cardNotes(entry, options);
  const oneSided = entry.category === 'missing' || entry.category === 'failed';

  return html`
    <article
      class="card ${entry.category}"
      id="${idPrefix}${entry.key}"
    >
      <header>
        <span class="badge ${entry.category}">${entry.category.toUpperCase()}</span>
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
