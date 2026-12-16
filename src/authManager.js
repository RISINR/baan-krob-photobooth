const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { writeJsonAtomic } = require('./config');

const ADMIN_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

function createAuthManager({ configManager, dataDir, adminTokenTtlMs } = {}) {
  const tokenTtlMs = Number(adminTokenTtlMs) > 0 ? Number(adminTokenTtlMs) : ADMIN_TOKEN_TTL_MS;
  const tokensPath = path.join(dataDir, 'admin-tokens.json');
  const validTokens = new Map();
  const failedLogins = new Map();
  const failedPairings = new Map();

  const pruneExpiredTokens = (now = Date.now()) => {
    let pruned = false;
    for (const [tok, exp] of validTokens.entries()) {
      if (!Number.isFinite(exp) || exp <= now) {
        validTokens.delete(tok);
        pruned = true;
      }
    }
    return pruned;
  };

  const isValidToken = (token) => {
    const tok = String(token || '').trim();
    if (!tok) return false;
    const exp = validTokens.get(tok);
    if (!exp) return false;
    if (exp <= Date.now()) {
      validTokens.delete(tok);
      saveTokens();
      return false;
    }
    return true;
  };

  const saveTokens = () => {
    pruneExpiredTokens();
    try { writeJsonAtomic(tokensPath, Object.fromEntries(validTokens)); } catch (_) {}
  };

  const loadTokens = () => {
    if (!fs.existsSync(tokensPath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(tokensPath, 'utf8'));
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
      const entries = raw.tokens && typeof raw.tokens === 'object' ? Object.entries(raw.tokens) : Object.entries(raw);
      const now = Date.now();
      let hadExpired = false;
      for (const [tok, exp] of entries) {
        const expMs = Number(exp);
        if (typeof tok === 'string' && tok && Number.isFinite(expMs) && expMs > now) validTokens.set(tok, expMs);
        else hadExpired = true;
      }
      if (hadExpired) saveTokens();
    } catch (_) {}
  };

  loadTokens();

  const verifySecret = (expected, got) => {
    const exp = String(expected || '');
    const val = String(got ?? '');
    const bufExp = Buffer.from(exp, 'utf8');
    const bufVal = Buffer.from(val, 'utf8');
    return bufExp.length > 0 && bufVal.length === bufExp.length && crypto.timingSafeEqual(bufVal, bufExp);
  };

  const verifyPin = (pin) => {
    const stored = String(configManager.get().adminPin || '');
    const candidate = String(pin ?? '');
    if (stored.startsWith('scrypt$')) {
      const parts = stored.split('$');
      if (parts.length !== 3 || !parts[1] || !parts[2]) return false;
      try {
        const expectedBuf = Buffer.from(parts[2], 'hex');
        const derivedBuf = crypto.scryptSync(candidate, parts[1], expectedBuf.length || 32);
        return expectedBuf.length > 0 && derivedBuf.length === expectedBuf.length && crypto.timingSafeEqual(derivedBuf, expectedBuf);
      } catch (_) {
        return false;
      }
    }
    return verifySecret(stored, candidate);
  };

  const extractToken = (req) => {
    const hdr = req.headers.authorization || '';
    return hdr.startsWith('Bearer ') ? hdr.slice(7).trim() : String(req.query?.token || '').trim();
  };

  const requireAdmin = (req, res, next) => {
    const token = extractToken(req);
    if (!isValidToken(token)) return res.status(401).json({ ok: false, error: 'กรุณาเข้าสู่ระบบผู้ดูแล' });
    return next();
  };

  const requirePairingCode = (req, res, next) => {
    const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();
    const recent = (failedPairings.get(clientIp) || []).filter((ts) => now - ts < 60_000);
    if (recent.length >= 10) {
      failedPairings.set(clientIp, recent);
      return res.status(429).json({ ok: false, error: 'กรอกรหัสจับคู่ผิดเกินกำหนด กรุณารอ 1 นาที' });
    }
    if (verifySecret(configManager.get().pairingCode, req.headers['x-pairing-code'])) {
      failedPairings.delete(clientIp);
      return next();
    }
    recent.push(now);
    failedPairings.set(clientIp, recent);
    return res.status(401).json({ ok: false, error: 'รหัสจับคู่ตู้ไม่ถูกต้อง' });
  };

  function login(ip, pin) {
    const clientIp = ip || 'unknown';
    const now = Date.now();
    const recent = (failedLogins.get(clientIp) || []).filter((ts) => now - ts < 60_000);
    if (recent.length >= 10) {
      failedLogins.set(clientIp, recent);
      return { ok: false, status: 429, error: 'ลองผิดเกินกำหนด กรุณารอ 1 นาที' };
    }
    if (!verifyPin(pin)) {
      recent.push(now);
      failedLogins.set(clientIp, recent);
      return { ok: false, status: 401, error: 'รหัส PIN ไม่ถูกต้อง' };
    }
    failedLogins.delete(clientIp);
    const token = crypto.randomBytes(32).toString('hex');
    validTokens.set(token, Date.now() + tokenTtlMs);
    saveTokens();
    return { ok: true, token };
  }

  function logout(token) {
    if (token) validTokens.delete(token);
    saveTokens();
  }

  function revokeOthers(keepToken) {
    for (const tok of [...validTokens.keys()]) {
      if (tok !== keepToken) validTokens.delete(tok);
    }
    saveTokens();
  }

  return {
    verifySecret,
    verifyPin,
    isValidToken,
    extractToken,
    requireAdmin,
    requirePairingCode,
    login,
    logout,
    revokeOthers,
    pruneExpiredTokens,
    saveTokens
  };
}

module.exports = { createAuthManager };
