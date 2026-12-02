import fs from 'node:fs';
import path from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import {
  compareTrees,
  countCategories,
  sumTotals,
  type CompareOptions,
  cropRows,
  DEFAULT_COMPARE_OPTIONS,
  isCategory,
  displayUrl,
  type Entry,
  verdictKey,
} from '../src/compare/compare.ts';
import { readManifest } from '../src/shared/tree.ts';

import { BLUE, image, RED, tempDir, writeManifest, writeShot } from './helpers.ts';

const options = (overrides: Partial<CompareOptions> = {}): CompareOptions => ({
  ...DEFAULT_COMPARE_OPTIONS,
  // small fixtures: keep the panels small too
  panelWidth: 50,
  panelScale: 1,
  thumbWidth: 50,
  cropHeight: 0,
  verdicts: {},
  ...overrides,
});

const byId = (entries: Entry[]) => Object.fromEntries(entries.map((entry) => [entry.id, entry]));

let root: string;
let baseline: string;
let candidate: string;

beforeEach(() => {
  root = tempDir();
  baseline = path.join(root, 'baseline');
  candidate = path.join(root, 'candidate');
});

describe('compareTrees', () => {
  it('classifies every pair: pass, changed, missing on either side', () => {
    writeShot(baseline, 'anon', '1440', 'same', image(60, 40));
    writeShot(candidate, 'anon', '1440', 'same', image(60, 40));
    writeShot(baseline, 'anon', '1440', 'moved', image(60, 40));
    writeShot(
      candidate,
      'anon',
      '1440',
      'moved',
      image(60, 40, [255, 255, 255], [{ x: 0, y: 0, width: 30, height: 20, color: RED }])
    );
    writeShot(baseline, 'anon', '1440', 'removed', image(60, 40));
    writeShot(candidate, 'anon', '1440', 'added', image(60, 40));

    const { entries, totals, panelsGiven } = compareTrees(baseline, candidate, options());
    const entry = byId(entries);

    expect(totals).toEqual({ pass: 1, changed: 1, missing: 2, failed: 0 });
    expect(entry.moved).toMatchObject({ category: 'changed', ratio: 0.25 });
    expect(entry.removed).toMatchObject({ category: 'missing', missingSide: 'candidate' });
    expect(entry.added).toMatchObject({ category: 'missing', missingSide: 'baseline' });
    expect(entry.added!.candidateThumb).toHaveProperty('uri');
    expect(panelsGiven).toBe(2);
  });

  it('passes a pair within the ratio gate', () => {
    writeShot(baseline, 'anon', '1440', 'tiny', image(100, 100));
    writeShot(
      candidate,
      'anon',
      '1440',
      'tiny',
      image(100, 100, [255, 255, 255], [{ x: 0, y: 0, width: 10, height: 10, color: BLUE }])
    );

    expect(
      compareTrees(baseline, candidate, options({ maxDiffRatio: 0.02 })).entries[0]
    ).toMatchObject({ category: 'pass', ratio: 0.01 });
    expect(
      compareTrees(baseline, candidate, options({ maxDiffRatio: 0.005 })).entries[0]
    ).toMatchObject({ category: 'changed' });
  });

  it('compares the first screen only and still reports the page growing', () => {
    const below = [{ x: 0, y: 150, width: 100, height: 50, color: RED }];
    writeShot(baseline, 'anon', '100', 'long', image(100, 200));
    writeShot(candidate, 'anon', '100', 'long', image(100, 260, [255, 255, 255], below));
    writeManifest(baseline, [
      {
        id: 'long',
        state: 'anon',
        size: '100',
        url: null,
        status: 'ok',
        viewport: { width: 100, height: 100 },
      },
    ]);

    const [entry] = compareTrees(baseline, candidate, options({ cropHeight: 'screen' })).entries;

    expect(entry).toMatchObject({ category: 'pass', ratio: 0, heightDelta: 60, sizeChanged: true });
  });

  it('reports a failed capture with its reason and artifacts', () => {
    writeShot(baseline, 'anon', '1440', 'broken', image(60, 40));
    writeManifest(candidate, [
      {
        id: 'broken',
        state: 'anon',
        size: '1440',
        url: 'http://new.test/x',
        status: 'failed',
        step: 'ready',
        error: 'timeout',
      },
    ]);
    fs.mkdirSync(path.join(candidate, 'anon', '1440'), { recursive: true });
    fs.writeFileSync(path.join(candidate, 'anon', '1440', 'broken.error.txt'), 'step: ready');

    const [entry] = compareTrees(baseline, candidate, options()).entries;

    expect(entry).toMatchObject({
      category: 'failed',
      failure: { baseline: null, candidate: { status: 'failed', reason: 'ready: timeout' } },
    });
    expect(entry!.failure!.candidate!.errorText).toMatch(/broken\.error\.txt$/);
    expect(entry!.baselineThumb).toHaveProperty('uri');
  });

  it('reports a file that is no PNG as failed, without stopping', () => {
    writeShot(baseline, 'anon', '1440', 'corrupt', image(60, 40));
    fs.mkdirSync(path.join(candidate, 'anon', '1440'), { recursive: true });
    fs.writeFileSync(path.join(candidate, 'anon', '1440', 'corrupt.png'), 'not a png');
    writeShot(baseline, 'anon', '1440', 'fine', image(60, 40));
    writeShot(candidate, 'anon', '1440', 'fine', image(60, 40));

    const entry = byId(compareTrees(baseline, candidate, options()).entries);

    expect(entry.corrupt).toMatchObject({
      category: 'failed',
      failure: { baseline: null, candidate: { status: 'decode-error' } },
    });
    expect(entry.fine).toMatchObject({ category: 'pass' });
  });

  it("orders by the manifest's states, then id, then size widest first", () => {
    for (const [state, size, id] of [
      ['user', '768', 'a'],
      ['anon', '768', 'b'],
      ['anon', '1440', 'b'],
      ['anon', 'iphone-15', 'a'],
      ['user', '1440', 'a'],
    ]) {
      writeShot(baseline, state!, size!, id!, image(10, 10));
      writeShot(candidate, state!, size!, id!, image(10, 10));
    }

    writeManifest(baseline, [], ['user', 'anon']);

    const order = compareTrees(baseline, candidate, options()).entries.map(
      (entry) => `${entry.state}/${entry.id}/${entry.size}`
    );

    expect(order).toEqual([
      'user/a/1440',
      'user/a/768',
      'anon/a/iphone-15',
      'anon/b/1440',
      'anon/b/768',
    ]);
  });

  it('orders ids by their characters, the same under any locale', () => {
    for (const id of ['b', 'a', 'Z']) {
      writeShot(baseline, 'anon', '1440', id, image(10, 10));
      writeShot(candidate, 'anon', '1440', id, image(10, 10));
    }

    const order = compareTrees(baseline, candidate, options()).entries.map((entry) => entry.id);

    expect(order).toEqual(['Z', 'a', 'b']);
  });

  it('gives panels to CHANGED pairs first and leaves the rest out over the budget', () => {
    writeShot(baseline, 'anon', '1440', 'a-pass', image(20, 20));
    writeShot(candidate, 'anon', '1440', 'a-pass', image(20, 20));
    writeShot(baseline, 'anon', '1440', 'b-changed', image(20, 20));
    writeShot(candidate, 'anon', '1440', 'b-changed', image(20, 20, RED));

    const { entries, panelsGiven, panelsOmitted } = compareTrees(
      baseline,
      candidate,
      options({ maxPanels: 1 })
    );
    const entry = byId(entries);

    expect(entry['b-changed']!.panel).toHaveProperty('diff');
    expect(entry['a-pass']!.panel).toEqual({ omitted: true });
    expect({ panelsGiven, panelsOmitted }).toEqual({ panelsGiven: 1, panelsOmitted: 1 });
  });

  it('takes a cached PASS in a lite report without decoding the files', () => {
    const baselinePng = writeShot(baseline, 'anon', '1440', 'cached', image(20, 20));
    fs.mkdirSync(path.join(candidate, 'anon', '1440'), { recursive: true });
    const candidatePng = path.join(candidate, 'anon', '1440', 'cached.png');
    // not even a PNG: decoding it would fail the pair
    fs.writeFileSync(candidatePng, 'cached as a pass');

    const cacheOptions = options({ lite: true });
    const verdicts = {
      [verdictKey(baselinePng, candidatePng, cacheOptions)]: {
        ratio: 0,
        sizeChanged: false,
        heightDelta: 0,
      },
    };

    expect(
      compareTrees(baseline, candidate, { ...cacheOptions, verdicts }).entries[0]
    ).toMatchObject({ category: 'pass', panel: null });
    expect(
      compareTrees(baseline, candidate, { ...cacheOptions, lite: false, verdicts }).entries[0]
    ).toMatchObject({ category: 'failed' });
  });

  it('keys a cached verdict by the window height that crops it to the first screen', () => {
    const baselinePng = writeShot(baseline, 'anon', '1440', 'a', image(20, 20));
    const candidatePng = writeShot(candidate, 'anon', '1440', 'a', image(20, 20));

    expect(verdictKey(baselinePng, candidatePng, options({ windowHeight: 900 }))).not.toBe(
      verdictKey(baselinePng, candidatePng, options({ windowHeight: 2000 }))
    );
  });

  it("shows the candidate's URL on the display origin", () => {
    writeShot(baseline, 'anon', '1440', 'page', image(10, 10));
    writeShot(candidate, 'anon', '1440', 'page', image(10, 10));
    writeManifest(baseline, [
      { id: 'page', state: 'anon', size: '1440', url: 'https://prod.test/a?b=1', status: 'ok' },
    ]);
    writeManifest(candidate, [
      { id: 'page', state: 'anon', size: '1440', url: 'http://127.0.0.1:3000/a?b=1', status: 'ok' },
    ]);

    const [entry] = compareTrees(
      baseline,
      candidate,
      options({ displayOrigin: 'https://staging.test' })
    ).entries;

    expect(entry).toMatchObject({
      url: 'https://prod.test/a?b=1',
      altUrl: 'https://staging.test/a?b=1',
    });
  });
});

