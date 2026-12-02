import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { chromium } from 'playwright';
import { describe, expect, it } from 'vitest';

import { CACHE_NAME, readVerdictCache } from '../src/compare/cache.ts';
import { packageFile } from '../src/package-files.ts';
import { settingsNote } from '../src/report/html/format.ts';
import { escapeHtml, html, raw } from '../src/report/html/template.ts';
import {
  DEFAULT_REPORT_OPTIONS,
  matrixColumns,
  writeMatrixReport,
  writeReport,
} from '../src/report/report.ts';

import { image, RED, tempDir, writeManifest, writeShot } from './helpers.ts';

const options = {
  ...DEFAULT_REPORT_OPTIONS,
  cropHeight: 0,
  panelWidth: 50,
  panelScale: 1,
} as const;

function twoTrees(root: string) {
  const baseline = path.join(root, 'baseline');
  const candidate = path.join(root, 'candidate');

  writeShot(baseline, 'anon', '1440', 'home', image(40, 30));
  writeShot(candidate, 'anon', '1440', 'home', image(40, 30, RED));
  writeShot(baseline, 'anon', '1440', 'about', image(40, 30));
  writeShot(candidate, 'anon', '1440', 'about', image(40, 30));
  writeManifest(baseline, [
    { id: 'home', state: 'anon', size: '1440', url: 'https://site.test/?q=<script>', status: 'ok' },
  ]);

  return { baseline, candidate };
}

