#!/usr/bin/env node
/* ============================================================
   tools/run-browser-tests.cjs — 用 CDP 執行瀏覽器測試並取回文字結果
   ------------------------------------------------------------
   為什麼不用 `chrome --headless --screenshot`：
   1. Chrome 在 Windows 是 GUI 子系統程式，stdout 無法可靠重導，
      所以 `--dump-dom` 收不到東西，只能靠截圖目視。
   2. `--virtual-time-budget` 會與需要真實 I/O 的 API（canvas.toBlob、
      Blob.arrayBuffer）互卡，測試會停在半途。
   本工具改用 DevTools Protocol：以真實時間執行頁面，再透過
   Runtime.evaluate 把測試結果當字串取回來，因此可以精確比對、
   也能直接用結束碼判斷成敗。

   用法：
     node tools/run-browser-tests.cjs
     node tools/run-browser-tests.cjs --port 8123 --chrome "C:\\...\\chrome.exe"
     node tools/run-browser-tests.cjs --json

   需要先啟動靜態伺服器（apptest 需 http:// 才能跨框架存取）：
     node tools/serve.cjs 8123
   ============================================================ */
'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

/* ---------------- 參數 ---------------- */
function parseArgs(argv) {
  const out = { port: 8123, chrome: null, json: false, timeout: 120000, shots: null };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--port') out.port = Number(argv[++i]);
    else if (a === '--chrome') out.chrome = argv[++i];
    else if (a === '--json') out.json = true;
    else if (a === '--timeout') out.timeout = Number(argv[++i]);
    else if (a === '--shots') out.shots = argv[++i];
  }
  return out;
}

const ARGS = parseArgs(process.argv);
const DEBUG_PORT = 9333;

const CHROME_CANDIDATES = [
  ARGS.chrome,
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium'
].filter(Boolean);

function findChrome() {
  for (const candidate of CHROME_CANDIDATES) {
    try { if (fs.existsSync(candidate)) return candidate; } catch (e) { /* 繼續找 */ }
  }
  return null;
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/* ---------------- 極簡 CDP 客戶端 ---------------- */
function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 0;
    const pending = new Map();

    ws.addEventListener('open', () => {
      resolve({
        send(method, params) {
          return new Promise((res, rej) => {
            const id = ++nextId;
            pending.set(id, { res, rej });
            ws.send(JSON.stringify({ id, method, params: params || {} }));
          });
        },
        close() { try { ws.close(); } catch (e) { /* 忽略 */ } }
      });
    });

    ws.addEventListener('message', (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch (e) { return; }
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      }
    });

    ws.addEventListener('error', () => reject(new Error('無法連上 DevTools WebSocket')));
  });
}

async function waitForDevTools(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch('http://127.0.0.1:' + DEBUG_PORT + '/json/list');
      const list = await res.json();
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch (e) { /* 還沒起來 */ }
    await sleep(300);
  }
  throw new Error('等待 DevTools 端點逾時');
}

/* 在頁面內等待測試頁把結果寫進 document.title，再取回整份結果文字 */
function collectorExpression() {
  return `new Promise(function (resolve) {
    var t0 = Date.now();
    (function poll() {
      var title = document.title || '';
      if (/^(APPTEST|SELFTEST)-(OK|FAIL)$/.test(title)) {
        var el = document.getElementById('results');
        resolve(title + '\\n' + (el ? el.textContent : '(no results element)'));
        return;
      }
      if (Date.now() - t0 > ${ARGS.timeout}) {
        var el2 = document.getElementById('results');
        resolve('TIMEOUT\\n' + (el2 ? el2.textContent : '(no results element)'));
        return;
      }
      setTimeout(poll, 200);
    })();
  })`;
}

/* ---------------- 截圖（讓文件裡的畫面可以重現） ---------------- */
async function waitForAppDrawn(cdp, timeoutMs) {
  const expr = `(function () {
    var cards = document.querySelectorAll('#outputGrid .card');
    var canvases = document.querySelectorAll('#outputGrid .card canvas');
    if (!cards.length || canvases.length !== cards.length) return false;
    for (var i = 0; i < canvases.length; i++) {
      if (canvases[i].width <= 20) return false;
    }
    return true;
  })()`;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true });
      if (r && r.result && r.result.value === true) return true;
    } catch (e) { /* 頁面還在載入 */ }
    await sleep(250);
  }
  return false;
}

