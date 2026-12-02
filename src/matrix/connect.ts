// Where a matrix browser runs, and how to reach it: launched on this machine, in Playwright's run-server
// inside a Docker container this tool starts, or in a run-server on another machine (a Windows VM, a
// Mac on the network). Each host sees the sites at its own addresses, so localhost is rewritten.

import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import net from 'node:net';

import type { Browser } from 'playwright';

import { importPlaywright } from '../capture/capture.ts';
import type { DockerHost, MatrixBrowser, MatrixConfig, RemoteHost } from '../config.ts';
import { hasVersion } from '../shared/narrow.ts';

export const LOCAL_HOST = 'local';
export const DOCKER_HOST = 'docker';

const DOCKER_DEFAULTS: Required<DockerHost> = {
  image: 'mcr.microsoft.com/playwright',
  flavor: 'noble',
  // not 3000, where the app under test often is
  port: 3100,
  containerName: 'pixel-matrix-playwright',
  localhostAs: 'host.docker.internal',
};

const LOCALHOST_NAMES = new Set(['localhost', '127.0.0.1', '[::1]', '0.0.0.0']);
const POLL_MS = 1000;
const DEFAULT_START_TIMEOUT_MS = 180_000;

export function dockerSettings(docker: DockerHost = {}): Required<DockerHost> {
  return { ...DOCKER_DEFAULTS, ...docker };
}

/** The Playwright version the run-servers must have: the client and the server must match. */
export function playwrightVersion(): string {
  const packageJson: unknown = createRequire(import.meta.url)('playwright/package.json');

  if (!hasVersion(packageJson)) {
    throw new Error("Playwright's package.json has no version");
  }

  return packageJson.version;
}

/** The address a host sees this machine at; none for this machine itself */
function hostLocalhostAs(host: string, matrix: MatrixConfig): string | undefined {
  if (host === LOCAL_HOST) {
    return undefined;
  }

  if (host === DOCKER_HOST) {
    return dockerSettings(matrix.docker).localhostAs;
  }

  return matrix.hosts?.[host]?.localhostAs;
}

/** A URL as the browser's host sees it: this machine's localhost under the address it has there. */
export function urlFromHost(url: string, browser: MatrixBrowser, matrix: MatrixConfig): string {
  const localhostAs = hostLocalhostAs(browser.host ?? LOCAL_HOST, matrix);
  const parsed = new URL(url);

  if (!localhostAs || !LOCALHOST_NAMES.has(parsed.hostname)) {
    return url;
  }

  parsed.hostname = localhostAs;

  return parsed.href;
}

/** The run-server a browser connects to, or null for one launched here. */
export function serverEndpoint(browser: MatrixBrowser, matrix: MatrixConfig): string | null {
  const host = browser.host ?? LOCAL_HOST;

  if (host === LOCAL_HOST) {
    return null;
  }

  if (host === DOCKER_HOST) {
    return `ws://127.0.0.1:${dockerSettings(matrix.docker).port}/`;
  }

  const remote = matrix.hosts?.[host];

  if (!remote?.wsEndpoint) {
    throw new Error(`host "${host}" of browser "${browser.name}" has no wsEndpoint`);
  }

  return remote.wsEndpoint;
}

/** Launches the browser here, or connects to its run-server. */
export async function connectBrowser(
  browser: MatrixBrowser,
  matrix: MatrixConfig
): Promise<Browser> {
  const playwright = await importPlaywright();
  const browserType = playwright[browser.type];
  const endpoint = serverEndpoint(browser, matrix);

  if (!endpoint) {
    return browserType.launch(browser.channel ? { channel: browser.channel } : {});
  }

  // a branded channel reaches the run-server as its launch options
  const headers = browser.channel
    ? { 'x-playwright-launch-options': JSON.stringify({ channel: browser.channel }) }
    : undefined;

  return browserType.connect(endpoint, headers ? { headers } : {});
}

