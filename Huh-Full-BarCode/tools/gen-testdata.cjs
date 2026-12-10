/* ============================================================
   tools/gen-testdata.cjs
   ------------------------------------------------------------
   產生驗證用的測試資料：
     1. qr-matrices.json — 各測試字串的 QR 模組矩陣
     2. sample.zip       — 由 assets/js/zip.js 產生的壓縮檔
   接著由 tools/verify_qr_decode.py 以獨立撰寫的解碼器驗證。
   ============================================================ */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const outDir = process.argv[2] || path.join(ROOT, 'tools', 'out');
fs.mkdirSync(outDir, { recursive: true });

/* ---------- 1. QR 矩陣 ---------- */
const qrcode = require(path.join(ROOT, 'assets', 'js', 'vendor', 'qrcode-generator.js'));
qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8'];

const cases = [
  { text: 'huh*FL901', ec: 'L' },
  { text: 'huh*FL901', ec: 'M' },
  { text: 'huh*FL901', ec: 'Q' },
  { text: 'huh*FL901', ec: 'H' },
  { text: '測試字', ec: 'L' },
  { text: '測試字', ec: 'M' },
  { text: 'A'.repeat(30), ec: 'L' },
  { text: 'https://example.com/商品/12345', ec: 'M' },
  { text: 'A'.repeat(60), ec: 'L' },
  { text: 'QR 碼測試 😀 emoji', ec: 'L' }
];

const results = cases.map((testCase) => {
  const qr = qrcode(0, testCase.ec);
  qr.addData(testCase.text, 'Byte');
  qr.make();

  const n = qr.getModuleCount();
  const matrix = [];
  for (let r = 0; r < n; r++) {
    const row = [];
    for (let c = 0; c < n; c++) row.push(qr.isDark(r, c) ? 1 : 0);
    matrix.push(row);
  }

  return {
    text: testCase.text,
    ec: testCase.ec,
    version: (n - 17) / 4,
    moduleCount: n,
    matrix
  };
});

fs.writeFileSync(
  path.join(outDir, 'qr-matrices.json'),
  JSON.stringify(results, null, 0)
);
console.log('qr-matrices.json: ' + results.length + ' cases, versions = ' +
  [...new Set(results.map((r) => r.version))].sort((a, b) => a - b).join(',') +
  ', ec = ' + [...new Set(results.map((r) => r.ec))].join(','));

/* ---------- 2. 一維條碼（EAN-13 / Code 128） ---------- */
require(path.join(ROOT, 'assets', 'js', 'barcode1d.js'));
const B1D = globalThis.Barcode1D;

/** 固定種子的 PRNG，確保每次產生的測試資料完全相同。 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rnd = mulberry32(20261016);

const eanInputs = [
  '5901234123457', '4006381333931', '9780201379624', '1234567890128',
  '0000000000000', '9999999999994',
  '590123412345',     // 12 位：檢查碼需自動補上
  '400638133393',     // 12 位
  '123456789012'      // 12 位
];
for (let i = 0; i < 200; i++) {
  let s = '';
  for (let k = 0; k < 12; k++) s += Math.floor(rnd() * 10);
  eanInputs.push(s);                                  // 12 位：測自動補檢查碼
  eanInputs.push(s + B1D.ean13CheckDigit(s));         // 13 位：測檢查碼驗證
}

const C128_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 -_.*/+%$!?:#@&()[]{}\'"<>;=,^~`|\\';
const c128Inputs = [
  'ABC-1234', 'HUH*FL901', 'SKU-2024-0001', 'A', '1', '12', '123', '1234',
  '1234567890', 'ABC123456789', '12AB', 'AB12', 'Test 123456789 end',
  '!@#$%^&*()', 'abcXYZ019', 'Z9', '0000000000000000000',
  'A1B2C3D4E5', 'http://example.com/x?y=1'
];
for (let i = 0; i < 200; i++) {
  let len = 1 + Math.floor(rnd() * 24);
  let s = '';
  for (let k = 0; k < len; k++) {
    // 刻意混入數字段，以涵蓋 Code C 的切換邏輯
    if (rnd() < 0.35) {
      s += String(Math.floor(rnd() * 10));
    } else {
      s += C128_CHARS[Math.floor(rnd() * C128_CHARS.length)];
    }
  }
  if (s.length) c128Inputs.push(s);
}

const barcode1dCases = [];
eanInputs.forEach((input, i) => {
  const sym = B1D.encode('ean13', input);
  barcode1dCases.push({ id: 'ean13-' + i, format: 'ean13', input, text: sym.text, bits: sym.bits });
});

