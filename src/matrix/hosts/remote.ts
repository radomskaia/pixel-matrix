// Playwright's run-server on another machine (a Windows VM, a Mac on the network): checked before
// the run, started by the host's hook when it is down. It sees this machine at `localhostAs`.

import { spawnSync } from 'node:child_process';
import net from 'node:net';

import type { MatrixBrowser, RemoteHost } from '../../config.ts';

import type { Host } from './host.ts';
import {
  connectToServer,
  DEFAULT_START_TIMEOUT_MS,
  POLL_MS,
  rewriteLocalhost,
  waitUntil,
} from './run-server.ts';

/** How long a TCP connect to another machine may take before it counts as down */
const CONNECT_TIMEOUT_MS = 5000;
/** A probe of another machine goes over the network: half as often as a local one */
const REMOTE_POLL_MS = 2 * POLL_MS;
/** The scheduled task `setup-windows` registers; must match $TaskName in windows/setup.ps1 */
const SETUP_TASK_NAME = 'Playwright run-server';

/** The ports a URL leaves out: its scheme's own */
const DEFAULT_PORTS: Record<string, number> = { 'ws:': 80, 'wss:': 443 };

/** The port a run-server listens on: the endpoint's, or its scheme's when the URL leaves it out */
export function endpointPort(endpoint: string): number {
  const { protocol, port } = new URL(endpoint);

  return port ? Number(port) : (DEFAULT_PORTS[protocol] ?? 80);
}

/** Whether something accepts at the endpoint's port. */
function isListening(endpoint: string): Promise<boolean> {
  const { hostname } = new URL(endpoint);

  return new Promise((resolve) => {
    const socket = net.connect(endpointPort(endpoint), hostname.replaceAll(/^\[|\]$/g, ''));
    socket.setTimeout(CONNECT_TIMEOUT_MS, () => {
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
  const listening = await waitUntil(() => isListening(remote.wsEndpoint), {
    timeoutMs,
    pollMs: REMOTE_POLL_MS,
  });

  if (!listening) {
    throw new Error(
      `the run-server of host "${name}" didn't come up at ${remote.wsEndpoint} within ${timeoutMs / 1000}s`
    );
  }
}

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

/** A host of `matrix.hosts`; `remote` is missing only for a name the config doesn't have. */
export function remoteHost(name: string, remote: RemoteHost | undefined): Host {
  const configured = (browser?: MatrixBrowser): RemoteHost => {
    if (!remote?.wsEndpoint) {
      const of = browser ? ` of browser "${browser.name}"` : '';

      throw new Error(`host "${name}"${of} has no wsEndpoint`);
    }

    return remote;
  };

  return {
    name,
    async prepare(log) {
      const settings = configured();
      log(`[${name}] checking its run-server…`);
      await ensureRemote(name, settings);
    },
    urlFor: (url) => rewriteLocalhost(url, remote?.localhostAs),
    connect: async (browser) => connectToServer(configured(browser).wsEndpoint, browser),
    release: () => {},
  };
}
