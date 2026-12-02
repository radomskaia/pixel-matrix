// The files of assets/ that the report's page inlines: its stylesheet and the matrix tabs' script.

import fs from 'node:fs';

import { packageFile } from '../../package-files.ts';

export function asset(name: string): string {
  return fs.readFileSync(packageFile(`assets/${name}`), 'utf8');
}
