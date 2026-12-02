import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  changedPages,
  globToRegExp,
  gitRepository,
  referencePatterns,
} from '../src/capture/changed.ts';
import type { ChangedConfig, PageConfig } from '../src/config.ts';

import { tempDir } from './helpers.ts';

const PAGES: PageConfig[] = [
  { id: 'home', path: '', sources: ['src/pages/home.vue'] },
  { id: 'account', path: 'account', sources: ['src/pages/account/**'] },
  { id: 'pricing', path: 'pricing', sources: ['src/pages/pricing.vue'] },
  { id: 'cart', path: 'cart', sources: ['src/pages/cart.vue'] },
];

const CHANGED: ChangedConfig = {
  global: ['src/layouts/', 'vite.config.js'],
  include: ['src/**', 'vite.config.js'],
  // components are used by their tags here, as in a framework that registers them by name
  references: (file) =>
    file.startsWith('src/components/') ? [`<${path.basename(file, '.vue')}[[:space:]/>]`] : [],
};

/** A repository on `main` with the app's files committed, and a branch for the change. */
function repository(): string {
  const root = tempDir();
  const files: Record<string, string> = {
    'src/pages/home.vue': '<template><Hero /></template>',
    'src/pages/account/index.vue': "<script>import { price } from '../../utils/money'</script>",
    'src/pages/pricing.vue':
      "<template><PriceTable /></template>\n<script>import { price } from '@/utils/money.js'</script>",
    'src/components/Hero.vue': '<template><h1>Hi</h1></template>',
    'src/components/PriceTable.vue': '<template><table /></template>',
    'src/utils/money.js': 'export const price = cents => cents / 100',
    'src/utils/moneyFormat.js': 'export const format = () => {}',
    'src/utils/total.js': "import { price } from './money'",
    'src/pages/cart.vue': "<script>import { total } from '../utils/total'</script>",
    'src/layouts/default.vue': '<slot />',
    'README.md': '# app',
  };

  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }

  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git(
    '-c',
    'user.name=test',
    '-c',
    'user.email=test@example.com',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'empty'
  );
  git('add', '.');
  git('-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'app');
  git('checkout', '-q', '-b', 'change');

  return root;
}

function affected(root: string, change: Record<string, string>) {
  for (const [file, text] of Object.entries(change)) {
    fs.writeFileSync(path.join(root, file), text);
  }

  return changedPages(PAGES, CHANGED, 'main', gitRepository(root));
}

describe('changedPages', () => {
  it('follows a change up through the files that import it, to the pages', () => {
    const result = affected(repository(), {
      'src/utils/money.js': 'export const price = cents => cents / 100 // rounded',
    });

    // account imports it relatively, pricing by an alias with the extension, cart through its
    // neighbour total.js (`./money`); moneyFormat is another file
    expect(result).toMatchObject({
      all: false,
      ids: ['account', 'pricing', 'cart'],
      files: ['src/utils/money.js'],
    });
  });

  it("follows the config's references: a component by its tag", () => {
    expect(
      affected(repository(), { 'src/components/Hero.vue': '<template><h1>Hello</h1></template>' })
        .ids
    ).toEqual(['home']);
  });

  it('takes every page when a change reaches a global file', () => {
    expect(
      affected(repository(), { 'src/layouts/default.vue': '<main><slot /></main>' })
    ).toMatchObject({ all: true, reason: 'src/layouts/default.vue' });
  });

  it('ignores files outside `include`, and counts untracked ones', () => {
    const root = repository();
    expect(affected(root, { 'README.md': '# the app' }).ids).toEqual([]);

    fs.writeFileSync(path.join(root, 'src/pages/account/settings.vue'), '<template />');
    expect(affected(root, {}).ids).toEqual(['account']);
  });

  it('matches a changed file whose path is not ASCII', () => {
    const root = repository();
    fs.writeFileSync(path.join(root, 'src/pages/account/café.vue'), '<template />');

    expect(affected(root, {})).toMatchObject({
      ids: ['account'],
      files: ['src/pages/account/café.vue'],
    });
  });

  it("fails on a search git can't run, instead of finding nothing", () => {
    const source = gitRepository(repository());

    expect(source.grep(['NoSuchText'], ['src'])).toEqual([]);
    expect(() => source.grep(['<Broken['], ['src'])).toThrow(/git grep failed/);
  });

  it('follows a neighbour in a folder named like a dynamic route', () => {
    const root = repository();
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
    fs.mkdirSync(path.join(root, 'src/pages/[id]'));
    fs.writeFileSync(
      path.join(root, 'src/pages/[id]/index.vue'),
      "<script>import H from './Header'</script>"
    );
    fs.writeFileSync(path.join(root, 'src/pages/[id]/Header.vue'), '<template />');
    git('add', '.');
    git('-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'item');
    git('branch', '-f', 'main', 'HEAD');
    const pages = [{ id: 'item', path: 'item/1', sources: ['src/pages/[id]/index.vue'] }];

    // only the neighbour changes: the page is reached through its `./Header` import
    fs.writeFileSync(path.join(root, 'src/pages/[id]/Header.vue'), '<template><h1 /></template>');

    expect(changedPages(pages, CHANGED, 'main', gitRepository(root)).ids).toEqual(['item']);
  });

  it('always takes a page that names no sources, once something changed', () => {
    const pages = [...PAGES, { id: 'about', path: 'about' }];
    const root = repository();
    fs.writeFileSync(path.join(root, 'src/pages/home.vue'), '<template />');

    expect(changedPages(pages, CHANGED, 'main', gitRepository(root)).ids).toEqual([
      'home',
      'about',
    ]);
  });
});

describe('changed helpers', () => {
  it('reads globs: ** crosses folders, * does not, a trailing / takes a folder', () => {
    expect(globToRegExp('src/**/*.vue').test('src/a/b/c.vue')).toBe(true);
    expect(globToRegExp('src/**/*.vue').test('src/c.vue')).toBe(true);
    expect(globToRegExp('src/*.vue').test('src/a/c.vue')).toBe(false);
    expect(globToRegExp('src/layouts/').test('src/layouts/x/y.css')).toBe(true);
    expect(globToRegExp('a.js').test('aXjs')).toBe(false);
  });

  it('finds an index file by its folder too', () => {
    expect(referencePatterns('src/ui/index.ts')).toEqual([
      '(^|[/\'"`])ui/index([\'"`./?#]|$)',
      '(^|[/\'"`])src/ui[\'"`]',
    ]);
  });
});
