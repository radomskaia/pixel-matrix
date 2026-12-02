// The report's sections, one per size: CHANGED, FAILED and MISSING pairs first, PASS folded below.

import { type Category, countCategories, type Entry } from '../../compare/compare.ts';
import { compareSizes } from '../../shared/tree.ts';

import { card } from './card.ts';
import { countsLabel, sizeCaption } from './format.ts';
import type { HtmlOptions } from './options.ts';
import { type Html, html, raw } from './template.ts';

/** The order of the cards in a size section; PASS goes last, folded */
export const REVIEW_ORDER: Category[] = ['changed', 'failed', 'missing'];

function sizeSection(
  group: Entry[],
  caption: string,
  idPrefix: string,
  options: HtmlOptions
): Html {
  const totals = countCategories(group);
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

export function sections(entries: Entry[], options: HtmlOptions, idPrefix = ''): Html {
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