/* ---------- UPC-A ---------- */
// '036000291452' 是公開的已知有效值；其餘一律用 11 位輸入讓編碼器自動補檢查碼，
// 避免手寫的檢查碼打錯（本專案開發過程中就踩過這個坑）。
const upcaInputs = [
  '036000291452',
  '03600029145', '01234567890', '04210000526',
  '00000000000', '99999999999', '12345678901'
];
for (let i = 0; i < 200; i++) {
  let s = '';
  for (let k = 0; k < 11; k++) s += Math.floor(rnd() * 10);
  upcaInputs.push(s);                                   // 11 位：測自動補檢查碼
  upcaInputs.push(s + B1D.upcaCheckDigit(s));           // 12 位：測檢查碼驗證
}
upcaInputs.forEach((input, i) => {
  const sym = B1D.encode('upca', input);
  barcode1dCases.push({ id: 'upca-' + i, format: 'upca', input, text: sym.text, bits: sym.bits });
});

/* ---------- UPC-E ---------- */
// 6 位輸入由編碼器算檢查碼，再推導出等價的 7 位與 8 位寫法；三種長度都要一致。
const upceInputs = ['01234565'];                        // 公開的已知有效值（8 位）
['123456', '004210', '042100', '999999'].forEach((x) => {
  const full = B1D.encode('upce', x).text;
  upceInputs.push(x);                                   // 6 位
  upceInputs.push(full.slice(1));                       // 7 位（數字系統 0 + 6 位 + 檢查碼）
  upceInputs.push(full);                                // 8 位
});
for (let i = 0; i < 200; i++) {
  let x = '';
  for (let k = 0; k < 6; k++) x += Math.floor(rnd() * 10);
  const full = B1D.encode('upce', x).text;
  upceInputs.push(x);
  upceInputs.push(full.slice(1));
  upceInputs.push(full);
}
upceInputs.forEach((input, i) => {
  const sym = B1D.encode('upce', input);
  barcode1dCases.push({ id: 'upce-' + i, format: 'upce', input, text: sym.text, bits: sym.bits });
});

c128Inputs.forEach((input, i) => {
  const sym = B1D.encode('code128', input);
  barcode1dCases.push({ id: 'code128-' + i, format: 'code128', input, text: sym.text, bits: sym.bits });
});

fs.writeFileSync(
  path.join(outDir, 'barcode1d.json'),
  JSON.stringify(barcode1dCases, null, 0)
);

const eanCount = eanInputs.length;
const upcaCount = upcaInputs.length;
const upceCount = upceInputs.length;
console.log('barcode1d.json: ' + barcode1dCases.length + ' cases（EAN-13 ' + eanCount +
            ' / UPC-A ' + upcaCount + ' / UPC-E ' + upceCount +
            ' / Code 128 ' + c128Inputs.length + '）');

/* ---------- 2b. 必須被拒絕的輸入 ---------- */
const invalidCases = [
  { format: 'ean13', input: '12345678901', note: '11 位（長度錯誤）' },
  { format: 'ean13', input: '12345678901234', note: '14 位（長度錯誤）' },
  { format: 'ean13', input: 'ABC123456789', note: '含非數字' },
  { format: 'ean13', input: '5901234123458', note: '檢查碼錯誤（應為 7）' },
  { format: 'ean13', input: '', note: '空字串' },
  { format: 'upca', input: '1234567890', note: '10 位（長度錯誤）' },
  { format: 'upca', input: '1234567890123', note: '13 位（長度錯誤）' },
  { format: 'upca', input: 'ABC000291452', note: '含非數字' },
  { format: 'upca', input: '036000291453', note: '檢查碼錯誤（應為 2）' },
  { format: 'upca', input: '', note: '空字串' },
  { format: 'upce', input: '12345', note: '5 位（長度錯誤）' },
  { format: 'upce', input: '123456789', note: '9 位（長度錯誤）' },
  { format: 'upce', input: 'ABCDEF', note: '含非數字字元' },
  { format: 'upce', input: '01234566', note: '檢查碼錯誤（應為 5）' },
  { format: 'upce', input: '21234565', note: '數字系統碼不是 0 或 1' },
  { format: 'upce', input: '', note: '空字串' },
  { format: 'code128', input: '', note: '空字串' },
  { format: 'code128', input: 'ABC\u0001DEF', note: '含控制字元' },
  { format: 'code128', input: '中文內容', note: '非 ASCII' },
  { format: 'code128', input: 'x'.repeat(201), note: '超過長度上限' }
];

let invalidPass = 0;
const invalidResults = invalidCases.map((c) => {
  let threw = false;
  let message = '';
  try {
    B1D.encode(c.format, c.input);
  } catch (err) {
    threw = true;
    message = err.message;
  }
  if (threw) invalidPass++;
  return { format: c.format, input: c.input, note: c.note, rejected: threw, message };
});

fs.writeFileSync(path.join(outDir, 'barcode1d-invalid.json'), JSON.stringify(invalidResults, null, 2));
console.log('barcode1d-invalid.json: ' + invalidPass + ' / ' + invalidCases.length + ' 筆正確被拒絕');
invalidResults.filter((r) => !r.rejected).forEach((r) => {
  console.log('  [警告] 應該被拒絕但沒有：' + r.format + ' / ' + JSON.stringify(r.input));
});

