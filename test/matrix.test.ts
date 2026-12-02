import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

import { type BrowserServer, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { CaptureConfig, MatrixConfig } from '../src/config.ts';
import { dockerRunArgs, ensureRemote, serverEndpoint, urlFromHost } from '../src/matrix/connect.ts';
import { setupArguments } from '../src/matrix/hosts/windows-setup.ts';
import { browserConfig, captureMatrix, probeMatrix, selectBrowsers } from '../src/matrix/matrix.ts';

import { tempDir } from './helpers.ts';

let site: http.Server;
let origin: string;
// a run-server stand-in: a Playwright browser server on this machine, reached by its ws endpoint
let runServer: BrowserServer;

beforeAll(async () => {
  site = http.createServer((request, response) => {
    const color = request.url?.startsWith('/v2') ? '#c00' : '#123';
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(
      `<!doctype html><body style="margin:0"><h1 style="color:${color}">Home</h1></body>`
    );
  });
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  runServer = await chromium.launchServer();
});

afterAll(async () => {
  await runServer.close();
  await new Promise<void>((resolve) => site.close(() => resolve()));
});

const config = (matrix: MatrixConfig): CaptureConfig => ({
  baseUrl: `${origin}/v1/`,
  viewports: [320],
  pages: [{ id: 'home', path: '', ready: 'h1' }],
  stabilize: { scrolls: 0, settleMs: 0 },
  timeout: 5000,
  matrix: { candidateUrl: `${origin}/v2/`, ...matrix },
});

describe('captureMatrix', () => {
  it("takes baseline and candidate in each browser, here and on a run-server, as the report's tree", async () => {
    const outDir = tempDir();
    const result = await captureMatrix(
      config({
        browsers: [
          { name: 'here', type: 'chromium' },
          { name: 'remote', type: 'chromium', host: 'box' },
        ],
        hosts: { box: { wsEndpoint: runServer.wsEndpoint() } },
      }),
      { outDir }
    );

    expect(result.runs.map((run) => [run.browser, run.site, run.totals?.ok])).toEqual([
      ['here', 'baseline', 1],
      ['here', 'candidate', 1],
      ['remote', 'baseline', 1],
      ['remote', 'candidate', 1],
    ]);

    for (const column of ['here', 'remote']) {
      for (const side of ['baseline', 'candidate']) {
        expect(fs.existsSync(path.join(outDir, column, side, 'default', '320', 'home.png'))).toBe(
          true
        );
      }
    }

    expect(JSON.parse(fs.readFileSync(result.summaryFile, 'utf8')).runs).toHaveLength(4);
  });

  it("records a browser it can't get and goes on with the rest", async () => {
    const result = await captureMatrix(
      config({
        // something listens there, but not a run-server
        browsers: [
          { name: 'broken', type: 'chromium', host: 'box' },
          { name: 'here', type: 'chromium' },
        ],
        hosts: { box: { wsEndpoint: origin.replace('http', 'ws') } },
      }),
      { outDir: tempDir(), sites: ['candidate'] }
    );

    expect(result.runs).toMatchObject([
      { browser: 'broken', totals: null, error: expect.any(String) },
      { browser: 'here', totals: { ok: 1 }, error: null },
    ]);
  });

  it("stops before capturing when a site doesn't answer", async () => {
    const broken = config({
      browsers: [{ name: 'here', type: 'chromium' }],
      candidateUrl: 'http://127.0.0.1:9/',
    });
    await expect(captureMatrix(broken, { outDir: tempDir() })).rejects.toThrow(
      /127\.0\.0\.1:9\/ doesn't answer/
    );
  });

  it('probes: one screenshot of each site in each browser', async () => {
    const outDir = tempDir();
    const results = await probeMatrix(config({ browsers: [{ name: 'here', type: 'chromium' }] }), {
      outDir,
    });

    expect(results).toEqual([
      { browser: 'here', site: 'baseline', ok: true, error: null },
      { browser: 'here', site: 'candidate', ok: true, error: null },
    ]);
    expect(fs.readdirSync(path.join(outDir, 'probe')).sort()).toEqual([
      'here-baseline.png',
      'here-candidate.png',
    ]);
  });
});

describe('matrix planning', () => {
  const matrix: MatrixConfig = {
    browsers: [
      { name: 'chromium', type: 'chromium' },
      { name: 'webkit', type: 'webkit', host: 'docker' },
      { name: 'firefox', type: 'firefox', host: 'windows', viewports: [375, 1440] },
    ],
    hosts: { windows: { wsEndpoint: 'ws://10.211.55.3:3000/', localhostAs: '10.211.55.2' } },
  };
  const withDevices: CaptureConfig = {
    baseUrl: 'http://localhost:3000/',
    pages: [],
    viewports: [1280],
    devices: ['iPhone 13', 'Pixel 7'],
    matrix,
  };

  it('takes a phone only in its own engine, unless told otherwise', async () => {
    const [chromiumBrowser, webkitBrowser, firefoxBrowser] = matrix.browsers;

    const chromiumConfig = await browserConfig(withDevices, chromiumBrowser!);
    const webkitConfig = await browserConfig(withDevices, webkitBrowser!);

    expect(chromiumConfig.devices).toEqual(['Pixel 7']);
    expect(webkitConfig.devices).toEqual(['iPhone 13']);
    expect(await browserConfig(withDevices, firefoxBrowser!)).toMatchObject({
      browser: 'firefox',
      devices: [],
      viewports: [375, 1440],
    });

    const anyEngine = { ...withDevices, matrix: { ...matrix, devicesInOwnEngine: false } };
    const anyEngineConfig = await browserConfig(anyEngine, firefoxBrowser!);

    expect(anyEngineConfig.devices).toEqual(['iPhone 13', 'Pixel 7']);
  });

  it("shows each host this machine's localhost at the address it has there", () => {
    const [here, docker, windows] = matrix.browsers;

    expect(urlFromHost('http://localhost:3000/a?b', here!, matrix)).toBe(
      'http://localhost:3000/a?b'
    );
    expect(urlFromHost('http://127.0.0.1:3000/a?b', docker!, matrix)).toBe(
      'http://host.docker.internal:3000/a?b'
    );
    expect(urlFromHost('http://localhost/', windows!, matrix)).toBe('http://10.211.55.2/');
    expect(urlFromHost('https://example.com/', windows!, matrix)).toBe('https://example.com/');
  });

  it("knows each host's run-server", () => {
    expect(matrix.browsers.map((browser) => serverEndpoint(browser, matrix))).toEqual([
      null,
      'ws://127.0.0.1:3100/',
      'ws://10.211.55.3:3000/',
    ]);
    expect(() => selectBrowsers(matrix, ['safari'])).toThrow(
      'unknown browser safari: the matrix has chromium, webkit, firefox'
    );
  });

  it("starts Playwright's image of the same version, on the loopback only", () => {
    const args = dockerRunArgs('1.65.2', { port: 4000 });

    expect(args).toContain('127.0.0.1:4000:4000');
    expect(args).toContain('mcr.microsoft.com/playwright:v1.65.2-noble');
    expect(args.at(-1)).toBe('npx -y playwright@1.65.2 run-server --port 4000 --host 0.0.0.0');
  });

  it('fails fast on a remote host that is down and has no start hook', async () => {
    await expect(ensureRemote('windows', { wsEndpoint: 'ws://127.0.0.1:9/' })).rejects.toThrow(
      /nothing listens at ws:\/\/127\.0\.0\.1:9\//
    );
  });

  it('passes the Windows setup its parameters, quoted for PowerShell', () => {
    expect(
      setupArguments('1.65.2', {
        port: 3000,
        allowFrom: ['10.211.55.2'],
        user: String.raw`PC\o'neil`,
      })
    ).toBe(
      String.raw`-PlaywrightVersion '1.65.2' -Port 3000 -AllowFrom @('10.211.55.2') -User 'PC\o''neil'`
    );
  });
});