async function captureScreenshots(cdp, port, outDir) {
  const pageUrl = (hash) => 'http://127.0.0.1:' + port + '/' + SERVER.appPage + (hash || '');
  const shots = [
    {
      // 使用者第一次開啟時真正看到的畫面：輸入框完全空白
      file: 'app.png',
      url: pageUrl(),
      size: { width: 1500, height: 940 }
    },
    {
      // 填入示範資料後的樣子（#demo）
      file: 'app-demo.png',
      url: pageUrl('#demo'),
      size: { width: 1500, height: 940 },
      waitDrawn: true
    },
    {
      // 窄螢幕：用來確認頁首的維修聯絡電話沒有被隱藏。
      // 此寬度下版面會堆疊、輸出區落在畫面之外，因此不等待繪製完成。
      file: 'app-narrow.png',
      url: pageUrl('#demo'),
      size: { width: 760, height: 900 }
    },
    {
      // EAN-13：切換格式並填入示範資料後截圖
      file: 'app-ean13.png',
      url: pageUrl(),
      size: { width: 1500, height: 940 },
      waitDrawn: true,
      prep: `(function () {
        QRStudio.setFormat('ean13');
        var ta = document.getElementById('input');
        ta.value = [
          '590123412345\\t商品條碼 A-01',
          '400638133393\\t商品條碼 A-02',
          '978020137962\\t書籍 ISBN',
          '471234567890\\t自有商品碼'
        ].join('\\n');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`
    },
    {
      // Code 128：切換格式並填入示範資料後截圖
      file: 'app-code128.png',
      url: pageUrl(),
      size: { width: 1500, height: 940 },
      waitDrawn: true,
      prep: `(function () {
        QRStudio.setFormat('code128');
        var ta = document.getElementById('input');
        ta.value = [
          'HUH*FL901\\t產品標籤 A-01',
          'SKU-2024-0001\\t庫存編號 1',
          '1234567890\\t純數字（自動使用 Code C）',
          'LOC-A-01-02\\t儲位代碼'
        ].join('\\n');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`
    },
    {
      // UPC-A：預設尺寸應為 500 × 200（一維條碼）
      file: 'app-upca.png',
      url: pageUrl(),
      size: { width: 1500, height: 940 },
      waitDrawn: true,
      prep: `(function () {
        QRStudio.setFormat('upca');
        var ta = document.getElementById('input');
        ta.value = [
          '03600029145\\t商品條碼 A-01',
          '01234567890\\t商品條碼 A-02',
          '04210000526\\t商品條碼 A-03'
        ].join('\\n');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`
    },
    {
      // Data Matrix：預設尺寸應回到 300 × 300（二維條碼）
      file: 'app-datamatrix.png',
      url: pageUrl(),
      size: { width: 1500, height: 940 },
      waitDrawn: true,
      prep: `(function () {
        QRStudio.setFormat('datamatrix');
        var ta = document.getElementById('input');
        ta.value = [
          'HUH*FL901\\t產品標籤 A-01',
          'HUH*FL902\\t產品標籤 A-02',
          '測試中文內容 😀\\t中文與表情符號',
          'https://example.com/商品/12345\\t商品連結'
        ].join('\\n');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`
    },
    {
      // PDF417：會保持自己的長寬比（不拉伸）
      file: 'app-pdf417.png',
      url: pageUrl(),
      size: { width: 1500, height: 940 },
      waitDrawn: true,
      prep: `(function () {
        QRStudio.setFormat('pdf417');
        var ta = document.getElementById('input');
        ta.value = [
          'HUH*FL901\\t產品標籤 A-01',
          'SKU-2024-0001\\t庫存編號 1',
          '測試中文內容\\t中文資料'
        ].join('\\n');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`
    },
    {
      file: 'selftest.png',
      url: 'http://127.0.0.1:' + port + '/tools/selftest.html',
      size: { width: 1000, height: 1180 },
      waitTitle: /^SELFTEST-/
    },
    {
      file: 'apptest.png',
      url: 'http://127.0.0.1:' + port + '/tools/apptest.html',
      size: { width: 1340, height: 1100 },
      waitTitle: /^APPTEST-/
    }
  ];

  const results = [];
  for (const shot of shots) {
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: shot.size.width, height: shot.size.height, deviceScaleFactor: 1, mobile: false
    });

    // 先載入一次以便清掉 localStorage，再重新載入取得可決定的乾淨狀態。
    // 少了這一步，截圖會拍到前一個測試留下的輸入與選項。
    await cdp.send('Page.navigate', { url: shot.url });
    await sleep(900);
    try {
      await cdp.send('Runtime.evaluate', {
        expression: 'try { localStorage.clear(); } catch (e) {}', returnByValue: true
      });
    } catch (e) { /* 忽略 */ }

    // 導覽到相同網址不會真正重新載入（瀏覽器視為同一次導覽），
    // 因此這裡必須用 Page.reload 才會重新讀取已清空的儲存狀態。
    await cdp.send('Page.reload', { ignoreCache: false });
    await sleep(1400);

    // 選用的前置操作（切換格式、填入示範資料…），在截圖前執行
    if (shot.prep) {
      try {
        await cdp.send('Runtime.evaluate', { expression: shot.prep, returnByValue: true });
      } catch (e) { /* 忽略前置操作失敗，仍照常截圖 */ }
      await sleep(900);
    }

    if (shot.waitDrawn) await waitForAppDrawn(cdp, 15000);
    if (shot.waitTitle) {
      const deadline = Date.now() + 120000;
      while (Date.now() < deadline) {
        const r = await cdp.send('Runtime.evaluate', { expression: 'document.title', returnByValue: true });
        if (r && r.result && shot.waitTitle.test(String(r.result.value))) break;
        await sleep(250);
      }
      await sleep(400);
    }

    const captured = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const target = path.join(outDir, shot.file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, Buffer.from(captured.data, 'base64'));
    results.push({ file: shot.file, bytes: fs.statSync(target).size });
  }
  return results;
}