/* ---------- 2c. 二維條碼（Data Matrix / PDF417） ----------
   輸出模組矩陣，由 tools/verify_2d_decode.py 以獨立實作驗證
   （結構檢查、Reed-Solomon 校正子、以及 zxing-cpp 端到端解碼）。
   matrix 不含靜區；1 = 深色模組。 */
require(path.join(ROOT, 'assets', 'js', 'datamatrix.js'));
require(path.join(ROOT, 'assets', 'js', 'pdf417.js'));
const DataMatrix = globalThis.DataMatrix;
const PDF417 = globalThis.PDF417;

/** 把 symbol 轉成驗證器要的形狀。 */
function matrixCase(id, text, symbol, notes) {
  const matrix = symbol.matrix.map((row) => row.map((v) => (v ? 1 : 0)));
  return { id, text, matrix, notes: notes || '' };
}

const dmTexts = [
  'A', 'ABC', 'HUH*FL901', 'SKU-2024-0001', '0123456789',
  'Hello, World!', 'https://example.com/product/12345',
  '測試字', '測試中文內容 😀', '產品標籤 A-01',
  'THE QUICK BROWN FOX JUMPS OVER THE LAZY DOG',
  'A'.repeat(40), 'A'.repeat(120), 'A'.repeat(400),
  'X'.repeat(1000), 'y'.repeat(1500),
  '中文'.repeat(100)
];
const dmCases = dmTexts.map((t, i) => matrixCase('dm-' + i, t, DataMatrix.build(t),
  DataMatrix.build(t).sizeText));
fs.writeFileSync(path.join(outDir, 'datamatrix.json'), JSON.stringify(dmCases, null, 0));
const dmSizes = [...new Set(dmCases.map((c) => c.matrix.length))].sort((a, b) => a - b);
console.log('datamatrix.json: ' + dmCases.length + ' cases, 符號尺寸 ' + dmSizes.join('/'));

const pdfTexts = [
  'A', 'HUH*FL901', 'SKU-2024-0001', '0123456789',
  'THE QUICK BROWN FOX JUMPS OVER THE LAZY DOG',
  'Hello, World! 12345', '測試字', '測試中文內容 😀', '產品標籤 A-01',
  'A'.repeat(60), 'A'.repeat(200), 'A'.repeat(600),
  '1234567890'.repeat(20), 'x'.repeat(1400)
];
const pdfCases = pdfTexts.map((t, i) => {
  const s = PDF417.build(t);
  return matrixCase('pdf-' + i, t, s, s.sizeText + ' · ec' + s.ecLevel);
});
fs.writeFileSync(path.join(outDir, 'pdf417.json'), JSON.stringify(pdfCases, null, 0));
console.log('pdf417.json: ' + pdfCases.length + ' cases, 幾何 ' +
  [...new Set(pdfCases.map((c) => c.matrix.length + 'x' + c.matrix[0].length))].join(' / '));

/* ---------- 3. ZIP ---------- */
const zipSource = fs.readFileSync(path.join(ROOT, 'assets', 'js', 'zip.js'), 'utf8');
const sandbox = { Blob, TextEncoder, console };
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(zipSource, sandbox);

const binaryPayload = new Uint8Array(1024);
for (let i = 0; i < binaryPayload.length; i++) binaryPayload[i] = (i * 37 + 11) & 0xff;

const entries = [
  { name: '001-huh_FL901.png', data: binaryPayload },
  { name: '002-測試條碼.svg', data: '<svg><text>測試</text></svg>' },
  { name: '003-short.txt', data: 'hello zip' },
  { name: '004-empty.dat', data: new Uint8Array(0) }
];

(async () => {
  const blob = sandbox.ZipWriter.createZip(entries);
  const buffer = Buffer.from(await blob.arrayBuffer());
  fs.writeFileSync(path.join(outDir, 'sample.zip'), buffer);

  // 一併輸出期望值，供 Python 端比對
  const expected = entries.map((e) => ({
    name: e.name,
    size: (typeof e.data === 'string') ? new TextEncoder().encode(e.data).length : e.data.length,
    sha256: require('node:crypto')
      .createHash('sha256')
      .update(typeof e.data === 'string' ? Buffer.from(e.data, 'utf8') : Buffer.from(e.data))
      .digest('hex'),
    crc32: sandbox.ZipWriter.crc32(
      typeof e.data === 'string' ? new TextEncoder().encode(e.data) : e.data
    )
  }));
  fs.writeFileSync(path.join(outDir, 'zip-expected.json'), JSON.stringify(expected, null, 2));
  console.log('sample.zip: ' + buffer.length + ' bytes, ' + entries.length + ' entries');
})();
