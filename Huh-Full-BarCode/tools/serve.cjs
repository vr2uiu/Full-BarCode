#!/usr/bin/env node
/* ============================================================
   tools/serve.cjs — 本機靜態伺服器 ＋ 直接存檔端點
   ------------------------------------------------------------
   為什麼需要這支伺服器：
   網頁基於安全限制**無法指定下載路徑**，只能把檔案交給瀏覽器，
   由瀏覽器（與使用者的「另存新檔」設定）決定存到哪裡。
   若希望按下「下載全部」之後檔案**直接出現在 Downloads 資料夾**、
   不跳任何視窗，就必須有一個本機程式代為寫檔 —— 就是這支伺服器。

   啟動方式（雙擊專案根目錄的「啟動.bat」也可以）：

       node tools/serve.cjs                                  # 預設 http://127.0.0.1:8080
       node tools/serve.cjs 8123                             # 指定連接埠
       node tools/serve.cjs 8123 --download-dir "D:\labels"   # 指定存檔資料夾

   存檔位置（依優先順序）：
     1. --download-dir 指定的路徑（或環境變數 WMS_BARCODE_DOWNLOAD_DIR）
     2. **使用者的標準 Downloads 資料夾**（%USERPROFILE%\Downloads）← 預設
     3. 專案底下的 Downloads（取不到使用者家目錄時的備援）
   以上路徑不存在時都會自動建立。

   啟動後：
     - 瀏覽器開啟 http://127.0.0.1:<port>/Huh-BarCode.html
     - 頁面會自動偵測到本伺服器，之後「下載」與「下載全部」都會直接
       寫入上述資料夾
     - 若改用 file:// 直接開 Huh-BarCode.html，則維持原本的瀏覽器下載行為

   僅使用 Node.js 內建模組，不需要安裝任何套件。
   ============================================================ */
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

/* ------------------------------------------------------------
   命令列參數
   ------------------------------------------------------------
   兩種寫法都支援（相容舊版）：
     node tools/serve.cjs 8123
     node tools/serve.cjs 8123 --download-dir "C:\Users\me\Downloads"
   ------------------------------------------------------------ */
function parseArgs(argv) {
  const out = { port: 0, downloadDir: null };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--download-dir' || a === '--downloads') out.downloadDir = argv[++i];
    else if (a === '--port') out.port = Number(argv[++i]);
    else if (/^\d+$/.test(a)) out.port = Number(a);
  }
  if (!out.downloadDir && process.env.WMS_BARCODE_DOWNLOAD_DIR) {
    out.downloadDir = process.env.WMS_BARCODE_DOWNLOAD_DIR;
  }
  return out;
}

const ARGS = parseArgs(process.argv);
const PORT = ARGS.port || 8080;
const HOST = '127.0.0.1';
const ORIGIN = 'http://' + HOST + ':' + PORT;

/**
 * 預設的存檔資料夾：**使用者自己的 Downloads 資料夾**（%USERPROFILE%\Downloads）。
 *
 * 為什麼是這裡而不是專案資料夾：
 * 「Downloads」是使用者直覺上會去找檔案的地方，而且 Windows 的檔案總管
 * 側邊欄就有這個位置。取不到使用者家目錄時，才退回專案底下的 Downloads。
 */
function defaultDownloadDir() {
  try {
    const home = os.homedir();
    if (home) return path.join(home, 'Downloads');
  } catch (err) { /* 取不到就往下退回專案資料夾 */ }
  return path.join(ROOT, 'Downloads');
}

/** 單檔上傳上限（避免誤用時吃光磁碟） */
const MAX_UPLOAD_BYTES = 512 * 1024 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.zip': 'application/zip'
};

/** 主頁檔名。專案改名過（index.html → Huh-BarCode.html），兩種都接受。 */
const APP_PAGES = ['Huh-BarCode.html', 'index.html'];

function appPage() {
  for (const name of APP_PAGES) {
    try { if (fs.existsSync(path.join(ROOT, name))) return name; } catch (err) { /* 繼續找 */ }
  }
  return APP_PAGES[0];
}

