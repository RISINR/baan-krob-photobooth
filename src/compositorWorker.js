const { parentPort } = require('worker_threads');
const compositor = require('./compositor');

const toBuffer = (val) => {
  if (!val) return val;
  if (Buffer.isBuffer(val)) return val;
  if (ArrayBuffer.isView(val)) return Buffer.from(val.buffer, val.byteOffset, val.byteLength);
  if (val instanceof ArrayBuffer) return Buffer.from(val);
  return Buffer.from(val);
};

function normalizePayload(method, args = []) {
  if (method === 'validateFramePng') {
    return [toBuffer(args[0]), args[1]];
  }
  if (method === 'compositeA6') {
    const opts = { ...(args[0] || {}) };
    if (opts.overlayBuffer) opts.overlayBuffer = toBuffer(opts.overlayBuffer);
    return [opts];
  }
  if (method === 'generateFramedLiveGif' || method === 'encodeFramedLiveMp4') {
    const opts = { ...(args[0] || {}) };
    if (Array.isArray(opts.shotClips)) {
      opts.shotClips = opts.shotClips.map((shot) => (Array.isArray(shot) ? shot.map(toBuffer) : []));
    }
    if (opts.overlayBuffer) opts.overlayBuffer = toBuffer(opts.overlayBuffer);
    return [opts];
  }
  return args;
}

parentPort.on('message', async (msg) => {
  const { id, method, args } = msg || {};
  try {
    const fn = compositor[method];
    if (typeof fn !== 'function') throw new Error(`Unknown compositor method: ${method}`);
    const normalized = normalizePayload(method, args);
    const result = await fn(...normalized);
    parentPort.postMessage({ id, ok: true, result });
  } catch (err) {
    parentPort.postMessage({ id, ok: false, error: err?.message || String(err) });
  }
});
