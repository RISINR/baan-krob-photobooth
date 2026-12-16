const { WebSocketServer, WebSocket } = require('ws');

function sanitizeCameras(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const deviceId = String(item.deviceId ?? '').trim();
    if (!deviceId || seen.has(deviceId)) continue;
    seen.add(deviceId);
    const label = String(item.label ?? '').trim() || `Camera ${out.length + 1}`;
    out.push({ deviceId, label });
    if (out.length >= 20) break;
  }
  return out;
}

function createWsHub({ server, getPublicStatePayload, isValidAdminToken }) {
  let kioskCameras = [];
  const wss = new WebSocketServer({ server, path: '/ws' });

  const getKioskCount = () => (
    [...wss.clients].filter((c) => c.readyState === WebSocket.OPEN && c.role === 'kiosk').length
  );

  const broadcast = (type, payload, opts = {}) => {
    const targetRole = opts && opts.role ? String(opts.role) : null;
    const msg = JSON.stringify({ type, payload });
    for (const c of wss.clients) {
      if (c.readyState !== WebSocket.OPEN) continue;
      if (targetRole && c.role !== targetRole) continue;
      c.send(msg);
    }
  };

  wss.on('connection', (ws, req) => {
    const parsedUrl = new URL(req.url || '/ws', 'http://localhost');
    const wantsAdmin = parsedUrl.searchParams.get('role') === 'admin';
    if (wantsAdmin) {
      const hdr = req.headers?.authorization || '';
      const token = hdr.startsWith('Bearer ')
        ? hdr.slice(7).trim()
        : String(parsedUrl.searchParams.get('token') || '').trim();
      if (typeof isValidAdminToken === 'function' && !isValidAdminToken(token)) {
        ws.close(4401, 'Unauthorized');
        return;
      }
      ws.role = 'admin';
    } else {
      ws.role = 'kiosk';
    }
    ws.send(JSON.stringify({ type: 'STATE_SYNC', payload: getPublicStatePayload() }));
    broadcast('KIOSK_STATUS', { kioskCount: getKioskCount() });
    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(String(data));
        if (msg?.type === 'PING') {
          ws.send(JSON.stringify({ type: 'PONG', timestamp: Date.now() }));
        } else if (msg?.type === 'KIOSK_CAMERAS' && ws.role === 'kiosk') {
          kioskCameras = sanitizeCameras(msg.payload?.cameras);
          broadcast('KIOSK_CAMERAS', { cameras: kioskCameras.map((c) => ({ ...c })) });
        }
      } catch (_) {}
    });
    ws.on('close', () => {
      if (ws.role === 'kiosk') broadcast('KIOSK_STATUS', { kioskCount: getKioskCount() });
    });
  });

  return {
    wss,
    broadcast,
    getKioskCount,
    getCameras: () => kioskCameras.map((c) => ({ ...c })),
    async close() {
      for (const c of wss.clients) try { c.terminate(); } catch (_) {}
      await new Promise((resolve) => wss.close(resolve));
    }
  };
}

module.exports = { createWsHub, sanitizeCameras };