/* ------------------------------------------------------------
   工具
   ------------------------------------------------------------ */

/**
 * 決定存檔資料夾，優先順序：
 *   1. `--download-dir <路徑>`（或環境變數 WMS_BARCODE_DOWNLOAD_DIR）
 *   2. 使用者的標準 Downloads 資料夾
 *   3. 專案底下的 Downloads
 * 不論走哪一條，資料夾不存在時都會自動建立。
 */
function resolveDownloadDir() {
  const wanted = ARGS.downloadDir
    ? path.resolve(ARGS.downloadDir)
    : defaultDownloadDir();

  try {
    fs.mkdirSync(wanted, { recursive: true });
    return wanted;
  } catch (err) {
    // 指定的路徑不能用（權限、磁碟不存在…）→ 退回專案資料夾，至少還能存檔
    const fallback = path.join(ROOT, 'Downloads');
    fs.mkdirSync(fallback, { recursive: true });
    return fallback;
  }
}

let cachedDownloadDir = null;

function ensureDownloadDir() {
  if (cachedDownloadDir && fs.existsSync(cachedDownloadDir)) return cachedDownloadDir;
  cachedDownloadDir = resolveDownloadDir();
  return cachedDownloadDir;
}

/** 清掉檔名中的路徑分隔與控制字元，確保只會在 Downloads 底下產生檔案。 */
function sanitizeName(raw) {
  let name = String(raw == null ? '' : raw)
    .replace(/[\\/]/g, '_')                 // 路徑分隔
    .replace(/[\u0000-\u001f\u007f]/g, '')  // 控制字元
    .replace(/^\.+/, '')                    // 開頭的點（避免 . 或 ..）
    .trim();

  if (name.length > 120) {
    const ext = path.extname(name).slice(0, 12);
    name = name.slice(0, 120 - ext.length) + ext;
  }
  return name || 'qrcode';
}

/** 若同名檔案已存在，改成 "name (1).ext"、"name (2).ext"… */
function uniquePath(dir, name) {
  const ext = path.extname(name);
  const base = path.basename(name, ext);
  let candidate = path.join(dir, name);
  let n = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, base + ' (' + n + ')' + ext);
    n++;
    if (n > 9999) break;
  }
  return candidate;
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

/* ------------------------------------------------------------
   直接存檔端點
   ------------------------------------------------------------ */

/**
 * 只接受來自本伺服器自己頁面的請求。
 * 瀏覽器對跨來源的 POST 一定會帶 Origin，據此擋掉其他網頁的請求；
 * 另外要求自訂標頭 X-QR-Save，跨來源時會觸發預檢（preflight）而被擋下。
 * 本伺服器不回應任何 CORS 標頭，因此外部網頁無法通過。
 */
function isSameOrigin(req) {
  const origin = req.headers.origin;
  if (origin && origin !== ORIGIN) return false;
  return req.headers['x-qr-save'] === '1';
}

function handleSave(req, res, query) {
  if (!isSameOrigin(req)) {
    sendJson(res, 403, { ok: false, error: '僅接受來自本工具頁面的存檔請求' });
    return;
  }

  const name = sanitizeName(query.get('name'));
  const chunks = [];
  let received = 0;
  let aborted = false;

  req.on('data', (chunk) => {
    if (aborted) return;
    received += chunk.length;
    if (received > MAX_UPLOAD_BYTES) {
      aborted = true;
      sendJson(res, 413, { ok: false, error: '檔案超過上限（512 MB）' });
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });

  req.on('error', () => { aborted = true; });

  req.on('end', () => {
    if (aborted) return;

    let dir;
    try {
      dir = ensureDownloadDir();
    } catch (err) {
      sendJson(res, 500, { ok: false, error: '無法建立 Downloads 資料夾：' + err.message });
      return;
    }

    const target = uniquePath(dir, name);

    // 雙重保險：最終路徑必須確實在 Downloads 之內
    const relative = path.relative(dir, target);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      sendJson(res, 403, { ok: false, error: '不合法的檔名' });
      return;
    }

    fs.writeFile(target, Buffer.concat(chunks), (err) => {
      if (err) {
        sendJson(res, 500, { ok: false, error: '寫入失敗：' + err.message });
        return;
      }
      const size = fs.statSync(target).size;
      console.log('  saved: ' + path.basename(target) + '  (' + size + ' bytes)');
      sendJson(res, 200, {
        ok: true,
        name: path.basename(target),
        size: size,
        dir: dir,
        path: target
      });
    });
  });
}

