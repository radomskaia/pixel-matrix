// Numbers and captions as the page writes them.

import { CATEGORIES, type Entry, type Totals } from '../../compare/compare.ts';

import type { HtmlOptions } from './options.ts';
import { type Html, html } from './template.ts';

export function countsLabel(totals: Totals): string {
  return CATEGORIES.map((category) => `${totals[category]} ${category}`).join(' / ');
}

export function percent(ratio: number | null): string {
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

function cropNote(cropHeight: HtmlOptions['cropHeight']): string {
  if (cropHeight === 'screen') {
    return 'the first screen';
  }

  return cropHeight > 0 ? `the top ${cropHeight}px` : 'the full page';
}

/** A ratio as the percentage the user set: 0.07 is "7", not "7.000000000000001" */
function settingPercent(ratio: number): number {
  return Number((ratio * 100).toPrecision(12));
}

export function settingsNote(options: HtmlOptions): Html {
  return html`
    Threshold <code>${options.threshold}</code>, PASS up to
    <code>${settingPercent(options.maxDiffRatio)}%</code> of pixels, compared over
    ${cropNote(options.cropHeight)}.
  `;
}
