#!/usr/bin/env node
/* ============================================================
   tools/verify-rendered.cjs — 端到端：把「應用程式真正下載的 PNG」解回文字
   ------------------------------------------------------------
   為什麼需要這一支：
   其他驗證都是驗「編碼結果」（模組矩陣或位元序列）。這一支驗的是
   **使用者實際拿到的檔案**：它用 CDP 驅動真實瀏覽器 -> 操作真實介面
   -> 讓應用程式把每一種格式的條碼真的下載成 PNG -> 再用**完全獨立的
   解碼器**（zxing-cpp）把磁碟上的檔案解回文字。

   涵蓋的路徑：編碼 → Canvas 算繪 → canvas.toBlob → POST /__save → 檔案。
   任何一環畫錯（模組位置、靜區、比例、尺寸）都解不回來。

   用法：
     node tools/serve.cjs 8123          # 不需要，本腳本會自己啟動伺服器
     node tools/verify-rendered.cjs
     node tools/verify-rendered.cjs --keep     # 保留產生的 PNG 以便目視

   需求：
     - Chrome 或 Edge（--chrome 可指定路徑）
     - Python 3 + zxing-cpp（放在工作區的 .pydeps\，或用 PYTHONPATH 指定）
       沒有 zxing-cpp 時會明確回報 SKIPPED 並以非 0 結束碼結束（不會假裝通過）。
     - **必須在不受限的環境執行**：Chrome 需要建立具名管道（Mojo IPC），
       受限沙箱會直接拒絕；本腳本也會把檔案寫進 tools/out/。
   ============================================================ */
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');            // Huh-Full-BarCode/
const WS = path.resolve(ROOT, '..');                   // 工作區根目錄
const OUT = path.join(ROOT, 'tools', 'out');
const DL = path.join(OUT, 'rendered-downloads');
const PORT = 8246;
const DEBUG_PORT = 9468;

function parseArgs(argv) {
  const out = { chrome: null, python: null, keep: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--chrome') out.chrome = argv[++i];
    else if (a === '--python') out.python = argv[++i];
    else if (a === '--keep') out.keep = true;
  }
  return out;
}
const ARGS = parseArgs(process.argv);

function findChrome() {
  const candidates = [
    ARGS.chrome,
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium'
  ].filter(Boolean);
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return c; } catch (e) { /* 繼續找 */ }
  }
  return null;
}

const PYTHON_CANDIDATES = [
  ARGS.python,
  process.env.PYTHON,
  'C:\\Python314\\python.exe',
  'C:\\Python313\\python.exe',
  'C:\\Python312\\python.exe',
  'python3',
  'python'
].filter(Boolean);

function findPython() {
  for (const p of PYTHON_CANDIDATES) {
    try {
      const r = spawnSync(p, ['-c', 'import sys;print(sys.version_info[0])'], { encoding: 'utf8' });
      if (r.status === 0 && String(r.stdout).trim() === '3') return p;
    } catch (e) { /* 繼續找 */ }
  }
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- 極簡 CDP 客戶端 ---------------- */
function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 0;
    const pending = new Map();
    ws.addEventListener('open', () => resolve({
      send(method, params) {
        return new Promise((res, rej) => {
          const id = ++nextId;
          pending.set(id, { res, rej });
          ws.send(JSON.stringify({ id, method, params: params || {} }));
        });
      },
      close() { try { ws.close(); } catch (e) { /* 忽略 */ } }
    }));
    ws.addEventListener('message', (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch (err) { return; }
      if (m.id && pending.has(m.id)) {
        const { res, rej } = pending.get(m.id);
        pending.delete(m.id);
        if (m.error) rej(new Error(m.error.message)); else res(m.result);
      }
    });
    ws.addEventListener('error', () => reject(new Error('無法連上 DevTools WebSocket')));
  });
}

/* ---------------- 測資 ----------------
   每一種已實作的格式各一筆，值刻意涵蓋數字、英文、中文與 Emoji。 */
require(path.join(ROOT, 'assets', 'js', 'barcode1d.js'));
const B1D = globalThis.Barcode1D;

/**
 * 解碼器可能會把 UPC-A 正規化成前置 0 的 13 碼 EAN-13
 * （UPC-A 就是首位為 0 的 EAN-13），把 UPC-E 正規化成展開後的 UPC-A。
 * 這些都是等價寫法，必須算通過。
 */