/* ---------------- 清理測試產生的檔案 ----------------
   測試會實際透過 /__save 產生條碼檔案（單筆 PNG、多筆 ZIP）與探針檔。
   存檔位置現在是**使用者自己的 Downloads 資料夾**（可由 serve.cjs 的
   --download-dir 覆寫），為了不誤刪使用者自己的檔案，這裡做兩層保護：
     1. 測試前先快照，只處理「跑完之後才出現」的檔案；
     2. 只刪除符合本工具輸出命名的檔案（NNN-*.png、qrcodes-*.zip、探針檔）。
   ------------------------------------------------------------ */

/** 測試期間由 /__status 取得的伺服器資訊。 */
const SERVER = { appPage: 'Huh-BarCode.html', downloadDir: null };

function fetchServerInfo() {
  return fetch('http://127.0.0.1:' + ARGS.port + '/__status', { cache: 'no-store' })
    .then((res) => (res.ok ? res.json() : null))
    .then((info) => {
      if (info && typeof info === 'object') {
        if (info.appPage) SERVER.appPage = info.appPage;
        if (info.downloadDir) SERVER.downloadDir = info.downloadDir;
      }
      return SERVER;
    })
    .catch(() => SERVER);
}

/** 存檔資料夾：以伺服器回報的為準，取不到時沿用 serve.cjs 的預設邏輯。 */
function downloadDirPath() {
  if (SERVER.downloadDir) return SERVER.downloadDir;
  const home = os.homedir();
  if (home) return path.join(home, 'Downloads');
  return path.join(ROOT, 'Downloads');
}

/** 這個檔名看起來是「本工具產生的」嗎？（用來避免誤刪使用者檔案） */
function looksLikeToolOutput(name) {
  return /^\d+-.*\.(png|jpg|jpeg|webp|svg)$/i.test(name) ||
         /^qrcodes-\d{8}-\d{4}( \(\d+\))?\.zip$/i.test(name) ||
         /^__apptest_/.test(name) ||
         /^__probe_/.test(name);
}

function snapshotDownloads() {
  const dir = downloadDirPath();
  if (!fs.existsSync(dir)) return null;
  return { dir: dir, files: new Set(fs.readdirSync(dir)) };
}

