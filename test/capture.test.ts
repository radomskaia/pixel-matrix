import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { capture, pageUrl, slugify } from '../src/capture/capture.ts';
import { compareTrees, DEFAULT_COMPARE_OPTIONS } from '../src/compare/compare.ts';
import { loadPng } from '../src/compare/image.ts';
import { type CaptureConfig, pagesTagged, validateConfig } from '../src/config.ts';
import type { Manifest } from '../src/shared/tree.ts';

import { tempDir } from './helpers.ts';

/** Two versions of a tiny site: v2 gives the home page a red banner */
const SITE: Record<string, Record<string, string>> = {
  v1: {
    '/': '<main><h1 style="color:#123">Home</h1><p class="clock">12:00:01</p></main>',
    '/about': '<main><h1>About</h1></main>',
    '/clock': '<main><h1>Clock</h1><p class="clock" style="font-size:64px">12:00:01</p></main>',
    '/private': '<main><h1>Private</h1><p class="who"></p></main>',
  },
  v2: {
    '/': '<main><h1 style="height:200px;background:#c00">Home</h1><p class="clock">12:00:02</p></main>',
    '/about': '<main><h1>About</h1></main>',
    '/clock': '<main><h1>Clock</h1><p class="clock" style="font-size:64px">12:00:02</p></main>',
    '/private': '<main><h1>Private</h1><p class="who"></p></main>',
  },
};

let server: http.Server;
let origin: string;