/* ------------------------------------------------------------
   伺服器
   ------------------------------------------------------------ */

const server = http.createServer((req, res) => {
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch (err) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('400 Bad Request');
    return;
  }

  // 讓頁面知道「現在有本機伺服器，可以直接存檔到 Downloads」
  if (url.pathname === '/__status') {
    let downloadDir;
    try {
      downloadDir = ensureDownloadDir();
    } catch (err) {
      downloadDir = defaultDownloadDir();
    }
    sendJson(res, 200, {
      ok: true,
      app: 'Huhtamaki HK (WMS-Barcode)',
      version: 2,
      appPage: appPage(),
      downloadDir: downloadDir,
      canSave: true
    });
    return;
  }

  if (url.pathname === '/__save') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: '請用 POST' });
      return;
    }
    handleSave(req, res, url.searchParams);
    return;
  }

  // 把剛存進 Downloads 的檔案讀回來（自動化測試用）。
  // 存檔資料夾現在位於專案之外（使用者自己的 Downloads），
  // 因此不能用一般的靜態路徑讀取，必須走這個受控的端點。
  if (url.pathname.indexOf('/__saved/') === 0) {
    let dir;
    try {
      dir = ensureDownloadDir();
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('500 ' + err.message);
      return;
    }
    const name = sanitizeName(decodeURIComponent(url.pathname.slice('/__saved/'.length)));
    const target = path.join(dir, name);
    const relative = path.relative(dir, target);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('403 Forbidden');
      return;
    }
    fs.readFile(target, (readErr, data) => {
      if (readErr) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('404 Not Found: ' + name);
        return;
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-store'
      });
      res.end(data);
    });
    return;
  }

  const pathname = decodeURIComponent(url.pathname);
  const target = path.resolve(ROOT, '.' + (pathname === '/' ? '/' + appPage() : pathname));
  const relative = path.relative(ROOT, target);

  // 防止跳脫專案目錄
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('403 Forbidden');
    return;
  }

  fs.stat(target, (statErr, stat) => {
    const file = (statErr || !stat.isDirectory()) ? target : path.join(target, appPage());

    fs.readFile(file, (readErr, data) => {
      if (readErr) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('404 Not Found: ' + pathname);
        return;
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-cache'
      });
      res.end(data);
    });
  });
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error('[ERROR] Port ' + PORT + ' is already in use.');
    console.error('        Try another port, e.g.  node tools/serve.cjs ' + (PORT + 1));
    console.error('        (If 啟動.bat is already running, just use that window.)');
  } else {
    console.error('[ERROR] Server error: ' + err.message);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  let dir;
  try {
    dir = ensureDownloadDir();
  } catch (err) {
    dir = defaultDownloadDir() + '  (could not create: ' + err.message + ')';
  }
  // 主控台輸出刻意只用 ASCII：Windows 主控台字碼頁（例：CP950）在
  // 重新導向時會把 UTF-8 中文變成亂碼。網頁介面本身仍是中文。
  console.log('============================================================');
  console.log('  Huhtamaki HK (WMS-Barcode) - local server is running');
  console.log('');
  console.log('  Open this address in your browser:');
  console.log('    ' + ORIGIN + '/' + appPage());
  console.log('');
  console.log('  Barcode files are saved directly to:');
  console.log('    ' + dir);
  console.log('');
  console.log('  Press Ctrl+C to stop.');
  console.log('============================================================');
});
