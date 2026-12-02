// Which pages a branch's changes reach, for `--changed`: the files changed since the merge-base with
// a base ref (committed, uncommitted and untracked), followed up through the files that use them,
// then matched against each page's `sources`.
//
// "Uses" is found by text search, not by parsing: a file is used where the end of its import path
// appears, its folder and name (`utils/money`), whatever comes before it (`../../`, `@/`, `src/`),
// with or without the extension; a folder's index by the folder, a neighbour by `./name`. Whatever
// else refers to a file — a component by its tag — comes from the config's `references`. A search
// may find more than imports; it errs towards taking a page more. A change reaching a `global` file
// means every page.

import { execFileSync } from 'node:child_process';
import path from 'node:path';

import type { ChangedConfig, PageConfig } from '../config.ts';
import { isRecord, toError } from '../shared/narrow.ts';

export const DEFAULT_BASE = 'origin/HEAD';

export interface AffectedPages {
  /** every page is affected */
  all: boolean;
  /** the global file it went through, when all */
  reason: string | null;
  /** the pages to take, when not all */
  ids: string[];
  /** the changed files that count */
  files: string[];
}

/** `**` crosses folders, `*` and `?` don't; a glob ending in `/` takes everything under it */
export function globToRegExp(glob: string): RegExp {
  let source = '';

  for (let index = 0; index < glob.length; index++) {
    const char = glob[index]!;

    if (char === '*' && glob[index + 1] === '*') {
      const slash = glob[index + 2] === '/';
      source += slash ? '(?:.*/)?' : '.*';
      index += slash ? 2 : 1;
    } else if (char === '*') {
      source += '[^/]*';
    } else if (char === '?') {
      source += '[^/]';
    } else {
      source += char.replaceAll(/[.+^${}()|[\]\\]/g, String.raw`\$&`);
    }
  }

  return new RegExp(`^${source}${glob.endsWith('/') ? '' : '$'}`);
}

function matcher(globs: string[] | undefined): ((file: string) => boolean) | null {
  if (!globs?.length) {
    return null;
  }

  const patterns = globs.map((glob) => globToRegExp(glob));

  return (file) => patterns.some((pattern) => pattern.test(file));
}

/** POSIX extended regex escaping, for git grep -E */
function escapeExtended(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

/** A path as a git glob pathspec takes it literally: `[id]` is a folder, not a character class */
function escapeGlob(text: string): string {
  return text.replaceAll(/[*?[\]\\]/g, String.raw`\$&`);
}

// a quote or the next part of a path after it: `utils/money'`, `utils/money.js'`, not `utils/moneyFormat`
const PATH_END = '([\'"`./?#]|$)';
// the start of a path, or a folder boundary inside one
const PATH_START = '(^|[/\'"`])';

/** The last two parts of a path: its folder and its name */
function pathTail(withoutExtension: string): string {
  return withoutExtension.split('/').slice(-2).join('/');
}

/** The patterns a file is used by anywhere: its path's end, its folder's for an index, and the config's. */
export function referencePatterns(
  file: string,
  references?: ChangedConfig['references']
): string[] {
  const withoutExtension = file.replace(/\.[^./]+$/, '');
  const patterns = [`${PATH_START}${escapeExtended(pathTail(withoutExtension))}${PATH_END}`];
  const folder = withoutExtension.match(/^(.+)\/index$/)?.[1];

  if (folder) {
    patterns.push(`${PATH_START}${escapeExtended(pathTail(folder))}['"\`]`);
  }

  return [...patterns, ...(references?.(file) ?? [])];
}

/** How a file in the same folder uses it: `./name`, with the pathspec of that folder. */
export function neighbourReference(file: string): { pattern: string; pathspec: string } {
  const folder = path.posix.dirname(file);
  const name = path.posix.basename(file).replace(/\.[^.]+$/, '');

  return {
    pattern: `\\./${escapeExtended(name)}${PATH_END}`,
    pathspec: `:(glob)${folder === '.' ? '' : `${escapeGlob(folder)}/`}*`,
  };
}

export interface Repository {
  /** files changed since the merge-base with `base`, the working tree included, from the root */
  changedFiles: (base: string) => string[];
  /** files whose text matches any of the patterns */
  grep: (patterns: string[], pathspecs: string[]) => string[];
}

/** A git command's output lines; paths as they are, not quoted with octal escapes when not ASCII */
function git(cwd: string, args: string[]): string[] {
  return execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
    .split('\n')
    .filter(Boolean);
}

export function gitRepository(cwd = process.cwd()): Repository {
  const root = git(cwd, ['rev-parse', '--show-toplevel'])[0]!;
  const inRoot = (args: string[]) => git(root, args);

  return {
    changedFiles(base) {
      let mergeBase: string;

      try {
        mergeBase = inRoot(['merge-base', base, 'HEAD'])[0]!;
      } catch {
        throw new Error(`no merge-base with "${base}": pass --base <ref>`);
      }

      const tracked = inRoot(['diff', '--name-only', mergeBase]);
      const untracked = inRoot(['ls-files', '--others', '--exclude-standard']);

      return [...new Set([...tracked, ...untracked])];
    },
    grep(patterns, pathspecs) {
      try {
        return inRoot([
          'grep',
          '-l',
          '-E',
          ...patterns.flatMap((pattern) => ['-e', pattern]),
          '--',
          ...pathspecs,
        ]);
      } catch (error) {
        // git grep exits with 1 when nothing matches, with 128 on a pattern or path it can't take
        if (isRecord(error) && error.status === 1) {
          return [];
        }

        const stderr = isRecord(error) && typeof error.stderr === 'string' ? error.stderr : '';

        throw new Error(`git grep failed: ${stderr.trim() || toError(error).message}`);
      }
    },
  };
}

/** The pages a set of changed files reaches. */
export function pagesReachedBy(
  files: string[],
  pages: PageConfig[],
  changed: ChangedConfig = {},
  repository: Pick<Repository, 'grep'>
): AffectedPages {
  const included = matcher(changed.include);
  const isGlobal = matcher(changed.global);
  const counted = files.filter((file) => !included || included(file));
  const seen = new Set(counted);
  const queue = [...counted];

  while (queue.length > 0) {
    const file = queue.shift()!;

    if (isGlobal?.(file)) {
      return { all: true, reason: file, ids: [], files: counted };
    }

    const neighbour = neighbourReference(file);
    const dependents = [
      ...repository.grep(referencePatterns(file, changed.references), changed.searchIn ?? ['.']),
      ...repository.grep([neighbour.pattern], [neighbour.pathspec]),
    ];

    for (const dependent of dependents) {
      if (!seen.has(dependent) && (!included || included(dependent))) {
        seen.add(dependent);
        queue.push(dependent);
      }
    }
  }

  if (counted.length === 0) {
    return { all: false, reason: null, ids: [], files: counted };
  }

  const reached = [...seen];
  const ids = pages
    .filter((page) => {
      const isSource = matcher(page.sources);

      // a page that doesn't say what renders it may be reached by anything
      return !isSource || reached.some((file) => isSource(file));
    })
    .map((page) => page.id);

  return { all: false, reason: null, ids, files: counted };
}

export function changedPages(
  pages: PageConfig[],
  changed: ChangedConfig = {},
  base = DEFAULT_BASE,
  repository = gitRepository()
): AffectedPages {
  return pagesReachedBy(repository.changedFiles(base), pages, changed, repository);
}
