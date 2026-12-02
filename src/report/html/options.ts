// The options every part of the report's page reads.

import type { CompareOptions } from '../../compare/compare.ts';

export interface HtmlOptions extends CompareOptions {
  title: string;
  baselineLabel: string;
  candidateLabel: string;
}
