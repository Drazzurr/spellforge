/**
 * Spellforge frame catalog: runs catalog jobs in module Workers (browser).
 *
 * Jobs are spread over a few Workers. Each Worker takes one batch and is terminated when it
 * finishes. A watchdog terminates a Worker whose current file runs longer than `fileTimeoutMs`;
 * that file is reported as failed and the rest of its batch continues in a fresh Worker.
 */

const DEFAULT_FILE_TIMEOUT_MS = 5000;

export function createWorkerEvaluator({
  workerUrl = new URL('./worker.js', import.meta.url),
  workers,
  fileTimeoutMs = DEFAULT_FILE_TIMEOUT_MS,
  config = {},
} = {}) {
  const hw = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 4;
  const count = Math.max(1, Math.min(workers || Math.min(4, hw), 8));
  const live = new Set();

  function runBatch(batch, onResult, signal) {
    return new Promise((resolve) => {
      let queue = batch.slice();
      let worker = null;
      let timer = null;
      const stop = () => {
        clearTimeout(timer);
        if (worker) {
          worker.terminate();
          live.delete(worker);
          worker = null;
        }
      };
      const finish = () => {
        stop();
        resolve();
      };
      const arm = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          // The file at the head of the queue did not finish in time.
          const job = queue.shift();
          stop();
          if (job) onResult(job, { errors: [`${job.name}: timed out after ${fileTimeoutMs} ms`], failed: true });
          start();
        }, fileTimeoutMs);
      };
      const start = () => {
        if (!queue.length) return finish();
        if (signal && signal.aborted) return finish();
        worker = new Worker(workerUrl, { type: 'module', name: 'spellforge-catalog' });
        live.add(worker);
        worker.onmessage = (e) => {
          const m = e.data || {};
          if (m.type === 'result') {
            const at = queue.findIndex((j) => j.name === m.name);
            const job = at >= 0 ? queue.splice(at, 1)[0] : { name: m.name };
            onResult(job, m.result);
            arm();
          } else if (m.type === 'done') {
            finish();
          } else if (m.type === 'error') {
            for (const job of queue) onResult(job, { errors: [`${job.name}: ${m.message}`], failed: true });
            queue = [];
            finish();
          }
        };
        worker.onerror = (e) => {
          if (e && e.preventDefault) e.preventDefault();
          const job = queue.shift();
          if (job) onResult(job, { errors: [`${job.name}: worker error ${(e && e.message) || ''}`.trim()], failed: true });
          stop();
          start();
        };
        arm();
        worker.postMessage({ jobs: queue, config });
      };
      if (signal) signal.addEventListener('abort', finish, { once: true });
      start();
    });
  }

  return {
    async run(jobs, onResult, { signal } = {}) {
      const batches = Array.from({ length: Math.min(count, jobs.length) }, () => []);
      jobs.forEach((job, i) => batches[i % batches.length].push(job));
      await Promise.all(batches.map((b) => runBatch(b, onResult, signal)));
    },
    close() {
      for (const w of live) w.terminate();
      live.clear();
    },
  };
}
