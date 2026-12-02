// The page around a report: head, stylesheet, body. No external assets: what the page needs from
// assets/ is inlined.

import { asset } from './asset.ts';
import type { HtmlOptions } from './options.ts';
import { type Html, html, raw } from './template.ts';

/** A panel is never squeezed below the width of the narrowest phone screen */
const MIN_PANEL_WIDTH = 320;

/** The stylesheet, after the sizes it takes from the options */
function styles(options: HtmlOptions): Html {
  const sizes = `:root { --panel-max-height: ${options.panelMaxHeight}px; --panel-max-width: ${Math.max(MIN_PANEL_WIDTH, options.panelWidth)}px; }`;

  return raw(`${sizes}\n${asset('report.css')}`);
}

export function page(title: string, body: Html, options: HtmlOptions): string {
  return html`
    <!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1"
        />
        <title>${title}</title>
        <style>
          ${styles(options)}
        </style>
      </head>
      <body>
        ${body}
      </body>
    </html>
  `.value;
}
