const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const execFileAsync = (cmd, args) => new Promise((resolve, reject) => {
  execFile(cmd, args, { windowsHide: true, timeout: 30000, env: { ...process.env, LC_ALL: 'C' } }, (err, stdout, stderr) => {
    if (err) return reject(new Error((stderr || stdout || err.message || '').trim() || `Command failed: ${cmd}`));
    resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
  });
});

function appendMockPrintLog(dataDir, entry) {
  fs.mkdirSync(dataDir, { recursive: true });
  const logPath = path.join(dataDir, 'mock-print-log.json');
  let logs = [];
  if (fs.existsSync(logPath)) try { const p = JSON.parse(fs.readFileSync(logPath, 'utf8')); if (Array.isArray(p)) logs = p; } catch (_) {}
  logs.push(entry);
  if (logs.length > 200) logs = logs.slice(-200);
  const tmp = `${logPath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(logs, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, logPath);
}

const escPs = (s) => String(s ?? '').replace(/[\r\n]+/g, ' ').replace(/'/g, "''");

async function listPrinters() {
  try {
    if (process.platform === 'win32') {
      const { stdout } = await execFileAsync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        "Get-Printer | Select-Object Name, @{N='PrinterStatus';E={$_.PrinterStatus.ToString()}}, Default | ConvertTo-Json"
      ]);
      const t = stdout.trim();
      if (!t) return [];
      const p = JSON.parse(t);
      return (Array.isArray(p) ? p : [p]).filter((x) => x?.Name).map((x) => ({
        name: String(x.Name), isDefault: Boolean(x.Default), status: String(x.PrinterStatus || 'Unknown')
      }));
    }
    if (process.platform === 'linux' || process.platform === 'darwin') {
      let def = '';
      try { def = (await execFileAsync('lpstat', ['-d'])).stdout.match(/:\s*(.+)/)?.[1]?.trim() || ''; } catch (_) {}
      const { stdout } = await execFileAsync('lpstat', ['-p']);
      return stdout.split('\n').map((l) => l.match(/^printer\s+(\S+)\s+(.+)/)).filter(Boolean)
        .map((m) => ({ name: m[1], isDefault: m[1] === def, status: m[2].trim() }));
    }
  } catch (_) {}
  return [];
}

function buildWindowsPrintScript({ filePath, copies = 1, printerName = '' }) {
  const safeCopies = Math.max(1, Math.min(99, Math.round(Number(copies) || 1)));
  const printerLine = printerName ? `$doc.PrinterSettings.PrinterName = '${escPs(printerName)}';` : '';
  return `Add-Type -AssemblyName System.Drawing
$img = [System.Drawing.Image]::FromFile('${escPs(path.resolve(filePath))}')
try {
  $doc = New-Object System.Drawing.Printing.PrintDocument
  $doc.PrintController = New-Object System.Drawing.Printing.StandardPrintController
  $doc.PrinterSettings.Copies = ${safeCopies}
  ${printerLine}
  $sizes = @($doc.PrinterSettings.PaperSizes)
  $a6 = $sizes | Where-Object { $_.PaperName -match 'A6|105\\s*[x×]\\s*148' } | Select-Object -First 1
  if (-not $a6) { $a6 = $sizes | Where-Object { $_.Width -ge 395 -and $_.Width -le 430 -and $_.Height -ge 565 -and $_.Height -le 605 } | Select-Object -First 1 }
  if (-not $a6) { $a6 = $sizes | Where-Object { $_.Width -ge 565 -and $_.Width -le 605 -and $_.Height -ge 395 -and $_.Height -le 430 } | Select-Object -First 1 }
  if (-not $a6) { $a6 = $sizes | Where-Object { $_.PaperName -match 'Postcard|Hagaki|4\\s*[x×]\\s*6' } | Select-Object -First 1 }
  if (-not $a6) { $a6 = $sizes | Where-Object { $_.PaperName -match '100\\s*[x×]\\s*150|\\bKG\\b|4x6' } | Select-Object -First 1 }
  if ($a6) { $doc.DefaultPageSettings.PaperSize = $a6 }
  $doc.DefaultPageSettings.Landscape = $false
  $doc.DefaultPageSettings.Margins = New-Object System.Drawing.Printing.Margins(0, 0, 0, 0)
  $doc.add_PrintPage({ param($s, $e)
    $b = $e.PageBounds; $r = [Math]::Min($b.Width / $img.Width, $b.Height / $img.Height)
    $w = [int][Math]::Round($img.Width * $r); $h = [int][Math]::Round($img.Height * $r)
    $x = [int][Math]::Round(($b.Width - $w) / 2); $y = [int][Math]::Round(($b.Height - $h) / 2)
    $e.Graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $e.Graphics.DrawImage($img, $x, $y, $w, $h); $e.HasMorePages = $false
  })
  $doc.Print(); $doc.Dispose()
} finally { $img.Dispose() }`;
}

const LINUX_MEDIA_PRIORITY = [
  'A6', 'a6', 'iso_a6', '105x148mm', '100x150mm', '4x6', '4x6.Borderless',
  'w288h432', 'Postcard', 'Hagaki', 'KG', 'na_index-4x6_4x6in'
];

function parseCupsPageSizeOptions(lpoptionsOutput) {
  const line = String(lpoptionsOutput || '').split(/\r?\n/).find((l) => /^PageSize\b/i.test(l));
  if (!line) return [];
  const rawChoices = line.replace(/^[^:]*:\s*/, '').trim().split(/\s+/);
  return rawChoices.map((c) => c.replace(/^\*/, '')).filter(Boolean);
}

const linuxMediaCache = new Map();
const clearLinuxMediaCache = () => linuxMediaCache.clear();

async function detectLinuxMedia(printerName = '') {
  const cacheKey = String(printerName || '__default__');
  const cached = linuxMediaCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 300_000) return cached.media;
  try {
    const args = [...(printerName ? ['-p', printerName] : []), '-l'];
    const { stdout } = await execFileAsync('lpoptions', args);
    const choices = parseCupsPageSizeOptions(stdout);
    for (const candidate of LINUX_MEDIA_PRIORITY) {
      const hit = choices.find((c) => c.toLowerCase() === candidate.toLowerCase());
      if (hit) { linuxMediaCache.set(cacheKey, { media: hit, ts: Date.now() }); return hit; }
    }
    const regexHit = choices.find((c) => /(?:^a6$|105.*148|100.*150|4x6|postcard|hagaki|^kg$)/i.test(c));
    if (regexHit) { linuxMediaCache.set(cacheKey, { media: regexHit, ts: Date.now() }); return regexHit; }
  } catch (_) {}
  return 'A6';
}

function buildLinuxPrintArgs({ filePath, copies = 1, printerName = '', media = 'A6' }) {
  const n = Math.max(1, Math.round(Number(copies) || 1));
  const chosenMedia = String(media || 'A6').trim() || 'A6';
  const args = [
    '-n', String(n),
    '-o', `media=${chosenMedia}`,
    '-o', 'fit-to-page',
  ];
  if (/borderless/i.test(chosenMedia)) args.push('-o', 'print-scaling=fill');
  if (printerName) args.push('-d', String(printerName));
  args.push(path.resolve(String(filePath || '')));
  return args;
}

async function printWindows({ filePath, copies, printerName }) {
  const psScript = buildWindowsPrintScript({ filePath, copies, printerName });
  await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript]);
}

let printQueueTail = Promise.resolve();
function enqueuePrint(fn) {
  const run = printQueueTail.then(fn, fn);
  printQueueTail = run.catch(() => {});
  return run;
}

async function printImage({ filePath, copies = 1, printMode = 'mock', printerName = '', dataDir, sessionId }) {
  const n = Number(copies) || 0;
  if (n <= 0) return { printed: false, mode: printMode, copies: 0, message: 'โหมดไฟล์ดิจิทัลเท่านั้น (ไม่พิมพ์)' };
  return enqueuePrint(async () => {
    if (printMode === 'mock') {
      if (dataDir) appendMockPrintLog(dataDir, { timestamp: new Date().toISOString(), sessionId: sessionId || null, filePath, copies: n, printerName: printerName || 'DEFAULT_MOCK' });
      return { printed: true, mode: 'mock', copies: n, simulated: true, message: `จำลองการพิมพ์ ${n} ใบเรียบร้อย` };
    }
    if (!filePath || !fs.existsSync(filePath)) throw new Error(`ไม่พบไฟล์สำหรับพิมพ์: ${filePath}`);
    if (process.platform === 'win32') await printWindows({ filePath, copies: n, printerName });
    else if (process.platform === 'linux' || process.platform === 'darwin') {
      const media = await detectLinuxMedia(printerName);
      const args = buildLinuxPrintArgs({ filePath, copies: n, printerName, media });
      await execFileAsync('lp', args);
    } else throw new Error(`ไม่รองรับการพิมพ์บนระบบปฏิบัติการ: ${process.platform}`);
    return { printed: true, mode: 'live', copies: n, simulated: false, message: `ส่งคำสั่งพิมพ์ ${n} ใบแล้ว` };
  });
}

module.exports = { printImage, listPrinters, buildWindowsPrintScript, buildLinuxPrintArgs, detectLinuxMedia, parseCupsPageSizeOptions, clearLinuxMediaCache };
