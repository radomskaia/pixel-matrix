// Where the package's own files are: assets/ the report inlines, windows/ the Windows setup runs,
// package.json. This module sits right under src/ (or dist/), so the package root is one level up.

import { fileURLToPath } from 'node:url';

const PACKAGE_ROOT = new URL('../', import.meta.url);

/** The absolute path of a file of the package, from its root: `packageFile('assets/report.css')`. */
export function packageFile(relative: string): string {
  return fileURLToPath(new URL(relative, PACKAGE_ROOT));
}
