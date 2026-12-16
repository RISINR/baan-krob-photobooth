const crypto = require('crypto');

const STATES = { STANDBY: 'STANDBY', UNLOCKED: 'UNLOCKED', CAPTURING: 'CAPTURING', PROCESSING: 'PROCESSING', RESULT: 'RESULT' };
const PAYMENT_METHODS = new Set(['cash', 'transfer', 'free']);
const stateErr = (message, statusCode = 409) => Object.assign(new Error(message), { statusCode });

function createStateMachine({ onAutoLock, onIdleTimeout } = {}) {
  let state = STATES.STANDBY, activeSession = null, lastCompletedSession = null;
  let autoLockTimer = null, autoLockEndsAt = null, idleTimer = null, idleSec = 180;

  const clearIdle = () => { if (idleTimer) clearTimeout(idleTimer); idleTimer = null; };
  const clearTimers = () => { if (autoLockTimer) clearTimeout(autoLockTimer); autoLockTimer = autoLockEndsAt = null; clearIdle(); };

  function startIdleTimer(seconds = idleSec) {
    clearIdle();
    idleSec = Number(seconds) > 0 ? Number(seconds) : 180;
    const ms = Math.max(0, idleSec * 1000);
    if (ms <= 0) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (state === STATES.UNLOCKED || state === STATES.CAPTURING) {
        state = STATES.STANDBY;
        activeSession = null;
        if (typeof onIdleTimeout === 'function') try { onIdleTimeout(getSnapshot()); } catch (_) {}
      }
    }, ms);
    if (typeof idleTimer.unref === 'function') idleTimer.unref();
  }

  const remainingSeconds = () => (state === STATES.RESULT && autoLockEndsAt ? Math.max(0, Math.ceil((autoLockEndsAt - Date.now()) / 1000)) : 0);
  const getSnapshot = () => ({
    state,
    activeSession: activeSession ? { ...activeSession } : null,
    lastCompletedSession: lastCompletedSession ? { ...lastCompletedSession } : null,
    remainingSeconds: remainingSeconds()
  });

  function requireActive(sessionId, allowed, msg) {
    if (!allowed.includes(state)) throw stateErr(msg, 409);
    if (!activeSession || activeSession.id !== sessionId) throw stateErr('รหัสรอบถ่ายไม่ตรงกับรอบที่เปิดอยู่', 403);
  }

  return {
    STATES, getState: () => state, getSnapshot, remainingSeconds, dispose: clearTimers,
    setLastCompletedSession: (s) => { lastCompletedSession = s ? { ...s } : null; },
    unlock({ copies = 1, revenue, paymentMethod, idleTimeoutSeconds = 180 } = {}) {
      if (state !== STATES.STANDBY) throw stateErr(`ไม่สามารถปลดล็อกได้ในสถานะ ${state}`, 409);
      const parsed = Number(copies);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 10) throw stateErr('จำนวนใบพิมพ์ต้องเป็นจำนวนเต็ม 0–10 ใบเท่านั้น', 400);
      const hasRev = revenue !== undefined && Number.isFinite(Number(revenue));
      let cleanRev = hasRev ? Math.max(0, Math.round(Number(revenue))) : undefined;
      let resolvedPayment = cleanRev === 0 ? 'free' : 'cash';
      if (paymentMethod !== undefined && paymentMethod !== null && String(paymentMethod).trim() !== '') {
        const pm = String(paymentMethod).trim();
        if (!PAYMENT_METHODS.has(pm)) throw stateErr('ช่องทางชำระเงินต้องเป็น cash, transfer หรือ free', 400);
        resolvedPayment = pm;
        if (pm === 'free') cleanRev = 0;
      }
      clearTimers();
      state = STATES.UNLOCKED;
      activeSession = {
        id: `bk-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
        copies: parsed,
        paymentMethod: resolvedPayment,
        ...(cleanRev !== undefined ? { revenue: cleanRev } : {}),
        createdAt: new Date().toISOString(),
        status: STATES.UNLOCKED
      };
      startIdleTimer(idleTimeoutSeconds);
      return { ...activeSession };
    },
    touch(sessionId) {
      requireActive(sessionId, [STATES.UNLOCKED, STATES.CAPTURING], `ไม่สามารถต่อเวลาได้ในสถานะ ${state}`);
      startIdleTimer(idleSec);
      return { ok: true, state, session: { ...activeSession } };
    },
    startCapturing(sessionId) {
      requireActive(sessionId, [STATES.UNLOCKED, STATES.CAPTURING], `ไม่สามารถเริ่มถ่ายได้ในสถานะ ${state}`);
      state = STATES.CAPTURING;
      activeSession = { ...activeSession, status: STATES.CAPTURING };
      startIdleTimer(idleSec);
      return { ...activeSession };
    },
    startProcessing(sessionId) {
      requireActive(sessionId, [STATES.UNLOCKED, STATES.CAPTURING], `ไม่สามารถประมวลผลได้ในสถานะ ${state}`);
      clearIdle();
      state = STATES.PROCESSING;
      activeSession = { ...activeSession, status: STATES.PROCESSING };
      return { ...activeSession };
    },
    abortProcessing(sessionId) {
      requireActive(sessionId, [STATES.PROCESSING], `ไม่สามารถยกเลิกการประมวลผลได้ในสถานะ ${state}`);
      state = STATES.UNLOCKED;
      activeSession = { ...activeSession, status: STATES.UNLOCKED };
      startIdleTimer(idleSec);
      return { ...activeSession };
    },
    finishResult(sessionId, autoLockSeconds = 45, completedSession = null) {
      requireActive(sessionId, [STATES.PROCESSING], `ไม่สามารถแสดงผลลัพธ์ได้ในสถานะ ${state}`);
      clearTimers();
      state = STATES.RESULT;
      lastCompletedSession = completedSession ? { ...completedSession } : { ...activeSession, status: STATES.RESULT };
      activeSession = null;
      const ms = Math.max(0, Number(autoLockSeconds) * 1000);
      if (ms > 0) {
        autoLockEndsAt = Date.now() + ms;
        autoLockTimer = setTimeout(() => {
          autoLockTimer = autoLockEndsAt = null;
          if (state === STATES.RESULT) {
            state = STATES.STANDBY;
            if (typeof onAutoLock === 'function') try { onAutoLock(getSnapshot()); } catch (_) {}
          }
        }, ms);
        if (typeof autoLockTimer.unref === 'function') autoLockTimer.unref();
      }
      return { state, session: { ...lastCompletedSession }, remainingSeconds: remainingSeconds() };
    },
    completeToStandby(sessionId) {
      if (state !== STATES.RESULT) throw stateErr(`ไม่สามารถกลับสู่หน้าพร้อมถ่ายได้ในสถานะ ${state}`, 409);
      if (sessionId && lastCompletedSession && lastCompletedSession.id !== sessionId) throw stateErr('รหัสรอบถ่ายไม่ตรงกับรอบล่าสุด', 403);
      clearTimers();
      state = STATES.STANDBY;
      return getSnapshot();
    },
    extendResult(sessionId, addSeconds = 30, maxSeconds = 180) {
      if (state !== STATES.RESULT) throw stateErr(`ไม่สามารถต่อเวลาได้ในสถานะ ${state}`, 409);
      if (sessionId && lastCompletedSession && lastCompletedSession.id !== sessionId) throw stateErr('รหัสรอบถ่ายไม่ตรงกับรอบล่าสุด', 403);
      const add = Math.max(5, Math.min(60, Math.round(Number(addSeconds) || 30)));
      const cap = Math.max(30, Math.round(Number(maxSeconds) || 180));
      const nextRemaining = Math.min(cap, remainingSeconds() + add);
      if (autoLockTimer) clearTimeout(autoLockTimer);
      autoLockEndsAt = Date.now() + nextRemaining * 1000;
      autoLockTimer = setTimeout(() => {
        autoLockTimer = autoLockEndsAt = null;
        if (state === STATES.RESULT) {
          state = STATES.STANDBY;
          if (typeof onAutoLock === 'function') try { onAutoLock(getSnapshot()); } catch (_) {}
        }
      }, nextRemaining * 1000);
      if (typeof autoLockTimer.unref === 'function') autoLockTimer.unref();
      return { state, remainingSeconds: remainingSeconds(), session: lastCompletedSession ? { ...lastCompletedSession } : null };
    },
    forceReset() {
      clearTimers();
      state = STATES.STANDBY;
      activeSession = null;
      return getSnapshot();
    }
  };
}

module.exports = { STATES, createStateMachine };
