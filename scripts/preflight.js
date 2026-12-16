const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const { loadConfig, isHashedPin } = require('../src/config');
const { listPrinters } = require('../src/printer');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const REQUIRED_DEPS = ['express', 'sharp', 'gifenc', 'ws', 'multer', 'qrcode'];

function commandExists(cmd) {
  const probe = process.platform === 'win32' ? 'where.exe' : 'which';
  const r = spawnSync(probe, [cmd], { windowsHide: true, encoding: 'utf8', timeout: 4000 });
  if (r.status === 0 && r.stdout && r.stdout.trim()) return r.stdout.trim().split(/\r?\n/)[0].trim();
  return null;
}

function findBrowser() {
  if (process.platform === 'win32') {
    const candidates = [
      path.join(process.env['PROGRAMFILES'] || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env['LOCALAPPDATA'] || '', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
      path.join(process.env['PROGRAMFILES'] || 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe'),
    ];
    for (const p of candidates) if (p && fs.existsSync(p)) return { name: path.basename(p, '.exe'), path: p };
    for (const cmd of ['chrome', 'msedge']) {
      const hit = commandExists(cmd);
      if (hit) return { name: cmd, path: hit };
    }
    return null;
  }
  const unixCandidates = ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser', 'firefox'];
  for (const cmd of unixCandidates) {
    const hit = commandExists(cmd);
    if (hit) return { name: cmd, path: hit };
  }
  return null;
}

function checkPortInUse(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', (err) => resolve(err.code === 'EADDRINUSE'));
    srv.once('listening', () => srv.close(() => resolve(false)));
    srv.listen(port, '0.0.0.0');
  });
}