/** `docker run` arguments of Playwright's run-server for this version. */
export function dockerRunArgs(version: string, docker: DockerHost = {}): string[] {
  const { image, flavor, port, containerName } = dockerSettings(docker);

  return [
    'run',
    '-d',
    '--rm',
    '--init',
    '--name',
    containerName,
    // this machine's loopback only: the run-server has no auth, and a browser launched there with
    // any flags amounts to running programs
    '-p',
    `127.0.0.1:${port}:${port}`,
    // Docker Desktop knows host.docker.internal by itself; a Linux host needs it mapped
    '--add-host',
    'host.docker.internal:host-gateway',
    '--user',
    'pwuser',
    '--workdir',
    '/home/pwuser',
    `${image}:v${version}-${flavor}`,
    '/bin/sh',
    '-c',
    `npx -y playwright@${version} run-server --port ${port} --host 0.0.0.0`,
  ];
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Starts the run-server container and waits until it listens. */
export async function startDocker(
  docker: DockerHost = {},
  timeoutMs = DEFAULT_START_TIMEOUT_MS
): Promise<void> {
  const { containerName } = dockerSettings(docker);

  // a container left by an interrupted run holds the name and the port
  spawnSync('docker', ['rm', '-f', containerName], { stdio: 'ignore' });

  const run = spawnSync('docker', dockerRunArgs(playwrightVersion(), docker), {
    stdio: ['ignore', 'ignore', 'inherit'],
  });

  if (run.status !== 0) {
    throw new Error(`docker run failed (exit ${run.status}): is Docker running?`);
  }

  // not a TCP probe: Docker Desktop accepts on a published port before anything listens inside
  const deadline = performance.now() + timeoutMs;

  while (performance.now() < deadline) {
    const logs = spawnSync('docker', ['logs', containerName], { encoding: 'utf8' });

    if (/Listening on/.test(`${logs.stdout}${logs.stderr}`)) {
      return;
    }

    if (logs.status !== 0) {
      throw new Error(`the run-server container exited: ${logs.stderr.trim()}`);
    }

    await sleep(POLL_MS);
  }

  throw new Error(
    `the run-server didn't start within ${timeoutMs / 1000}s: docker logs ${containerName}`
  );
}

/** Stops the run-server container; never throws, it runs in a finally. */
export function stopDocker(docker: DockerHost = {}): void {
  spawnSync('docker', ['stop', dockerSettings(docker).containerName], { stdio: 'ignore' });
}

/** Whether something accepts at the endpoint's port. */
export function isListening(endpoint: string, timeoutMs = 5000): Promise<boolean> {
  const { hostname, port } = new URL(endpoint);

  return new Promise((resolve) => {
    const socket = net.connect(Number(port), hostname.replaceAll(/^\[|\]$/g, ''));
    socket.setTimeout(timeoutMs, () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

/** Makes sure a remote run-server listens: starts it by its hook when it doesn't, and waits. */
export async function ensureRemote(name: string, remote: RemoteHost): Promise<void> {
  if (await isListening(remote.wsEndpoint)) {
    return;
  }

  if (!remote.start) {
    throw new Error(
      `nothing listens at ${remote.wsEndpoint} (host "${name}"): start its run-server, or give the host a start hook`
    );
  }

  await remote.start();

  const timeoutMs = remote.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS;
  const deadline = performance.now() + timeoutMs;

  while (performance.now() < deadline) {
    if (await isListening(remote.wsEndpoint)) {
      return;
    }

    await sleep(POLL_MS * 2);
  }

  throw new Error(
    `the run-server of host "${name}" didn't come up at ${remote.wsEndpoint} within ${timeoutMs / 1000}s`
  );
}

export const SETUP_TASK_NAME = 'Playwright run-server';

/**
 * A host's start hook for a Parallels Windows VM set up by `pixel-matrix setup-windows`: runs its
 * scheduled task. The VM must be running, with someone logged on.
 */
export function startParallelsTask(vm: string, task = SETUP_TASK_NAME): () => void {
  return () => {
    const run = spawnSync('prlctl', ['exec', vm, 'schtasks', '/run', '/tn', task], {
      encoding: 'utf8',
    });

    if (run.status !== 0) {
      throw new Error(
        `prlctl exec failed (exit ${run.status}): is the VM "${vm}" running, with someone logged on and set up?`
      );
    }
  };
}
