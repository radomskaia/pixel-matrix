// One side's image on its own, for a pair that has no panel: MISSING and FAILED.

import type { Thumb } from '../../compare/compare.ts';

import { figure, imageContent } from './figure.ts';
import { type Html, html } from './template.ts';

function thumbContent(thumb: Thumb, label: string): Html {
  if (!thumb) {
    return html`<div class="ph">(none)</div>`;
  }

  if ('error' in thumb) {
    return html`<div class="ph">(image error)<br /><small>${thumb.error}</small></div>`;
  }

  return imageContent(thumb, label);
}

export function thumbCell(thumb: Thumb, label: string): Html {
  return figure('thumb', label, thumbContent(thumb, label));
}