describe('isCategory', () => {
  it("takes a category's name and nothing else", () => {
    expect(['changed', 'pass', 'everything'].map((name) => isCategory(name))).toEqual([
      true,
      true,
      false,
    ]);
  });
});

describe('readManifest', () => {
  it('takes a manifest whose shots are not records as broken, and goes on without it', () => {
    const root = tempDir();
    fs.writeFileSync(
      path.join(root, 'manifest.json'),
      JSON.stringify({ tool: 'pixel-matrix', version: 1, states: ['anon'], shots: [{ id: 7 }] })
    );
    const warnings: string[] = [];

    expect(readManifest(root, (message) => warnings.push(message))).toBeNull();
    expect(warnings).toEqual([
      expect.stringMatching(/manifest\.json.*going on from the PNG files/),
    ]);
  });
});

describe('cropRows', () => {
  it('scales the window to the image: a 3× device shot keeps its screen', () => {
    expect(cropRows({ width: 1179 }, { width: 393, height: 852 }, { cropHeight: 'screen' })).toBe(
      2556
    );
  });

  it('takes a number as rows, and keeps a shot of unknown size whole', () => {
    expect(cropRows({ width: 100 }, null, { cropHeight: 300 })).toBe(300);
    expect(cropRows({ width: 100 }, null, { cropHeight: 'screen' })).toBe(0);
  });
});

describe('displayUrl', () => {
  it("keeps the path, query and hash, and leaves a URL it can't parse as is", () => {
    expect(displayUrl('http://localhost:8080/x?y#z', 'https://site.test/')).toBe(
      'https://site.test/x?y#z'
    );
    expect(displayUrl('not a url', 'https://site.test')).toBe('not a url');
    expect(displayUrl('http://a.test/x', null)).toBe('http://a.test/x');
  });
});

describe('totals', () => {
  it('counts pairs by category', () => {
    const entries = [
      { category: 'changed' },
      { category: 'pass' },
      { category: 'changed' },
    ] as Entry[];

    expect(countCategories(entries)).toEqual({ pass: 1, changed: 2, missing: 0, failed: 0 });
  });

  it('adds totals up', () => {
    expect(
      sumTotals([
        { pass: 1, changed: 2, missing: 0, failed: 3 },
        { pass: 4, changed: 0, missing: 5, failed: 0 },
      ])
    ).toEqual({ pass: 5, changed: 2, missing: 5, failed: 3 });
    expect(sumTotals([])).toEqual({ pass: 0, changed: 0, missing: 0, failed: 0 });
  });
});