function acceptedValues(expect, format) {
  const list = [expect];
  if (format === 'upca') list.push('0' + expect);
  if (format === 'upce') list.push('0' + B1D.expandUPCEToUPCA(expect));
  return list;
}

const CASES = [
  { format: 'upca', value: '03600029145', expect: '036000291452' },
  { format: 'upce', value: '01234565', expect: '01234565' },
  { format: 'ean13', value: '590123412345', expect: '5901234123457' },
  { format: 'code128', value: 'HUH*FL901', expect: 'HUH*FL901' },
  { format: 'qrcode', value: 'HUH*FL901', expect: 'HUH*FL901' },
  { format: 'datamatrix', value: 'HUH*FL901', expect: 'HUH*FL901' },
  { format: 'pdf417', value: 'HUH*FL901', expect: 'HUH*FL901' },
  { format: 'datamatrix', value: '測試中文內容', expect: '測試中文內容' },
  { format: 'pdf417', value: '測試中文內容', expect: '測試中文內容' },
  { format: 'qrcode', value: '測試中文內容 😀', expect: '測試中文內容 😀' }
];

/* ---------------- 主流程 ---------------- */
async function main() {
  const chromePath = findChrome();
  if (!chromePath) {
    console.error('找不到 Chrome／Edge，請用 --chrome 指定路徑。');
    return 2;
  }
  const pythonPath = findPython();
  if (!pythonPath) {
    console.error('找不到 Python 3，請用 --python 指定路徑。');
    return 2;
  }

  fs.mkdirSync(DL, { recursive: true });
  for (const name of fs.readdirSync(DL)) {
    try { fs.rmSync(path.join(DL, name), { force: true }); } catch (e) { /* 忽略 */ }
  }

  const nodePath = process.execPath;
  const server = spawn(nodePath,
    [path.join(ROOT, 'tools', 'serve.cjs'), String(PORT), '--download-dir', DL],
    { cwd: ROOT, stdio: 'ignore' });

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-rendered-'));
  const chrome = spawn(chromePath, [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run',
    '--no-default-browser-check', '--disable-extensions',
    '--disable-background-networking', '--disable-crash-reporter', '--disable-breakpad',
    '--remote-debugging-port=' + DEBUG_PORT, '--user-data-dir=' + profile, 'about:blank'
  ], { stdio: 'ignore' });

  const manifest = [];
  try {
    await sleep(1500);

    let wsUrl = null;
    for (let i = 0; i < 80 && !wsUrl; i++) {
      try {
        const list = await (await fetch('http://127.0.0.1:' + DEBUG_PORT + '/json/list')).json();
        const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) wsUrl = page.webSocketDebuggerUrl;
      } catch (e) { /* 還沒起來 */ }
      if (!wsUrl) await sleep(300);
    }
    if (!wsUrl) throw new Error('等待 DevTools 端點逾時（Chrome 是否在受限環境下被擋住？）');

    const cdp = await connect(wsUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Page.navigate', { url: 'http://127.0.0.1:' + PORT + '/Huh-BarCode.html' });
    await sleep(900);
    await cdp.send('Runtime.evaluate', { expression: 'try{localStorage.clear()}catch(e){}', returnByValue: true });
    await cdp.send('Page.reload');
    await sleep(1500);

    for (let i = 0; i < CASES.length; i++) {
      const c = CASES[i];
      const expr = `(async function () {
        var Q = window.QRStudio;
        var V = ${JSON.stringify(c.value)};
        function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
        Q.setFormat(${JSON.stringify(c.format)});
        var ta = document.getElementById('input');
        ta.value = V;
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        // 輸入有 260ms 的 debounce：要等到 state.input 與項目內容都換成新值才算編碼完成
        var t0 = Date.now(), ready = false;
        while (Date.now() - t0 < 10000) {
          var it = Q.state.items;
          if (Q.state.input === V && it.length === 1 && it[0].value === V &&
              (it[0].qr || it[0].symbol || it[0].error)) { ready = true; break; }
          await sleep(100);
        }
        if (!ready) return 'TIMEOUT-ENCODE';
        if (Q.state.items[0].error) return 'ERROR: ' + Q.state.items[0].error;
        document.getElementById('optFormat').value = 'png';
        document.getElementById('optFormat').dispatchEvent(new Event('change', { bubbles: true }));
        Q.state.lastSaved = null;
        document.getElementById('btnDownloadAll').click();
        t0 = Date.now();
        while (Date.now() - t0 < 20000) {
          if (Q.state.lastSaved) break;
          await sleep(120);
        }
        return Q.state.lastSaved ? JSON.stringify(Q.state.lastSaved) : 'TIMEOUT-SAVE';
      })()`;
      const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      const value = r.result && r.result.value;
      console.log('  ' + c.format.padEnd(11) + JSON.stringify(c.value).padEnd(20) + ' -> ' + value);
      if (value && value.indexOf('{') === 0) {
        const info = JSON.parse(value);
        manifest.push({
          id: c.format + '-' + i,
          file: info.path || path.join(DL, info.name),
          expect: acceptedValues(c.expect, c.format),
          label: c.value
        });
      }
      await sleep(200);
    }
    cdp.close();
  } finally {
    try { chrome.kill(); } catch (e) { /* 忽略 */ }
    try { server.kill(); } catch (e) { /* 忽略 */ }
    await sleep(600);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* 忽略 */ }
  }

  if (!manifest.length) {
    console.log('\n沒有任何檔案被產生，無法驗證。');
    return 1;
  }

  /* ---------------- 用 zxing-cpp 解回磁碟上的 PNG ---------------- */
  const manifestPath = path.join(OUT, 'rendered-manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  const pyFile = path.join(OUT, 'rendered-decode.py');
  const py = `# 由 tools/verify-rendered.cjs 產生；用 zxing-cpp 解回應用程式下載的 PNG。
import json
import os
import sys

sys.path.insert(0, r'${path.join(WS, '.pydeps')}')
if os.environ.get('PYTHONPATH'):
    sys.path.insert(0, os.environ['PYTHONPATH'])

import numpy as np
import cv2

try:
    import zxingcpp
except Exception as exc:
    print('SKIPPED: zxingcpp unavailable (%s)' % exc)
    print('SUMMARY 0/0 passed (SKIPPED)')
    sys.exit(2)

MANIFEST = r'${manifestPath}'
with open(MANIFEST, encoding='utf-8') as fh:
    man = json.load(fh)

ok = 0
for m in man:
    p = m['file']
    if not os.path.exists(p):
        print('FAIL  %-16s 檔案不存在' % m['id'])
        continue
    # cv2.imread 在 Windows 上讀不了中文檔名，改用 imdecode
    img = cv2.imdecode(np.fromfile(p, dtype=np.uint8), cv2.IMREAD_GRAYSCALE)
    if img is None:
        print('FAIL  %-16s 影像解碼失敗' % m['id'])
        continue
    got = [r.text for r in zxingcpp.read_barcodes(img)]
    good = any(t in m['expect'] for t in got)
    ok += 1 if good else 0
    print('%s  %-16s 輸入=%-18r 解出=%r' % ('PASS' if good else 'FAIL', m['id'], m['label'], got))

print('')
print('SUMMARY %d/%d passed' % (ok, len(man)))
sys.exit(0 if ok == len(man) else 1)
`;
  fs.writeFileSync(pyFile, py);

  console.log('\n用 zxing-cpp 解回下載的 PNG：');
  const out = spawnSync(pythonPath, ['-X', 'utf8', pyFile], { encoding: 'utf8' });
  console.log(out.stdout || '');
  if (out.stderr) console.error(String(out.stderr).slice(0, 2000));

  if (!ARGS.keep) {
    /* 預設清掉產物；--keep 可保留以便目視 */
    for (const name of fs.readdirSync(DL)) {
      try { fs.rmSync(path.join(DL, name), { force: true }); } catch (e) { /* 忽略 */ }
    }
    try { fs.rmSync(manifestPath, { force: true }); } catch (e) { /* 忽略 */ }
    try { fs.rmSync(pyFile, { force: true }); } catch (e) { /* 忽略 */ }
  } else {
    console.log('產物保留在：' + DL);
  }

  return out.status === 0 ? 0 : (out.status === 2 ? 2 : 1);
}

main().then((code) => process.exit(code)).catch((err) => {
  console.error('執行失敗：' + (err && err.stack ? err.stack : err));
  process.exit(2);
});
