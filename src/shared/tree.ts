// A screenshot tree on disk: `<root>/<state>/<size>/<id>.png`, plus the `manifest.json` the capture
// writes next to it. The PNG files say which shots exist; the manifest adds what a file can't: the
// URL, the viewport, and why a shot failed or was skipped.

import fs from 'node:fs';
import path from 'node:path';

import { isRecord, toError } from './narrow.ts';

export const MANIFEST_NAME = 'manifest.json';

/** A failed capture leaves its own artifacts next to where its PNG would be */
export const FAILED_PNG_SUFFIX = '.failed.png';
export const ERROR_TEXT_SUFFIX = '.error.txt';

export type ShotStatus = 'ok' | 'failed' | 'skipped';

export interface Viewport {
  width: number;
  height: number;
}

export interface ShotRecord {
  id: string;
  state: string;
  /** the size folder: a width (`"1440"`) or a device's slug (`"iphone-15"`) */
  size: string;
  url: string | null;
  status: ShotStatus;
  viewport?: Viewport;
  deviceScaleFactor?: number;
  /** a failed shot: the step it failed at and the error */
  step?: string;
  error?: string;
  /** a skipped shot: why */
  reason?: string;
}

export interface Manifest {
  tool: 'pixel-matrix';
  version: 1;
  baseUrl: string | null;
  /** the states in the config's order, for a stable order in the report */
  states: string[];
  shots: ShotRecord[];
}

export interface ShotFile {
  state: string;
  size: string;
  id: string;
  png: string;
}

export function shotKey(state: string, size: string, id: string): string {
  return `${state}|${size}|${id}`;
}

/** The PNG path of a shot, without its extension: the failure artifacts share it. */
export function shotBase(root: string, state: string, size: string, id: string): string {
  return path.join(root, state, size, id);
}

const SHOT_STATUSES = new Set<unknown>(['ok', 'failed', 'skipped']);

function isShotRecord(value: unknown): value is ShotRecord {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.state === 'string' &&
    typeof value.size === 'string' &&
    SHOT_STATUSES.has(value.status)
  );
}

/** A manifest as capture writes it: its states and its shots' records */
function isManifest(value: unknown): value is Manifest {
  return (
    isRecord(value) &&
    Array.isArray(value.states) &&
    value.states.every((state) => typeof state === 'string') &&
    Array.isArray(value.shots) &&
    value.shots.every((shot) => isShotRecord(shot))
  );
}

/**
 * Reads a tree's manifest. A missing or broken one isn't fatal: the PNG walk still finds every
 * shot, the manifest only enriches them.
 */
export function readManifest(
  root: string,
  warn: (message: string) => void = console.warn
): Manifest | null {
  const file = path.join(root, MANIFEST_NAME);

  if (!fs.existsSync(file)) {
    return null;
  }

  try {
    const manifest: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));

    if (!isManifest(manifest)) {
      throw new Error('not a pixel-matrix manifest');
    }

    return manifest;
  } catch (error) {
    warn(`cannot read "${file}" (${toError(error).message}): going on from the PNG files alone`);

    return null;
  }
}

/**
 * What a run writes into a tree that has shots already: 'add' keeps the shots it doesn't take, so
 * the tree is the last shot of each; 'new' starts the tree anew, so it holds this run's alone.
 */
export type TreeMode = 'add' | 'new';

/** A folder name a tree's own files can have: an old manifest's names delete nothing outside it */
function isFolderName(name: string): boolean {
  return name !== '' && name !== '.' && name !== '..' && path.basename(name) === name;
}

/**
 * Removes a tree's shots (the folders of its states and those of the old manifest) and its
 * manifest, and nothing else: the root may hold other things.
 */
export function removeTree(root: string, states: string[]): void {
  const manifest = readManifest(root, () => {});
  const folders = new Set([
    ...states,
    ...(manifest?.states ?? []),
    ...(manifest?.shots ?? []).map((shot) => shot.state),
  ]);

  for (const folder of [...folders].filter((name) => isFolderName(name))) {
    fs.rmSync(path.join(root, folder), { recursive: true, force: true });
  }

  fs.rmSync(path.join(root, MANIFEST_NAME), { force: true });
}

/**
 * A run's manifest over the one before it: its shots replace theirs, the rest stay. The states
 * keep the order given (the config's), any other an old shot has after them.
 */
export function mergeManifests(
  previous: Manifest | null,
  next: Manifest,
  order: string[]
): Manifest {
  const shots = manifestRecords(previous);

  for (const shot of next.shots) {
    shots.set(shotKey(shot.state, shot.size, shot.id), shot);
  }

  const taken = new Set([...shots.values()].map((shot) => shot.state));
  const states = [...new Set([...order, ...(previous?.states ?? []), ...next.states])].filter(
    (state) => taken.has(state)
  );

  return { ...next, states, shots: [...shots.values()] };
}

export function manifestRecords(manifest: Manifest | null): Map<string, ShotRecord> {
  const records = new Map<string, ShotRecord>();

  for (const shot of manifest?.shots ?? []) {
    records.set(shotKey(shot.state, shot.size, shot.id), shot);
  }

  return records;
}

/** Every `<state>/<size>/<id>.png` under a root, failure artifacts left out. */
export function walkTree(root: string): Map<string, ShotFile> {
  const shots = new Map<string, ShotFile>();

  if (!fs.existsSync(root)) {
    return shots;
  }

  for (const state of subfolders(root)) {
    for (const size of subfolders(path.join(root, state))) {
      const folder = path.join(root, state, size);

      for (const file of fs.readdirSync(folder)) {
        if (!file.endsWith('.png') || file.endsWith(FAILED_PNG_SUFFIX)) {
          continue;
        }

        const id = file.slice(0, -'.png'.length);
        shots.set(shotKey(state, size, id), { state, size, id, png: path.join(folder, file) });
      }
    }
  }

  return shots;
}

function subfolders(folder: string): string[] {
  return fs
    .readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/** Widest first; device slugs after the widths, by name. */
export function compareSizes(first: string, second: string): number {
  const firstWidth = widthOf(first);
  const secondWidth = widthOf(second);

  if (firstWidth !== null && secondWidth !== null) {
    return secondWidth - firstWidth;
  }

  if (firstWidth !== null) {
    return -1;
  }

  if (secondWidth !== null) {
    return 1;
  }

  return compareText(first, second);
}

/** Orders text by its characters, not by a locale: the same order on every machine. */
export function compareText(first: string, second: string): number {
  if (first === second) {
    return 0;
  }

  return first < second ? -1 : 1;
}

/** A size folder's width when it is a plain width, null for a device. */
export function widthOf(size: string): number | null {
  return /^\d+$/.test(size) ? Number(size) : null;
}

/** The total size of the PNG files under a folder: how much work comparing it takes. */
export function treeBytes(folder: string): number {
  let bytes = 0;

  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const file = path.join(folder, entry.name);

    if (entry.isDirectory()) {
      bytes += treeBytes(file);
    } else if (entry.name.endsWith('.png')) {
      bytes += fs.statSync(file).size;
    }
  }

  return bytes;
}
