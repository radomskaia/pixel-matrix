// Where a matrix browser runs, and how to reach it. Each kind of host is a module of its own behind
// this interface: launched on this machine (local.ts), in a Docker container this tool starts
// (docker.ts), or in a run-server on another machine (remote.ts). Each sees the sites at its own
// addresses.

import type { Browser } from 'playwright';

import type { MatrixBrowser, MatrixConfig } from '../../config.ts';

import { DOCKER_HOST, dockerHost } from './docker.ts';
import { LOCAL_HOST, localHost } from './local.ts';
import { remoteHost } from './remote.ts';

export { DOCKER_HOST } from './docker.ts';
export { LOCAL_HOST } from './local.ts';

export interface Host {
  /** for logs: 'local', 'docker', or the name in `matrix.hosts` */
  readonly name: string;
  /** once per run, before any browser: start or wake what the browsers need */
  prepare(log: (message: string) => void): Promise<void>;
  /** a URL as a browser on this host sees it */
  urlFor(url: string): string;
  connect(browser: MatrixBrowser): Promise<Browser>;
  /** undoes prepare; never throws, it runs in a finally */
  release(log: (message: string) => void): void;
}

/** The host a browser names: 'local' (by default), 'docker', or a name in `matrix.hosts`. */
export function hostOf(name: string | undefined, matrix: MatrixConfig): Host {
  const host = name ?? LOCAL_HOST;

  if (host === LOCAL_HOST) {
    return localHost();
  }

  if (host === DOCKER_HOST) {
    return dockerHost(matrix.docker);
  }

  return remoteHost(host, matrix.hosts?.[host]);
}

/** Launches the browser here, or connects to its run-server. */
export async function connectBrowser(
  browser: MatrixBrowser,
  matrix: MatrixConfig
): Promise<Browser> {
  return hostOf(browser.host, matrix).connect(browser);
}
