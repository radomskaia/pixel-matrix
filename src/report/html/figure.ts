// A captioned image of the report: a one-sided thumbnail or a cell of a pair's panel.

import type { EmbeddedImage } from '../../compare/image.ts';

import { type Html, html } from './template.ts';

function truncationNote(image: EmbeddedImage): Html | false {
  return (
    image.truncated &&
    html`
      <div class="trunc">
        top ${image.height}px of ${image.fullHeight}px shown, the full page is on disk
      </div>
    `
  );
}

export function imageContent(image: EmbeddedImage, label: string): Html {
  return html`
    <img
      loading="lazy"
      src="${image.uri}"
      alt="${label}"
    />${truncationNote(image)}
  `;
}

export function figure(className: string, label: string, content: Html): Html {
  return html`
    <figure class="${className}">
      <figcaption>${label}</figcaption>
      ${content}
    </figure>
  `;
}