async function runPreflight({ quick = false } = {}) {
  const cfg = loadConfig({ projectRoot: PROJECT_ROOT });
  const checks = [];
  const push = (id, status, title, detail, fix = '') => checks.push({ id, status, title, detail, fix });

  // 1. OS & Node.js
  const nodeMajor = Number((process.versions.node || '0').split('.')[0]);
  push(
    'node',
    nodeMajor >= 18 ? 'OK' : 'MISSING',
    'Node.js Runtime',
    `v${process.versions.node} on ${process.platform} (${os.arch()})`,
    nodeMajor >= 18
      ? ''
      : (process.platform === 'win32' ? 'winget install OpenJS.NodeJS.LTS' : 'sudo apt update && sudo apt install -y nodejs npm')
  );

  // 2. Dependencies & native sharp smoke test
  const missingDeps = REQUIRED_DEPS.filter((d) => !fs.existsSync(path.join(PROJECT_ROOT, 'node_modules', d)));
  if (missingDeps.length) {
    push('deps', 'MISSING', 'NPM Dependencies', `Missing: ${missingDeps.join(', ')}`, 'Run: npm install (Windows: npm.cmd install)');
  } else {
    try {
      const sharp = require('sharp');
      await sharp({ create: { width: 4, height: 4, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }).png().toBuffer();
      push('deps', 'OK', 'NPM & Sharp Native', `All ${REQUIRED_DEPS.length} packages + sharp binary OK`);
    } catch (err) {
      push('deps', 'MISSING', 'Sharp Native Binary', err.message, 'Run: npm rebuild sharp (or delete node_modules && npm install)');
    }
  }

  // 3. Starter frames
  const framesDir = path.join(cfg.dataDir, 'frames');
  const frameFiles = fs.existsSync(framesDir) ? fs.readdirSync(framesDir).filter((f) => f.toLowerCase().endsWith('.png')) : [];
  push(
    'frames',
    frameFiles.length > 0 ? 'OK' : 'WARN',
    'PNG Frame Templates',
    frameFiles.length > 0 ? `${frameFiles.length} frames found in data/frames` : 'No frames in data/frames yet',
    frameFiles.length > 0 ? '' : 'Run: node scripts/generate-starter-frames.js'
  );

  // 4. Kiosk browser
  const browser = findBrowser();
  push(
    'browser',
    browser ? 'OK' : 'WARN',
    'Kiosk Fullscreen Browser',
    browser ? `${browser.name} (${browser.path})` : 'Chrome / Chromium / Edge not found',
    browser ? '' : (process.platform === 'win32' ? 'Install Google Chrome or Microsoft Edge' : 'sudo apt install -y chromium')
  );

  // 5. Printers & CUPS (full mode or quick summary)
  if (process.platform === 'linux') {
    const hasLp = Boolean(commandExists('lp'));
    const hasLpstat = Boolean(commandExists('lpstat'));
    if (!hasLp || !hasLpstat) {
      push('cups', 'MISSING', 'Linux CUPS Printing', 'lp / lpstat command not found', 'sudo apt update && sudo apt install -y cups system-config-printer && sudo usermod -aG lpadmin $USER');
    } else {
      const printers = quick ? [] : await listPrinters();
      push(
        'cups',
        printers.length > 0 || quick ? 'OK' : 'WARN',
        'Linux CUPS Printing',
        quick ? 'CUPS commands ready' : `${printers.length} printer(s): ${printers.map((p) => p.name).join(', ') || 'none configured yet'}`,
        !quick && printers.length === 0 ? 'Add Fujifilm/photo printer at http://localhost:631 or Linux Mint Printers app' : ''
      );
    }
  } else if (process.platform === 'win32' && !quick) {
    const printers = await listPrinters();
    push(
      'printer',
      printers.length > 0 ? 'OK' : 'WARN',
      'Windows Printers',
      `${printers.length} printer(s): ${printers.map((p) => p.name + (p.isDefault ? ' [Default]' : '')).join(', ') || 'none'}`,
      printers.length === 0 ? 'Install Fujifilm / Photo Printer Windows driver first' : ''
    );
  }

  // 6. Camera check
  if (process.platform === 'linux') {
    let devs = [];
    try { devs = fs.readdirSync('/dev').filter((n) => /^video\d+$/.test(n)); } catch (_) {}
    let inVideoGroup = true;
    try {
      const grp = execFileSync('id', ['-nG'], { encoding: 'utf8', timeout: 2000 });
      inVideoGroup = /\bvideo\b/.test(grp);
    } catch (_) {}
    push(
      'camera',
      devs.length > 0 && inVideoGroup ? 'OK' : 'WARN',
      'Webcam (/dev/video*)',
      `${devs.length} video device(s): ${devs.join(', ') || 'none'}; video group: ${inVideoGroup ? 'yes' : 'no'}`,
      !inVideoGroup ? 'sudo usermod -aG video $USER (then log out/in)' : (devs.length === 0 ? 'Plug in USB webcam/capture card and verify in Cheese or Chrome' : '')
    );
  } else {
    push('camera', 'OK', 'Webcam Access Note', 'Windows uses browser camera permission — allow http://localhost:' + cfg.port + ' once in Chrome/Edge');
  }

  // 7. Port availability
  const portBusy = await checkPortInUse(cfg.port);
  push(
    'port',
    portBusy ? 'WARN' : 'OK',
    `Server Port (${cfg.port})`,
    portBusy ? `Port ${cfg.port} is already in use (booth may already be running)` : `Port ${cfg.port} is free`
  );

  // 8. Free disk space
  let freeMB = null;
  try {
    if (typeof fs.statfsSync === 'function') {
      fs.mkdirSync(cfg.dataDir, { recursive: true });
      const st = fs.statfsSync(cfg.dataDir);
      freeMB = Math.round((st.bavail * st.bsize) / 1048576);
    }
  } catch (_) {}
  if (freeMB !== null) {
    const low = freeMB <= (cfg.diskWarnMB || 500);
    push('disk', low ? 'WARN' : 'OK', 'Disk Free Space', `${freeMB} MB free (warn <= ${cfg.diskWarnMB || 500} MB)`, low ? 'Clean old session photos in Admin -> Settings -> Storage' : '');
  }

  // 9. Memory profile (4 GB mini-PC advisory)
  const totalRamMB = Math.round(os.totalmem() / 1048576);
  const lowRamSys = totalRamMB <= 4608;
  push(
    'ram',
    lowRamSys && cfg.lowRamMode === false ? 'WARN' : 'OK',
    'System RAM Profile',
    `${(totalRamMB / 1024).toFixed(1)} GB RAM (lowRamMode=${cfg.lowRamMode !== false ? 'ON' : 'OFF'})`,
    lowRamSys && cfg.lowRamMode === false ? 'Enable lowRamMode in Admin -> Settings for 4 GB RAM PCs' : ''
  );

  // 10. Optional ffmpeg (for H.264 MP4 Live Video)
  const ffmpegCmd = commandExists('ffmpeg');
  push(
    'ffmpeg',
    ffmpegCmd ? 'OK' : 'INFO',
    'FFmpeg (Live MP4 Video)',
    ffmpegCmd ? `Found: ${ffmpegCmd}` : 'Not installed (optional — Live GIF works without ffmpeg; install ffmpeg for MP4)',
    ffmpegCmd ? '' : (process.platform === 'win32' ? 'winget install Gyan.FFmpeg (optional)' : 'sudo apt install -y ffmpeg (optional)')
  );

  // 11. Security PIN warning
  if (!isHashedPin(cfg.adminPin) && cfg.adminPin === '1234') {
    push('pin', 'WARN', 'Default Admin PIN', 'Still using default PIN "1234"', 'Change Admin PIN in /admin -> Settings -> PIN');
  } else {
    push('pin', 'OK', 'Admin PIN', isHashedPin(cfg.adminPin) ? 'Custom hashed PIN configured' : 'Custom PIN configured');
  }

  const hasMissing = checks.some((c) => c.status === 'MISSING');
  return {
    ok: !hasMissing,
    platform: process.platform,
    port: cfg.port,
    browser,
    checks
  };
}

if (require.main === module) {
  const args = new Set(process.argv.slice(2));
  const json = args.has('--json');
  const quick = args.has('--quick');
  runPreflight({ quick }).then((res) => {
    if (json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log('====================================================');
      console.log(' Baan Krob PhotoBooth - System Preflight Check');
      console.log('====================================================');
      for (const c of res.checks) {
        const tag = `[${c.status}]`.padEnd(9);
        console.log(`${tag} ${c.title}: ${c.detail}`);
        if (c.fix) console.log(`          -> Fix: ${c.fix}`);
      }
      console.log('----------------------------------------------------');
      console.log(res.ok ? 'Result: READY TO START' : 'Result: MISSING REQUIRED DEPENDENCIES (see [MISSING] above)');
    }
    process.exit(res.ok ? 0 : 1);
  }).catch((err) => {
    console.error('Preflight error:', err.message);
    process.exit(1);
  });
}

module.exports = { runPreflight, findBrowser };
