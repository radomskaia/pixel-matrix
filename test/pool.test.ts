import { describe, expect, it } from 'vitest';

import { runPool } from '../src/shared/pool.ts';

describe('runPool', () => {
  it("keeps the results in the tasks' order and runs no more than `jobs` at once", async () => {
    let running = 0;
    let peak = 0;
    const started: string[] = [];

    const results = await runPool(
      [
        { input: 'light', weight: 1 },
        { input: 'heavy', weight: 9 },
        { input: 'medium', weight: 5 },
      ],
      2,
      async (input) => {
        started.push(input);
        running++;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running--;

        return input.toUpperCase();
      }
    );

    expect(results).toEqual(['LIGHT', 'HEAVY', 'MEDIUM']);
    expect(started).toEqual(['heavy', 'medium', 'light']);
    expect(peak).toBe(2);
  });

  it('rejects on the first failure', async () => {
    await expect(
      runPool([{ input: 1, weight: 1 }], 4, async () => {
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');
  });
});
