// Playwright's run-server in a Docker container this tool starts for the run and stops after it, on
// this machine's loopback only. The container sees this machine as host.docker.internal.

import { spawnSync } from 'node:child_process';

import type { DockerHost } from '../../config.ts';

import type { Host } from './host.ts';
import {
  connectToServer,
  DEFAULT_START_TIMEOUT_MS,
  playwrightVersion,
  POLL_MS,
  rewriteLocalhost,
  waitUntil,
} from './run-server.ts';

export const DOCKER_HOST = 'docker';

/** The run-server is published on this machine's loopback only */
const LOOPBACK = '127.0.0.1';
/** How a container reaches the machine it runs on */
const DOCKER_HOST_ALIAS = 'host.docker.internal';
/** What the run-server logs once it accepts connections */
const RUN_SERVER_READY = /Listening on/;

const DOCKER_DEFAULTS: Required<DockerHost> = {
  image: 'mcr.microsoft.com/playwright',
  flavor: 'noble',
  // not 3000, where the app under test often is
  port: 3100,
  containerName: 'pixel-matrix-playwright',
  localhostAs: DOCKER_HOST_ALIAS,
};

/** The config's settings over the defaults; a setting left undefined keeps its default */
function dockerSettings(docker: DockerHost = {}): Required<DockerHost> {
  const given = Object.fromEntries(
    Object.entries(docker).filter(([, value]) => value !== undefined)
  );

  return { ...DOCKER_DEFAULTS, ...given };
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
    `${LOOPBACK}:${port}:${port}`,
    // Docker Desktop knows host.docker.internal by itself; a Linux host needs it mapped
    '--add-host',
    `${DOCKER_HOST_ALIAS}:host-gateway`,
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

/** Starts the run-server container and waits until it listens. */
async function startDocker(
  docker: DockerHost = {},
  timeoutMs = DEFAULT_START_TIMEOUT_MS
): Promise<void> {
  const { containerName } = dockerSettings(docker);

  // a container left by an interrupted run holds the name and the port
  spawnSync('docker', ['rm', '-f', containerName], { stdio: 'ignore' });

  const run = spawnSync('docker', dockerRunArgs(playwrightVersion(), docker), {
    stdio: ['ignore', 'ignore', 'inherit'],
  });

  if (run.error) {
    throw new Error(
      `docker run failed: the docker command could not be started (${run.error.message}): is Docker installed?`
    );
  }

  if (run.status !== 0) {
    throw new Error(`docker run failed (exit ${run.status}): is Docker running?`);
  }

  // not a TCP probe: Docker Desktop accepts on a published port before anything listens inside
  const isReady = () => {
    const logs = spawnSync('docker', ['logs', containerName], { encoding: 'utf8' });

    if (RUN_SERVER_READY.test(`${logs.stdout}${logs.stderr}`)) {
      return true;
    }

    if (logs.status !== 0) {
      throw new Error(`the run-server container exited: ${logs.stderr.trim()}`);
    }

    return false;
  };

  try {
    if (!(await waitUntil(isReady, { timeoutMs, pollMs: POLL_MS }))) {
      throw new Error(
        `the run-server didn't start within ${timeoutMs / 1000}s: docker logs ${containerName}`
      );
    }
  } catch (error) {
    // the container is up, its run-server isn't: nothing would stop it after a failed prepare
    stopDocker(docker);
    throw error;
  }
}

/** Stops the run-server container; never throws, it runs in a finally. */
function stopDocker(docker: DockerHost = {}): void {
  spawnSync('docker', ['stop', dockerSettings(docker).containerName], { stdio: 'ignore' });
}

export function dockerEndpoint(docker: DockerHost = {}): string {
  return `ws://${LOOPBACK}:${dockerSettings(docker).port}/`;
}

export function dockerHost(docker: DockerHost = {}): Host {
  const endpoint = dockerEndpoint(docker);

  return {
    name: DOCKER_HOST,
    async prepare(log) {
      log('[docker] starting the Playwright run-server…');
      await startDocker(docker);
      log('[docker] up');
    },
    urlFor: (url) => rewriteLocalhost(url, dockerSettings(docker).localhostAs),
    connect: (browser) => connectToServer(endpoint, browser),
    release(log) {
      log('[docker] stopping');
      stopDocker(docker);
    },
  };
}
