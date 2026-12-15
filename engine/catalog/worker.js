/**
 * Spellforge frame catalog: module Worker that evaluates Card Conjurer data files as data.
 *
 * Message in:  { jobs: [{ kind, name, src, ... }], config? }   (one message per Worker)
 * Messages out: { type: 'result', name, result } per job, then { type: 'done' }.
 *
 * The Worker has no DOM. Before any file runs, network and messaging globals are removed (from
 * the global object and its prototypes), and the host terminates the Worker when a file runs
 * too long or when the jobs are done.
 */
import { sandboxBootstrapSource, BLOCKED_GLOBALS } from './sandbox.js';
import { evalJob } from './driver.js';

const scope = self;
const post = scope.postMessage.bind(scope);
const later = scope.setTimeout.bind(scope);
const indirectEval = scope.eval;
let started = false;

function lockDown(names) {
  for (const name of names) {
    for (let o = scope; o; o = Object.getPrototypeOf(o)) {
      if (!Object.prototype.hasOwnProperty.call(o, name)) continue;
      try {
        Object.defineProperty(o, name, { value: undefined, configurable: false, writable: false });
      } catch (e) {
        try {
          o[name] = undefined;
        } catch (e2) {
          /* ignore */
        }
      }
    }
  }
}

// Data files are plain scripts; anything that could load code or reach out is refused unread.
const FORBIDDEN = /\bimport\s*\(|\bimportScripts\b|\bnew\s+Worker\b|\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon/;

const sandbox = {
  exec(src) {
    if (FORBIDDEN.test(src)) throw new Error('refused: the file tries to load code or reach the network');
    indirectEval(String(src));
  },
  call(expression) {
    return indirectEval(expression);
  },
  settle() {
    return new Promise((resolve) => later(resolve, 0));
  },
};

scope.onmessage = async (event) => {
  if (started) return; // one batch per Worker
  started = true;
  const { jobs = [], config = {} } = event.data || {};
  try {
    lockDown([...BLOCKED_GLOBALS, 'postMessage', 'close']);
    indirectEval(sandboxBootstrapSource({ localStorage: config.localStorage }));
    for (const job of jobs) {
      let result;
      try {
        result = await evalJob(sandbox, job);
      } catch (e) {
        result = { errors: [`${job.name}: ${String((e && e.message) || e)}`], failed: true };
      }
      post({ type: 'result', name: job.name, result });
    }
    post({ type: 'done' });
  } catch (e) {
    post({ type: 'error', message: String((e && e.message) || e) });
  }
};
