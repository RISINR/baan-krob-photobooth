const test = require('node:test');
const assert = require('node:assert/strict');

const { STATES, createStateMachine } = require('../src/stateMachine');

test('starts in STANDBY and rejects startCapturing / startProcessing while STANDBY', () => {
  const sm = createStateMachine();
  assert.equal(sm.getState(), STATES.STANDBY);
  assert.equal(sm.getSnapshot().activeSession, null);

  assert.throws(() => sm.startCapturing('bk-fake'), { statusCode: 409 });
  assert.throws(() => sm.startProcessing('bk-fake'), { statusCode: 409 });
  assert.equal(sm.getState(), STATES.STANDBY);
});

test('unlock transitions STANDBY -> UNLOCKED, generates session ID, and rejects second unlock', () => {
  const sm = createStateMachine();
  const session = sm.unlock({ copies: 1 });

  assert.equal(sm.getState(), STATES.UNLOCKED);
  assert.match(session.id, /^bk-\d+-[a-f0-9]+$/);
  assert.equal(session.copies, 1);

  assert.throws(() => sm.unlock({ copies: 2 }), { statusCode: 409 });
  assert.equal(sm.getState(), STATES.UNLOCKED);
});

test('full lifecycle STANDBY -> UNLOCKED -> CAPTURING -> PROCESSING -> RESULT and auto-lock timer', async () => {
  let autoLockCalled = false;
  const sm = createStateMachine({
    onAutoLock: () => {
      autoLockCalled = true;
    },
  });

  const session = sm.unlock({ copies: 2 });
  assert.equal(sm.getState(), STATES.UNLOCKED);

  sm.startCapturing(session.id);
  assert.equal(sm.getState(), STATES.CAPTURING);

  sm.startProcessing(session.id);
  assert.equal(sm.getState(), STATES.PROCESSING);

  const res = sm.finishResult(session.id, 0.12);
  assert.equal(res.state, STATES.RESULT);
  assert.equal(sm.getState(), STATES.RESULT);
  assert.equal(sm.getSnapshot().lastCompletedSession.id, session.id);

  await new Promise((resolve) => setTimeout(resolve, 220));
  assert.equal(autoLockCalled, true);
  assert.equal(sm.getState(), STATES.STANDBY);
});

test('forceReset resets back to STANDBY from UNLOCKED, CAPTURING, and RESULT and cancels pending timer', async () => {
  let autoLockCalls = 0;
  const sm = createStateMachine({
    onAutoLock: () => {
      autoLockCalls += 1;
    },
  });

  // From UNLOCKED
  sm.unlock({ copies: 1 });
  assert.equal(sm.getState(), STATES.UNLOCKED);
  sm.forceReset();
  assert.equal(sm.getState(), STATES.STANDBY);
  assert.equal(sm.getSnapshot().activeSession, null);

  // From CAPTURING
  const s2 = sm.unlock({ copies: 0 });
  sm.startCapturing(s2.id);
  assert.equal(sm.getState(), STATES.CAPTURING);
  sm.forceReset();
  assert.equal(sm.getState(), STATES.STANDBY);
  assert.equal(sm.getSnapshot().activeSession, null);

  // From RESULT with pending timer
  const s3 = sm.unlock({ copies: 1 });
  sm.startCapturing(s3.id);
  sm.startProcessing(s3.id);
  sm.finishResult(s3.id, 0.12);
  assert.equal(sm.getState(), STATES.RESULT);

  sm.forceReset();
  assert.equal(sm.getState(), STATES.STANDBY);
  assert.equal(sm.remainingSeconds(), 0);

  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(autoLockCalls, 0, 'pending auto-lock timer should be cancelled by forceReset');
});

test('idleTimeoutSeconds auto-resets UNLOCKED/CAPTURING and touch(sessionId) extends timer', async () => {
  let idleCalls = 0;
  const sm = createStateMachine({
    onIdleTimeout: () => {
      idleCalls += 1;
    },
  });

  const s1 = sm.unlock({ copies: 1, idleTimeoutSeconds: 0.14 });
  assert.equal(sm.getState(), STATES.UNLOCKED);

  // Touch at 80ms to extend timer by another 140ms
  await new Promise((resolve) => setTimeout(resolve, 80));
  sm.touch(s1.id);
  assert.equal(sm.getState(), STATES.UNLOCKED);

  // At 80 + 80 = 160ms total, should still be UNLOCKED because touch reset it
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(sm.getState(), STATES.UNLOCKED);
  assert.equal(idleCalls, 0);

  // Wait another 160ms without touching -> should auto-reset to STANDBY
  await new Promise((resolve) => setTimeout(resolve, 160));
  assert.equal(sm.getState(), STATES.STANDBY);
  assert.equal(idleCalls, 1);

  // Also test idle timeout from CAPTURING
  const s2 = sm.unlock({ copies: 1, idleTimeoutSeconds: 0.1 });
  sm.startCapturing(s2.id);
  await new Promise((resolve) => setTimeout(resolve, 180));
  assert.equal(sm.getState(), STATES.STANDBY);
  assert.equal(idleCalls, 2);
});

test('abortProcessing rolls back PROCESSING -> UNLOCKED cleanly', () => {
  const sm = createStateMachine();
  const s = sm.unlock({ copies: 1 });
  sm.startCapturing(s.id);
  sm.startProcessing(s.id);
  assert.equal(sm.getState(), STATES.PROCESSING);

  const rolledBack = sm.abortProcessing(s.id);
  assert.equal(sm.getState(), STATES.UNLOCKED);
  assert.equal(rolledBack.id, s.id);
  sm.dispose();
});
