export const BATCH_PROXY_CHECK_CONCURRENCY = 5;
export const BATCH_PROXY_MODAL_CHECK_CONCURRENCY = 6;

/**
 * Runs up to `concurrency` workers in parallel over `items` using a sliding window:
 * whenever any worker finishes an item, it immediately pulls the next index until
 * all items are consumed or `signal` is aborted.
 */
export async function runConcurrencyPool<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  if (!items.length || signal?.aborted) return;
  const limit = Math.max(1, Math.min(Math.floor(concurrency) || 1, items.length));
  let nextIdx = 0;

  const runWorker = async () => {
    while (!signal?.aborted) {
      const idx = nextIdx++;
      if (idx >= items.length) break;
      await worker(items[idx]!, idx);
    }
  };

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
}
