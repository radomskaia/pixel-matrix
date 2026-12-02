// Markup is built with the `html` template tag, which escapes every value put into it unless the
// value is markup itself, so text from manifests and paths can never become markup.

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** Markup: what `html` returns, or trusted text marked with `raw()`. It goes into a template as is. */
export class Html {
  readonly value: string;

  constructor(value: string) {
    this.value = value;
  }

  toString(): string {
    return this.value;
  }
}

export type Interpolation =
  Html | string | number | boolean | null | undefined | readonly Interpolation[];

/** Trusted markup, put into a template unescaped: only for text this module writes itself. */
export function raw(value: string): Html {
  return new Html(value);
}

function interpolate(value: Interpolation): string {
  if (value instanceof Html) {
    return value.value;
  }

  if (Array.isArray(value)) {
    return value.map((item: Interpolation) => interpolate(item)).join('');
  }

  // `condition && html`…`` gives nothing when the condition is false
  if (value === null || value === undefined || value === false) {
    return '';
  }

  return escapeHtml(value);
}

/**
 * A template of markup: every value is escaped, except markup (`Html`) and lists of it. `null`,
 * `undefined` and `false` give nothing.
 */
export function html(strings: TemplateStringsArray, ...values: Interpolation[]): Html {
  let out = strings[0] ?? '';

  for (const [index, value] of values.entries()) {
    out += interpolate(value) + (strings[index + 1] ?? '');
  }

  return new Html(out);
}
