/**
 * Spellforge frame catalog: Node entry (tests and build scripts).
 *
 * Runs the Card Conjurer data files in a `vm` context instead of a Worker. The vm context is
 * a separate global with only the sandbox's stand-ins in it (no require, no process, no fetch).
 * It is used on trusted local files only; the browser path (worker.js) is the isolated one.
 */
import vm from 'node:vm';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { sandboxBootstrapSource } from './sandbox.js';
import { buildCatalog } from './build.js';

const RUN_TIMEOUT_MS = 2000;

/** A sandbox (see driver.js) backed by a fresh vm context. */
export function createNodeSandbox({ timeoutMs = RUN_TIMEOUT_MS, localStorage } = {}) {
  const context = vm.createContext({}, { microtaskMode: 'afterEvaluate', codeGeneration: { strings: true, wasm: false } });
  vm.runInContext(sandboxBootstrapSource({ localStorage }), context, { filename: 'sandbox.js', timeout: timeoutMs });
  const execScript = new vm.Script('(0, eval)(globalThis.__sfSrc)', { filename: 'exec' });
  return {
    exec(src, filename) {
      context.__sfSrc = `${src}\n//# sourceURL=${String(filename).replace(/\s/g, '_')}`;
      try {
        execScript.runInContext(context, { timeout: timeoutMs });
      } finally {
        context.__sfSrc = undefined;
      }
    },
    call(expression) {
      return vm.runInContext(expression, context, { timeout: timeoutMs });
    },
    async settle() {
      // Pending promise jobs inside the context run after each evaluation.
      for (let i = 0; i < 4; i++) vm.runInContext('0', context, { timeout: timeoutMs });
      await new Promise((r) => setImmediate(r));
    },
  };
}

/** Evaluator for build.js: runs jobs one after another in one vm context. */
export function nodeEvaluator(options = {}) {
  let sb = null;
  return {
    async run(jobs, onResult) {
      const { evalJob } = await import('./driver.js');
      for (const job of jobs) {
        if (!sb) sb = createNodeSandbox(options);
        let result;
        try {
          result = await evalJob(sb, job);
        } catch (e) {
          // A timeout or a broken context: start over with a fresh one for the next file.
          sb = null;
          result = { errors: [`${job.name}: ${String((e && e.message) || e)}`], failed: true };
        }
        onResult(job, result);
      }
    },
    close() {
      sb = null;
    },
  };
}

/** fetchText / listFiles over a local Card Conjurer checkout. */
export function dirSource(ccDir) {
  return {
    fetchText: (p) => readFile(path.join(ccDir, p.replace(/^\/+/, '')), 'utf8'),
    listFiles: async (dir) => (await readdir(path.join(ccDir, dir.replace(/^\/+/, '')))).sort(),
  };
}

/** Builds the catalog from a local Card Conjurer checkout. */
export async function buildCatalogFromDir(ccDir, options = {}) {
  const src = dirSource(ccDir);
  return buildCatalog({ ...src, evaluator: nodeEvaluator(), ...options });
}
