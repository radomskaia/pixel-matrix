// The baseline | candidate | diff panel of a pair; CHANGED ones open.

import type { Entry } from '../../compare/compare.ts';
import type { EmbeddedImage } from '../../compare/image.ts';

import { figure, imageContent } from './figure.ts';
import { percent } from './format.ts';
import type { HtmlOptions } from './options.ts';
import { pathsList } from './paths-list.ts';
import { type Html, html, raw } from './template.ts';

/** Shots up to this wide (phones, tablets) show their three panels side by side, a third each */
const NARROW_SHOT_WIDTH = 800;

function panelCell(image: EmbeddedImage, label: string): Html {
  return figure('frcell', label, imageContent(image, label));
}

export function panelBlock(entry: Entry, options: HtmlOptions): Html | false {
  const { panel } = entry;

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
