const path = require('path');
const { spawn } = require('child_process');
const { loadConfig } = require('../src/config');
const { findBrowser } = require('./preflight');

const PROJECT_ROOT = path.resolve(__dirname, '..');

function getTargetPort(cliArgs) {
  const portArg = cliArgs.find((a) => /^\d+$/.test(a));
  if (portArg) return Number(portArg);
  return loadConfig({ projectRoot: PROJECT_ROOT }).port || 3000;
}

async function isHealthy(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1200) });
    return res.ok;
  } catch (_) {
    return false;
  }
}

function launchBrowser(url, cfg) {
  const browser = findBrowser();
  if (browser && browser.path) {
    const isFirefox = /firefox/i.test(browser.name || '');
    const profileDir = path.join((cfg && cfg.dataDir) || path.join(PROJECT_ROOT, 'data'), 'kiosk-profile');
    const args = isFirefox
      ? ['--kiosk', url]
      : [
          '--kiosk', url,
          '--no-first-run',
          '--noerrdialogs',
          '--disable-session-crashed-bubble',
          '--disable-infobars',
          '--autoplay-policy=no-user-gesture-required',
          '--disable-pinch',
          '--overscroll-history-navigation=0',
          `--user-data-dir=${profileDir}`
        ];
    const child = spawn(browser.path, args, { detached: true, stdio: 'ignore', windowsHide: false });
    child.unref();
    return { ok: true, browser: browser.name };
  }
  if (process.platform === 'win32') {
    const child = spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    return { ok: true, browser: 'default' };
  }
  return { ok: false, browser: null };
}

async function main() {
  const args = process.argv.slice(2);
  const checkOnly = args.includes('--check-running');
  const dryRun = args.includes('--dry-run');
  const port = getTargetPort(args);

  if (checkOnly) {
    const up = await isHealthy(port);
    process.exit(up ? 0 : 1);
  }

  const deadline = Date.now() + 30000;
  let up = false;
  while (Date.now() < deadline) {
    up = await isHealthy(port);
    if (up) break;
    await new Promise((r) => setTimeout(r, 400));
  }

  if (!up) {
    console.error(`[open-kiosk] Server did not respond on http://127.0.0.1:${port} within 30s`);
    process.exit(1);
  }

  const kioskUrl = `http://localhost:${port}`;
  if (dryRun) {
    console.log(JSON.stringify({ ok: true, kioskUrl, browser: findBrowser()?.name || 'default' }));
    return;
  }
  const launched = launchBrowser(kioskUrl, loadConfig({ projectRoot: PROJECT_ROOT }));
  if (launched.ok) {
    console.log(`[KIOSK] Opened ${kioskUrl} via ${launched.browser}`);
  } else {
    console.log(`[KIOSK] Please open in browser: ${kioskUrl}`);
  }
}

main().catch((err) => {
  console.error('[open-kiosk] Error:', err.message);
  process.exit(1);
});
