const path = require('path');
const compositor = require('./compositor');

let WorkerClass = null;
try {
  ({ Worker: WorkerClass } = require('worker_threads'));
} catch (_) {
  WorkerClass = null;
}

const WORKER_PATH = path.join(__dirname, 'compositorWorker.js');
const METHODS = [
  'compositeA6',
  'generateGif',
  'generateFramedLiveGif',
  'generateThumbnail',
  'validateFramePng',
  'generateCalibrationSheet'
];

function createCompositorPool({ useWorker = true } = {}) {
  const canUseWorker = Boolean(useWorker && WorkerClass);
  let worker = null;
  let nextId = 1;
  let disposed = false;
  const pending = new Map();

  function rejectAll(err) {
    for (const [, entry] of pending.entries()) {
      entry.reject(err);
    }
    pending.clear();
  }

  function ensureWorker() {
    if (disposed) throw new Error('Compositor pool has been disposed');
    if (worker) return worker;
    const w = new WorkerClass(WORKER_PATH);
    w.on('message', (msg) => {
      const entry = pending.get(msg?.id);
      if (!entry) return;
      pending.delete(msg.id);
      if (msg.ok) entry.resolve(msg.result);
      else entry.reject(new Error(msg.error || 'Compositor worker error'));
    });
    w.on('error', (err) => {
      if (worker === w) worker = null;
      rejectAll(err instanceof Error ? err : new Error(String(err)));
    });
    w.on('exit', (code) => {
      if (worker === w) worker = null;
      if (pending.size > 0 && !disposed) {
        rejectAll(new Error(`Compositor worker exited unexpectedly (code ${code})`));
      }
    });
    worker = w;
    return w;
  }

  function invoke(method, args) {
    if (!canUseWorker) {
      return compositor[method](...args);
    }
    return new Promise((resolve, reject) => {
      let w;
      try {
        w = ensureWorker();
      } catch (err) {
        reject(err);
        return;
      }
      const id = nextId++;
      pending.set(id, { resolve, reject });
      try {
        w.postMessage({ id, method, args });
      } catch (err) {
        pending.delete(id);
        reject(err);
      }
    });
  }

  const pool = {
    isWorkerActive: () => Boolean(worker),
    async dispose() {
      disposed = true;
      rejectAll(new Error('Compositor pool disposed'));
      const w = worker;
      worker = null;
      if (w) {
        try { await w.terminate(); } catch (_) {}
      }
    }
  };

  for (const method of METHODS) {
    pool[method] = (...args) => invoke(method, args);
  }
  return pool;
}

module.exports = { createCompositorPool };