function cleanTestArtifacts(snapshot) {
  const dir = downloadDirPath();
  if (!fs.existsSync(dir)) return [];
  const removed = [];
  for (const name of fs.readdirSync(dir)) {
    if (snapshot && snapshot.files.has(name)) continue;   // 使用者原有的檔案一律不動
    if (!looksLikeToolOutput(name)) continue;             // 只清本工具產生的檔名
    try { fs.rmSync(path.join(dir, name), { force: true }); removed.push(name); } catch (e) { /* 忽略 */ }
  }
  return removed;
}

/* ---------------- 主流程 ---------------- */
async function main() {
  const chromePath = findChrome();
  if (!chromePath) {
    console.error('找不到 Chrome／Edge，請用 --chrome 指定路徑。');
    return 2;
  }

  // 先問伺服器：主頁檔名與實際的存檔資料夾。
  // 存檔位置可能是使用者自己的 Downloads，必須以伺服器回報的為準。
  await fetchServerInfo();

  // 測試會實際產生檔案，先記下 Downloads 原本的內容
  const downloadSnapshot = snapshotDownloads();

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cdp-'));
  const child = spawn(chromePath, [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-crash-reporter',
    '--disable-breakpad',
    '--remote-debugging-port=' + DEBUG_PORT,
    '--user-data-dir=' + profile,
    'about:blank'
  ], { stdio: 'ignore', detached: false });

  const pages = [
    { name: 'apptest', url: 'http://127.0.0.1:' + ARGS.port + '/tools/apptest.html', ok: 'APPTEST-OK' },
    { name: 'selftest', url: 'http://127.0.0.1:' + ARGS.port + '/tools/selftest.html', ok: 'SELFTEST-OK' }
  ];

  const summary = [];
  let failures = 0;

  try {
    const wsUrl = await waitForDevTools(20000);
    const cdp = await connect(wsUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    for (const page of pages) {
      await cdp.send('Page.navigate', { url: page.url });
      await sleep(600);

      let text;
      try {
        const result = await cdp.send('Runtime.evaluate', {
          expression: collectorExpression(),
          awaitPromise: true,
          returnByValue: true
        });
        text = result && result.result ? result.result.value : '(沒有回傳值)';
      } catch (err) {
        text = 'ERROR ' + err.message;
      }

      if (!text) text = '(空結果)';
      const lines = String(text).split('\n');
      const title = lines[0];
      const pass = title === page.ok;
      if (!pass) failures++;

      summary.push({ name: page.name, title: title, pass: pass, text: String(text) });

      if (!ARGS.json) {
        console.log('================ ' + page.name + ' ================');
        console.log(String(text));
        console.log('');
      }
    }

    if (ARGS.shots) {
      const outDir = path.resolve(ARGS.shots);
      const shots = await captureScreenshots(cdp, ARGS.port, outDir);
      if (!ARGS.json) {
        console.log('================ 截圖 ================');
        shots.forEach((s) => console.log('  ' + s.file + '  ' + s.bytes + ' bytes'));
        console.log('');
      }
    }

    cdp.close();
  } finally {
    try { child.kill(); } catch (e) { /* 忽略 */ }
    await sleep(500);
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* 忽略 */ }

    const removed = cleanTestArtifacts(downloadSnapshot);
    if (removed.length && !ARGS.json) {
      console.log('已清理測試產生的檔案：' + removed.join(', '));
      console.log('');
    }
  }

  if (ARGS.json) {
    console.log(JSON.stringify(summary.map((s) => ({
      name: s.name, title: s.title, pass: s.pass,
      failures: (s.text.match(/\[FAIL\]/g) || []).length
    })), null, 2));
  } else {
    console.log('================ 總結 ================');
    summary.forEach((s) => {
      const failCount = (s.text.match(/\[FAIL\]/g) || []).length;
      console.log('  ' + (s.pass ? 'PASS' : 'FAIL') + '  ' + s.name +
        '  (' + s.title + ', ' + failCount + ' 項失敗)');
    });
  }

  return failures ? 1 : 0;
}

main().then((code) => process.exit(code)).catch((err) => {
  console.error('執行失敗：' + (err && err.stack ? err.stack : err));
  process.exit(2);
});
