import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

import { type BrowserServer, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { CaptureConfig, MatrixConfig } from '../src/config.ts';
import { dockerEndpoint, dockerHost, dockerRunArgs } from '../src/matrix/hosts/docker.ts';
import { connectBrowser, hostOf } from '../src/matrix/hosts/host.ts';
import { endpointPort, ensureRemote } from '../src/matrix/hosts/remote.ts';
import { waitUntil } from '../src/matrix/hosts/run-server.ts';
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

  it('records the browsers of a host that is down, and goes on with the rest', async () => {
    const result = await captureMatrix(
      config({
        browsers: [
          { name: 'away', type: 'chromium', host: 'box' },
          { name: 'here', type: 'chromium' },
        ],
        // nothing listens there, and there is no start hook
        hosts: { box: { wsEndpoint: 'ws://127.0.0.1:9/', localhostAs: '10.0.0.2' } },
      }),
      { outDir: tempDir(), sites: ['candidate'] }
    );

    expect(result.runs).toMatchObject([
      {
        browser: 'away',
        // the site's address as that host would have seen it
        url: expect.stringMatching(/^http:\/\/10\.0\.0\.2:/),
        totals: null,
        error: expect.stringMatching(/nothing listens at/),
      },
      { browser: 'here', totals: { ok: 1 }, error: null },
    ]);
  });

  it("records a browser whose sizes can't be resolved, and goes on with the rest", async () => {
    const result = await captureMatrix(
      config({
        browsers: [
          { name: 'typo', type: 'chromium', devices: ['iPhone 99'] },
          { name: 'here', type: 'chromium' },
        ],
      }),
      { outDir: tempDir(), sites: ['candidate'] }
    );

    expect(result.runs).toMatchObject([
      { browser: 'typo', totals: null, error: 'unknown Playwright device "iPhone 99"' },
      { browser: 'here', totals: { ok: 1 } },
    ]);
  });

  it('refuses a selection that leaves nothing to take, before any browser', async () => {
    const anonOnly = {
      ...config({ browsers: [{ name: 'here', type: 'chromium' }] }),
      states: { anon: {}, user: {} },
      pages: [{ id: 'home', path: '', states: ['anon'] }],
    };

    await expect(captureMatrix(anonOnly, { outDir: tempDir(), states: ['user'] })).rejects.toThrow(
      'nothing to take: none of the pages is taken in state user'
    );
  });

  it("keeps a browser's last run when the next leaves it out, and drops it with mode new", async () => {
    const outDir = tempDir();
    const matrix = config({
      browsers: [
        { name: 'wide', type: 'chromium', viewports: [320, 640] },
        { name: 'narrow', type: 'chromium', viewports: [320] },
      ],
    });
    const columns = () =>
      fs
        .readdirSync(outDir)
        .filter((name) => name !== 'matrix.json')
        .sort();
    const summary = (): unknown =>
      JSON.parse(fs.readFileSync(path.join(outDir, 'matrix.json'), 'utf8'));

    await captureMatrix(matrix, { outDir, sites: ['candidate'] });
    await captureMatrix(matrix, { outDir, sites: ['candidate'], sizes: ['640'] });

    // narrow has no 640: its run of before stays; wide's is this run's, its tree holds both sizes
    expect(columns()).toEqual(['narrow', 'wide']);
    expect(fs.readdirSync(path.join(outDir, 'wide/candidate/default')).sort()).toEqual([
      '320',
      '640',
    ]);
    expect(summary()).toMatchObject({
      runs: [
        { browser: 'wide', site: 'candidate', totals: { ok: 1 } },
        { browser: 'narrow', site: 'candidate', totals: { ok: 1 } },
      ],
    });

    await captureMatrix(matrix, { outDir, sites: ['candidate'], sizes: ['640'], mode: 'new' });

    expect(fs.readdirSync(path.join(outDir, 'narrow'))).toEqual([]);
    expect(summary()).toMatchObject({
      runs: [{ browser: 'wide', site: 'candidate', totals: { ok: 1 } }],
    });
  });

  it('takes the sizes asked for in each browser that has them', async () => {
    const result = await captureMatrix(
      config({
        browsers: [
          { name: 'wide', type: 'chromium', viewports: [320, 640] },
          { name: 'narrow', type: 'chromium', viewports: [320] },
        ],
      }),
      { outDir: tempDir(), sites: ['candidate'], sizes: ['640'] }
    );

    expect(result.runs).toMatchObject([{ browser: 'wide', totals: { ok: 1 } }]);
    await expect(
      captureMatrix(config({ browsers: [{ name: 'here', type: 'chromium' }] }), {
        outDir: tempDir(),
        sizes: ['999'],
      })
    ).rejects.toThrow('unknown size "999": the browsers have 320');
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

    expect(hostOf(here!.host, matrix).urlFor('http://localhost:3000/a?b')).toBe(
      'http://localhost:3000/a?b'
    );
    expect(hostOf(docker!.host, matrix).urlFor('http://127.0.0.1:3000/a?b')).toBe(
      'http://host.docker.internal:3000/a?b'
    );
    expect(hostOf(windows!.host, matrix).urlFor('http://localhost/')).toBe('http://10.211.55.2/');
    expect(hostOf(windows!.host, matrix).urlFor('https://example.com/')).toBe(
      'https://example.com/'
    );
  });

  it("knows the Docker run-server's endpoint, and refuses an unknown browser", () => {
    expect(dockerEndpoint()).toBe('ws://127.0.0.1:3100/');
    expect(dockerEndpoint({ port: 4000 })).toBe('ws://127.0.0.1:4000/');
    expect(() => selectBrowsers(matrix, ['safari'])).toThrow(
      'unknown browser safari: the matrix has chromium, webkit, firefox'
    );
  });

  it('reports a browser it cannot reach as a rejected promise, not a throw', async () => {
    const connecting = connectBrowser(
      { name: 'x', type: 'chromium', host: 'vm' },
      { browsers: [], hosts: {} }
    );

    await expect(connecting).rejects.toThrow('host "vm" of browser "x" has no wsEndpoint');
  });

  it('waits until a check passes, and gives up when its time is out', async () => {
    let calls = 0;

    expect(await waitUntil(() => ++calls === 3, { timeoutMs: 1000, pollMs: 1 })).toBe(true);
    expect(calls).toBe(3);
    expect(await waitUntil(() => false, { timeoutMs: 20, pollMs: 5 })).toBe(false);
  });

  it('keeps the Docker defaults for settings left undefined', () => {
    expect(dockerRunArgs('1.65.2', { port: undefined })).toContain('127.0.0.1:3100:3100');
    expect(dockerEndpoint({ port: undefined })).toBe('ws://127.0.0.1:3100/');
  });

  it('stops the container when the run-server never comes up', async () => {
    // a docker stand-in: `run` starts, `logs` fails as for a container that exited, all calls logged
    const bin = tempDir();
    const calls = path.join(bin, 'calls.txt');
    fs.writeFileSync(
      path.join(bin, 'docker'),
      `#!/bin/sh\necho "$@" >> '${calls}'\n[ "$1" = logs ] && exit 1\nexit 0\n`,
      { mode: 0o755 }
    );
    const pathBefore = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${pathBefore}`;

    try {
      await expect(dockerHost().prepare(() => {})).rejects.toThrow(/container exited/);
    } finally {
      process.env.PATH = pathBefore;
    }

    expect(fs.readFileSync(calls, 'utf8')).toMatch(/^stop pixel-matrix-playwright$/m);
  });

  it('says so when there is no docker command at all', async () => {
    const pathBefore = process.env.PATH;
    process.env.PATH = tempDir();

    try {
      await expect(dockerHost().prepare(() => {})).rejects.toThrow(
        'docker run failed: the docker command could not be started'
      );
    } finally {
      process.env.PATH = pathBefore;
    }
  });

  it("takes a run-server's port from its endpoint, the scheme's own when none is given", () => {
    expect(endpointPort('ws://10.211.55.3:3000/')).toBe(3000);
    expect(endpointPort('ws://vm.local/')).toBe(80);
    expect(endpointPort('wss://grid.example/')).toBe(443);
  });

  it('runs a browser without a host here', () => {
    expect(hostOf(undefined, matrix).name).toBe('local');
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
