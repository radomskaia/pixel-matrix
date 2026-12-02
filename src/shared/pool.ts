// A small pool: `jobs` runners take tasks from one queue, heaviest first, so no big task is left
// running alone at the end while the other runners idle.

export interface PoolTask<T> {
  input: T;
  /** relative cost: the queue starts with the largest */
  weight: number;
}

/**
 * Runs every task with at most `jobs` at once. The results keep the tasks' order, whatever order
 * they finish in. The first failure rejects the whole run.
 */
export async function runPool<T, R>(
  tasks: Array<PoolTask<T>>,
  jobs: number,
  run: (input: T) => Promise<R>
): Promise<R[]> {
  const results = Array.from<R>({ length: tasks.length });
  const queue = tasks
    .map((task, index) => ({ ...task, index }))
    .sort((first, second) => second.weight - first.weight);

  const runner = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      results[next.index] = await run(next.input);
    }
  };

  await Promise.all(Array.from({ length: Math.max(1, Math.min(jobs, tasks.length)) }, runner));

  return results;
}
