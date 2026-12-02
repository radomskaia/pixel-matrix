// The verdict cache: each compared pair's result, kept between runs by verdictKey(). A lite report
// skips decoding a pair cached as PASS, which is most of a re-run's time.

import fs from 'node:fs';

import { isRecord } from '../shared/narrow.ts';

import type { Entry, Verdict, VerdictCache } from './compare.ts';

export const CACHE_NAME = '.pixel-matrix-cache.json';

function isVerdict(value: unknown): value is Verdict {
  return (
    isRecord(value) &&
    typeof value.ratio === 'number' &&
    typeof value.sizeChanged === 'boolean' &&
    typeof value.heightDelta === 'number'
  );
}

/** The cache in `file`: its verdicts, empty when there is none yet or it can't be read. */
export function readVerdictCache(file: string): VerdictCache {
  let cache: unknown;

  try {
    cache = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }

  if (!isRecord(cache)) {
    return {};
  }

  const verdicts: VerdictCache = {};

  for (const [key, value] of Object.entries(cache)) {
    if (isVerdict(value)) {
      verdicts[key] = value;
    }
  }

  return verdicts;
}

/**
 * This run's verdicts only: a shot recaptured or deleted since drops out, so the cache never grows
 * past one run.
 */
export function collectVerdicts(entries: Iterable<Entry>): VerdictCache {
  const verdicts: VerdictCache = {};

  for (const { verdict } of entries) {
    if (verdict) {
      const { key, ...result } = verdict;
      verdicts[key] = result;
    }
  }

  return verdicts;
}

export function writeVerdictCache(file: string, verdicts: VerdictCache): void {
  fs.writeFileSync(file, JSON.stringify(verdicts));
}

/** The part of a cache whose keys start with `prefix`: a worker gets its own column's only. */
export function cacheSlice(verdicts: VerdictCache, prefix: string): VerdictCache {
  return Object.fromEntries(Object.entries(verdicts).filter(([key]) => key.startsWith(prefix)));
}