describe('writeReport', () => {
  it('writes one self-contained HTML, a JSON summary worst first, and the verdict cache', () => {
    const root = tempDir();
    const { baseline, candidate } = twoTrees(root);
    const htmlFile = path.join(root, 'out', 'report.html');

    const result = writeReport(baseline, candidate, htmlFile, options);
    const html = fs.readFileSync(htmlFile, 'utf8');
    const summary = JSON.parse(fs.readFileSync(result.jsonFile, 'utf8'));

    expect(result.summary.totals).toEqual({ pass: 1, changed: 1, missing: 0, failed: 0 });
    expect(html).toContain('data:image/jpeg;base64,');
    expect(html).not.toMatch(/src="(?!data:)/);
    // the URL from the manifest is escaped, not markup
    expect(html).toContain('https://site.test/?q=&lt;script&gt;');
    expect(summary.columns[0].shots.map((shot: { id: string }) => shot.id)).toEqual([
      'home',
      'about',
    ]);
    expect(
      Object.keys(JSON.parse(fs.readFileSync(path.join(candidate, CACHE_NAME), 'utf8')))
    ).toHaveLength(2);
  });

  it('gives the same HTML for the same trees', () => {
    const root = tempDir();
    const { baseline, candidate } = twoTrees(root);

    writeReport(baseline, candidate, path.join(root, 'first.html'), options);
    writeReport(baseline, candidate, path.join(root, 'second.html'), options);

    expect(fs.readFileSync(path.join(root, 'first.html'), 'utf8')).toBe(
      fs.readFileSync(path.join(root, 'second.html'), 'utf8')
    );
  });

  it('fails clearly on a missing folder', () => {
    expect(() => writeReport('/nowhere/a', '/nowhere/b', '/nowhere/r.html', options)).toThrow(
      /baseline folder not found/
    );
  });
});

describe('writeMatrixReport', () => {
  it('compares each column into one page with a tab per column and its images as files', async () => {
    const root = tempDir();

    for (const column of ['chromium', 'webkit']) {
      twoTrees(path.join(root, column));
    }

    fs.mkdirSync(path.join(root, 'not-a-column'));

    expect(matrixColumns(root)).toEqual(['chromium', 'webkit']);

    const htmlFile = path.join(root, 'report.html');
    const result = await writeMatrixReport(root, htmlFile, { ...options, jobs: 1 });
    const html = fs.readFileSync(htmlFile, 'utf8');

    expect(result.summary.totals).toEqual({ pass: 2, changed: 2, missing: 0, failed: 0 });
    expect(result.summary.columns.map((column) => column.column)).toEqual(['chromium', 'webkit']);
    expect(html).toContain('data-column="webkit"');
    // ARIA tabs: each tab names its pane, the pane is named after the column, for #webkit
    expect(html).toMatch(/id="tab-webkit"\s+aria-controls="webkit"/);
    expect(html).toMatch(/role="tabpanel"\s+id="webkit"\s+aria-labelledby="tab-webkit"/);
    // the same pair in two columns still gets two different ids
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('chromium/anon|1440|home');
    expect(html).not.toContain('data:image/jpeg');
    expect(fs.readdirSync(path.join(root, 'report-assets', 'chromium'))).toContain('0000.jpg');
    expect(result.summary.columns[0]!.shots[0]!.images.diff).toMatch(
      /^report-assets\/chromium\/\d{4}\.jpg$/
    );
  });

  it('opens tabs by click, keys and the URL hash, and a card by its id', async () => {
    const root = tempDir();

    for (const column of ['chromium', 'webkit']) {
      twoTrees(path.join(root, column));
    }

    const htmlFile = path.join(root, 'report.html');

    await writeMatrixReport(root, htmlFile, { ...options, jobs: 1 });

    const browser = await chromium.launch();

    try {
      const page = await browser.newPage();
      const errors: string[] = [];
      const shown = () =>
        page.evaluate(() => ({
          tab: document.querySelector('.tab[aria-selected="true"]')?.id,
          panes: [...document.querySelectorAll<HTMLElement>('.column')]
            .filter((pane) => !pane.hidden)
            .map((pane) => pane.id),
          hash: location.hash,
        }));

      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(pathToFileURL(htmlFile).href);
      expect(await shown()).toEqual({ tab: 'tab-chromium', panes: ['chromium'], hash: '' });

      await page.click('#tab-webkit');
      expect(await shown()).toEqual({ tab: 'tab-webkit', panes: ['webkit'], hash: '#webkit' });

      await page.reload();
      expect(await shown()).toMatchObject({ tab: 'tab-webkit', panes: ['webkit'] });

      await page.focus('#tab-webkit');
      await page.keyboard.press('ArrowRight');
      expect(await shown()).toEqual({
        tab: 'tab-chromium',
        panes: ['chromium'],
        hash: '#chromium',
      });
      expect(await page.evaluate(() => document.activeElement?.id)).toBe('tab-chromium');

      // a PASS card, folded away in the other tab
      await page.goto(
        `${pathToFileURL(htmlFile).href}#${encodeURIComponent('webkit/anon|1440|about')}`
      );
      expect(await shown()).toMatchObject({ tab: 'tab-webkit', panes: ['webkit'] });
      expect(await page.isVisible('[id="webkit/anon|1440|about"]')).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  });

  it('refuses a root without columns', async () => {
    await expect(
      writeMatrixReport(tempDir(), '/tmp/x.html', { ...options, jobs: 1 })
    ).rejects.toThrow(/no <column>/);
  });
});

describe('readVerdictCache', () => {
  it('keeps only the entries that are verdicts, and nothing of a file that is no cache', () => {
    const file = path.join(tempDir(), CACHE_NAME);
    const verdict = { ratio: 0, sizeChanged: false, heightDelta: 0 };

    fs.writeFileSync(file, JSON.stringify({ good: verdict, bad: { ratio: 'x' }, list: [] }));
    expect(readVerdictCache(file)).toEqual({ good: verdict });

    fs.writeFileSync(file, JSON.stringify([verdict]));
    expect(readVerdictCache(file)).toEqual({});
  });
});

describe('escapeHtml', () => {
  it('escapes markup and quotes', () => {
    expect(escapeHtml('<a href="x">&</a>')).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;');
  });
});

describe('html', () => {
  it('escapes values but not markup, and drops null, undefined and false', () => {
    const name = '<b>"x"</b>';
    const inner = html`<i>${name}</i>`;

    expect(
      html`<p title="${name}">${inner}${raw('<br>')}${[inner, 1]}${null}${undefined}${false}</p>`
        .value
    ).toBe(
      '<p title="&lt;b&gt;&quot;x&quot;&lt;/b&gt;"><i>&lt;b&gt;&quot;x&quot;&lt;/b&gt;</i><br><i>&lt;b&gt;&quot;x&quot;&lt;/b&gt;</i>1</p>'
    );
  });
});

describe('settingsNote', () => {
  it('writes the PASS gate as a person would, without float noise', () => {
    const note = settingsNote({
      ...DEFAULT_REPORT_OPTIONS,
      maxDiffRatio: 0.07,
      verdicts: {},
    }).toString();

    expect(note).toContain('<code>7%</code>');
  });
});

describe('packageFile', () => {
  it('finds the files the page inlines', () => {
    expect(fs.existsSync(packageFile('assets/report.css'))).toBe(true);
    expect(fs.existsSync(packageFile('assets/matrix-tabs.js'))).toBe(true);
  });
});
