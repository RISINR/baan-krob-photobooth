const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const Sfx = require('../public/sfx');

const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

test('BoothSfx API exports all cute sounds & FX helpers, handles headless env safely, and uses zero innerHTML', () => {
  const sfxSrc = fs.readFileSync(path.join(PUBLIC_DIR, 'sfx.js'), 'utf8');
  assert.equal(/\.innerHTML\s*=/.test(sfxSrc), false, 'sfx.js must not assign innerHTML');

  const fns = [
    'setEnabled', 'isEnabled', 'unlock', 'cancelAll', 'tone',
    'playTap', 'playPop', 'playUnpop', 'playSparkle',
    'playStepForward', 'playStepBack', 'playUnlock', 'playCountdown',
    'playShutter', 'playFanfare', 'playCashRegister', 'playError',
    'playMascotGiggle', 'canAnimate', 'spawnBurst', 'celebrate',
    'pulsePop', 'showShotReaction'
  ];
  for (const name of fns) {
    assert.equal(typeof Sfx[name], 'function', `Expected BoothSfx.${name} to be a function`);
  }

  Sfx.setEnabled(true);
  assert.equal(Sfx.isEnabled(), true);

  // Safely call every sound & FX helper with no AudioContext/DOM without throwing
  Sfx.playTap();
  Sfx.playPop(2);
  Sfx.playUnpop();
  Sfx.playSparkle();
  Sfx.playStepForward();
  Sfx.playStepBack();
  Sfx.playUnlock();
  Sfx.playCountdown(3);
  Sfx.playCountdown(1);
  Sfx.playShutter();
  Sfx.playFanfare();
  Sfx.playCashRegister();
  Sfx.playError();
  Sfx.playMascotGiggle();

  assert.equal(Sfx.canAnimate(), false);
  Sfx.spawnBurst({ x: 100, y: 100 });
  Sfx.celebrate();
  Sfx.pulsePop(null);
  Sfx.showShotReaction(null, 'NICE!');

  Sfx.setEnabled(false);
  assert.equal(Sfx.isEnabled(), false);
  Sfx.setEnabled(true);
  Sfx.cancelAll();
});

test('HTML views include /sfx.js, mascot/ring/sound controls, and CSS defines physics-based spring easing', () => {
  const indexHtml = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
  const downloadHtml = fs.readFileSync(path.join(PUBLIC_DIR, 'download.html'), 'utf8');
  const adminHtml = fs.readFileSync(path.join(PUBLIC_DIR, 'admin.html'), 'utf8');
  const baseCss = fs.readFileSync(path.join(PUBLIC_DIR, 'base.css'), 'utf8');
  const kioskCss = fs.readFileSync(path.join(PUBLIC_DIR, 'kiosk.css'), 'utf8');

  assert.ok(indexHtml.includes('<script src="/sfx.js"></script>'));
  assert.ok(indexHtml.includes('id="standby-mascot"'));
  assert.ok(indexHtml.includes('id="countdown-ring"'));

  assert.ok(downloadHtml.includes('<script src="/sfx.js"></script>'));

  assert.ok(adminHtml.includes('<script src="/sfx.js"></script>'));
  assert.ok(adminHtml.includes('id="admin-sound-btn"'));

  assert.ok(baseCss.includes('--ease-spring:'));
  assert.ok(baseCss.includes('--ease-bounce:'));
  assert.ok(baseCss.includes('@supports not (animation-timing-function: linear(0, 1))'));
  assert.ok(baseCss.includes('.fx-particle'));
  assert.ok(baseCss.includes('.fx-confetti'));
  assert.ok(kioskCss.includes('.mascot-happy'));
  assert.ok(kioskCss.includes('.shot-reaction'));
  assert.ok(kioskCss.includes('.countdown-ring'));
});