beforeAll(async () => {
  server = http.createServer((request, response) => {
    const [, version, ...rest] = (request.url ?? '/').split('/');
    const body = SITE[version ?? '']?.[`/${rest.join('/')}`];

    response.writeHead(body ? 200 : 404, { 'content-type': 'text/html' });
    response.end(
      `<!doctype html><html><body style="margin:0;font:16px sans-serif">${body ?? 'not found'}</body></html>`
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const config = (): CaptureConfig => ({
  baseUrl: `${origin}/v1/`,
  viewports: [640, { width: 320, height: 480 }],
  states: {
    anon: {},
    user: {
      setup: async ({ context }) => {
        await context.addInitScript(() => {
          (globalThis as unknown as { user: string }).user = 'ada';
        });
      },
    },
  },
  pages: [
    { id: 'home', path: '', ready: 'h1', mask: ['.clock'] },
    { id: 'about', path: 'about', states: ['anon'] },
    { id: 'clock', path: 'clock', states: ['anon'], mask: ['.clock'] },
    { id: 'private', path: 'private', states: ['user'], ready: '.who:not(:empty)' },
  ],
  stabilize: { scrolls: 0, settleMs: 0 },
  timeout: 2000,
});

/** A manifest's shots as their paths in the tree */
function shotsOf(manifest: Manifest): string[] {
  return manifest.shots.map((shot) => `${shot.state}/${shot.size}/${shot.id}`).sort();
}

/** A 100 × 50 block of a color, by its class */
function block(name: string, color: string): string {
  return `<div class="${name}" style="width:100px;height:50px;background:${color}"></div>`;
}

describe('capture', () => {
  it('takes every page in its states and sizes, and records the failures', async () => {
    const outDir = tempDir();
    const result = await capture(config(), { outDir });
    const manifest = JSON.parse(
      fs.readFileSync(path.join(outDir, 'manifest.json'), 'utf8')
    ) as Manifest;

    // home in both states, about and clock in anon, private in user: × 2 sizes
    expect(result.totals).toEqual({ ok: 8, failed: 2, skipped: 0 });
    expect(manifest.states).toEqual(['anon', 'user']);
    expect(loadPng(path.join(outDir, 'anon', '640', 'home.png')).width).toBe(640);
    expect(loadPng(path.join(outDir, 'user', '320x480', 'home.png')).width).toBe(320);

    // `.who` stays empty: the ready selector never shows, and the shot fails with its artifacts
    const failed = manifest.shots.find((shot) => shot.id === 'private' && shot.size === '640');
    expect(failed).toMatchObject({
      status: 'failed',
      step: 'ready',
      viewport: { width: 640, height: 900 },
    });
    expect(fs.existsSync(path.join(outDir, 'user', '640', 'private.error.txt'))).toBe(true);
    expect(fs.existsSync(path.join(outDir, 'user', '640', 'private.failed.png'))).toBe(true);
  });

  it('captures a second build that the report then compares', async () => {
    const baseline = tempDir();
    const candidate = tempDir();

    await capture(config(), { outDir: baseline, only: ['home', 'about', 'clock'] });
    await capture(config(), {
      outDir: candidate,
      only: ['home', 'about', 'clock'],
      baseUrl: `${origin}/v2/`,
    });

    // not a single pixel may differ: the masked clock passes only because it is masked
    const { entries } = compareTrees(baseline, candidate, {
      ...DEFAULT_COMPARE_OPTIONS,
      maxDiffRatio: 0,
      verdicts: {},
    });
    const categories = Object.fromEntries(
      entries.map((entry) => [`${entry.state}/${entry.size}/${entry.id}`, entry.category])
    );

    // the banner counts; the masked clock does not
    expect(categories).toMatchObject({
      'anon/640/home': 'changed',
      'anon/640/about': 'pass',
      'anon/640/clock': 'pass',
      'user/320x480/home': 'changed',
    });
    expect(entries.find((entry) => entry.id === 'about')!.altUrl).toBe(`${origin}/v2/about`);
  });

  it('skips the pages of a state whose setup fails', async () => {
    const failing: CaptureConfig = {
      ...config(),
      viewports: [640],
      states: {
        anon: {
          setup: async () => {
            throw new Error('no login');
          },
        },
      },
      pages: [{ id: 'home', path: '' }],
    };
    const result = await capture(failing, { outDir: tempDir() });

    expect(result.totals).toEqual({ ok: 0, failed: 0, skipped: 1 });
    expect(result.manifest.shots[0]).toMatchObject({
      status: 'skipped',
      reason: 'setup of state "anon" failed: no login',
    });
  });

  it("skips a state whose context can't be opened, and takes the other states", async () => {
    const outDir = tempDir();
    const result = await capture(
      {
        ...config(),
        viewports: [640],
        states: { anon: {}, user: { storageState: path.join(outDir, 'no-such-auth.json') } },
        pages: [{ id: 'home', path: '' }],
      },
      { outDir }
    );

    expect(result.manifest.shots).toMatchObject([
      { state: 'anon', status: 'ok' },
      { state: 'user', status: 'skipped', reason: expect.stringMatching(/^setup of state "user"/) },
    ]);
    expect(fs.existsSync(path.join(outDir, 'manifest.json'))).toBe(true);
  });

  it("records a page whose failure can't be written down, and takes the rest", async () => {
    const outDir = tempDir();
    // a folder where the failed page's error text goes: writing it fails
    fs.mkdirSync(path.join(outDir, 'anon', '640', 'gone.error.txt'), { recursive: true });
    const pages = [
      { id: 'home', path: '' },
      { id: 'gone', path: 'nowhere' },
      { id: 'about', path: 'about' },
    ];
    const result = await capture(
      { ...config(), viewports: [640], states: { anon: {} }, pages },
      { outDir }
    );

    expect(result.manifest.shots).toMatchObject([
      { id: 'home', status: 'ok' },
      { id: 'gone', status: 'failed' },
      { id: 'about', status: 'ok' },
    ]);
  });

  it("clears a skipped shot's files from the last run", async () => {
    const outDir = tempDir();
    const folder = path.join(outDir, 'anon', '640');
    fs.mkdirSync(folder, { recursive: true });

    for (const file of ['home.png', 'home.failed.png', 'home.error.txt']) {
      fs.writeFileSync(path.join(folder, file), 'last run');
    }

    const failing: CaptureConfig = {
      ...config(),
      viewports: [640],
      states: {
        anon: {
          setup: async () => {
            throw new Error('no login');
          },
        },
      },
      pages: [{ id: 'home', path: '' }],
    };
    await capture(failing, { outDir });

    expect(fs.readdirSync(folder)).toEqual([]);
  });

  it('takes only the states and sizes asked for', async () => {
    const result = await capture(config(), {
      outDir: tempDir(),
      states: ['user'],
      sizes: ['320x480'],
    });

    expect(result.manifest.shots.map((shot) => `${shot.state}/${shot.size}/${shot.id}`)).toEqual([
      'user/320x480/home',
      'user/320x480/private',
    ]);
  });

  it('adds to the tree at --out by default, and starts it anew with mode new', async () => {
    const outDir = tempDir();

    await capture(config(), { outDir, only: ['about'] });
    const added = await capture(config(), { outDir, only: ['about'], sizes: ['640'] });

    // the 320x480 shot is kept, with its record: the tree is the last shot of each
    expect(shotsOf(added.manifest)).toEqual(['anon/320x480/about', 'anon/640/about']);

    const anew = await capture(config(), { outDir, only: ['about'], sizes: ['640'], mode: 'new' });

    expect(shotsOf(anew.manifest)).toEqual(['anon/640/about']);
    expect(fs.existsSync(path.join(outDir, 'anon/320x480'))).toBe(false);
  });

  it('refuses a selection that leaves nothing to take', async () => {
    // about is taken in anon only
    await expect(
      capture(config(), { outDir: tempDir(), only: ['about'], states: ['user'] })
    ).rejects.toThrow('nothing to take: none of the pages is taken in state user');
  });

  it("refuses a state or size the config doesn't have", async () => {
    await expect(capture(config(), { outDir: tempDir(), states: ['admin'] })).rejects.toThrow(
      'unknown state "admin": the config has anon, user'
    );
    await expect(capture(config(), { outDir: tempDir(), sizes: ['1024'] })).rejects.toThrow(
      'unknown size "1024": the config has 640, 320x480'
    );
  });

  it('hides its elements without moving the layout, those shown while it scrolls too', async () => {
    const outDir = tempDir();
    const page = `<main>${block('ad', '#c00')}${block('box', '#00c')}</main><script>
      setTimeout(() => document.querySelector('main').insertAdjacentHTML('beforeend', '${block('late', '#0c0')}'), 50)
    </script>`;
    const site = http.createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(`<!doctype html><body style="margin:0">${page}</body>`);
    });
    await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));

    try {
      await capture(
        {
          baseUrl: `http://127.0.0.1:${(site.address() as AddressInfo).port}/`,
          viewports: [{ width: 200, height: 200 }],
          pages: [{ id: 'still', path: '', hide: ['.late'] }],
          stabilize: { scrolls: 1, scrollPauseMs: 200, settleMs: 0, hide: ['.ad'] },
        },
        { outDir }
      );
    } finally {
      await new Promise<void>((resolve) => site.close(() => resolve()));
    }

    const shot = loadPng(path.join(outDir, 'default', '200x200', 'still.png'));
    const color = (y: number) => [
      ...shot.data.subarray((y * shot.width + 50) * 4, (y * shot.width + 50) * 4 + 3),
    ];

    // the ad hidden in its place, the box below it where it was, the late block hidden as well
    expect([color(25), color(75), color(125)]).toEqual([
      [255, 255, 255],
      [0, 0, 204],
      [255, 255, 255],
    ]);
  });

  it("writes the manifest even when a context won't close", async () => {
    const outDir = tempDir();
    const real = await chromium.launch();
    // a browser whose contexts fail to close, as when a remote browser has gone away
    const browser = {
      newContext: async (options: object) => {
        const context = await real.newContext(options);

        return Object.assign(context, {
          close: async () => {
            await real.close();
            throw new Error('Target closed');
          },
        });
      },
    } as unknown as Browser;

    try {
      const result = await capture(
        {
          ...config(),
          viewports: [640],
          states: { anon: {} },
          pages: [{ id: 'about', path: 'about' }],
        },
        { outDir, browser }
      );

      expect(result.totals).toEqual({ ok: 1, failed: 0, skipped: 0 });
      expect(fs.existsSync(path.join(outDir, 'manifest.json'))).toBe(true);
    } finally {
      await real.close();
    }
  });

  it('refuses a size listed twice: its shots would overwrite each other', async () => {
    await expect(
      capture(
        { ...config(), viewports: [640, { width: 640, height: 900 }, 640] },
        { outDir: tempDir() }
      )
    ).rejects.toThrow('size "640" is listed twice');
  });

  it('fails a page that answers with an error status, unless it is allowed to', async () => {
    const pages = [
      { id: 'gone', path: 'nowhere' },
      { id: 'not-found', path: 'nowhere', allowErrorStatus: true },
    ];
    const result = await capture(
      { ...config(), viewports: [640], states: { anon: {} }, pages },
      { outDir: tempDir() }
    );

    expect(result.manifest.shots).toMatchObject([
      { id: 'gone', status: 'failed', step: 'goto', error: 'HTTP 404' },
      { id: 'not-found', status: 'ok' },
    ]);
  });
});

describe('capture helpers', () => {
  it("names a device's folder", () => {
    expect(slugify('iPhone 15 Pro Max')).toBe('iphone-15-pro-max');
  });

  it("joins a page's path to the base URL with or without its slash", () => {
    expect(pageUrl('https://site.test/app', 'about?x=1')).toBe('https://site.test/app/about?x=1');
    expect(pageUrl('https://site.test/app/', '/root')).toBe('https://site.test/root');
  });
});

describe('pagesTagged', () => {
  const pages = [
    { id: 'home', path: '', tags: ['smoke'] },
    { id: 'watch', path: 'watch', tags: ['player', 'smoke'] },
    { id: 'about', path: 'about' },
  ];

  it('takes the pages with any of the tags', () => {
    expect(pagesTagged(pages, ['player'])).toEqual(['watch']);
    expect(pagesTagged(pages, ['smoke', 'player'])).toEqual(['home', 'watch']);
  });

  it('says so when no page has a tag at all', () => {
    expect(() => pagesTagged([{ id: 'home', path: '' }], ['smoke'])).toThrow(
      'no page is tagged "smoke": no page in the config has tags'
    );
  });

  it('refuses a tag no page has', () => {
    expect(() => pagesTagged(pages, ['smoke', 'nope'])).toThrow(
      'no page is tagged "nope": the tags are smoke, player'
    );
  });
});

describe('validateConfig', () => {
  it('lists every problem at once', () => {
    const broken = {
      baseUrl: '',
      states: { anon: {} },
      pages: [
        { id: 'a b', path: '/' },
        { id: 'x', path: '/', states: ['admin'] },
        { id: 'x', path: '/' },
      ],
    };

    expect(() => validateConfig(broken)).toThrow(
      /baseUrl is required[\s\S]*"a b"[\s\S]*unknown state "admin"[\s\S]*"x" is used twice/
    );
  });

  it('reports a config of the wrong shape, instead of failing on it', () => {
    expect(() => validateConfig('nope')).toThrow('config: the config must be an object');
    expect(() =>
      validateConfig({ baseUrl: 'http://x/', pages: [null], matrix: { browsers: [null] } })
    ).toThrow(/page id "undefined"[\s\S]*matrix browser "undefined"/);
  });

  it('refuses an empty host: a browser without one runs here', () => {
    const matrix = { browsers: [{ name: 'edge', type: 'chromium' as const, host: '' }] };

    expect(() =>
      validateConfig({ baseUrl: 'http://x/', pages: [{ id: 'a', path: '' }], matrix })
    ).toThrow('matrix browser "edge" has an empty host: leave it out to run the browser here');
  });

  it('refuses tags that are not a list of names', () => {
    expect(() =>
      validateConfig({ baseUrl: 'http://x/', pages: [{ id: 'home', path: '', tags: 'smoke' }] })
    ).toThrow('page "home" has tags that are not a list of names');
  });

  it("checks the matrix's browsers", () => {
    const matrix = {
      browsers: [
        { name: 'edge', type: 'chromium' as const, host: 'vm' },
        { name: 'edge', type: 'safari' as never },
      ],
    };

    expect(() =>
      validateConfig({ baseUrl: 'http://x/', pages: [{ id: 'a', path: '' }], matrix })
    ).toThrow(/unknown host "vm"[\s\S]*"edge" is used twice[\s\S]*type "safari"/);
  });

  it('refuses names that are only dots: they would leave their folder', () => {
    const broken = {
      baseUrl: 'http://x/',
      states: { '.': {} },
      pages: [{ id: '..', path: '' }],
      matrix: { browsers: [{ name: '..', type: 'chromium' as const }] },
    };

    expect(() => validateConfig(broken)).toThrow(
      /page id "\.\."[\s\S]*matrix browser "\.\."[\s\S]*state "\."/
    );
  });

  it('refuses a matrix host named like a built-in one', () => {
    const matrix = {
      browsers: [{ name: 'edge', type: 'chromium' as const, host: 'docker' }],
      hosts: { docker: { wsEndpoint: 'ws://build-box:3000/' }, local: { wsEndpoint: 'ws://x:1/' } },
    };

    expect(() =>
      validateConfig({ baseUrl: 'http://x/', pages: [{ id: 'a', path: '' }], matrix })
    ).toThrow(/matrix host "docker" is built in[\s\S]*matrix host "local" is built in/);
  });
});
