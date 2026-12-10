/* ============================================================
   parse.js — 純資料處理工具（不依賴 DOM，可獨立測試）
   ------------------------------------------------------------
   負責：輸入字串解析、CSV／TSV 解析、編碼偵測、檔名處理。
   ============================================================ */
(function (global) {
  'use strict';

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function clampNumber(value, min, max, fallback) {
    // 空字串要視為「未輸入」而非 0：Number('') === 0 會通過 isFinite，
    // 若直接把 0 拿去 clamp，使用者清空欄位時會得到最小值而不是預設值。
    if (value === null || value === undefined) return fallback;
    if (typeof value === 'string' && value.trim() === '') return fallback;

    var n = Number(value);
    if (!isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function pad(num, width) {
    var s = String(Math.abs(num));
    while (s.length < width) s = '0' + s;
    return (num < 0 ? '-' : '') + s;
  }

  /** 移除檔名中不合法或容易出錯的字元。 */
  function sanitizeFileName(s) {
    var out = String(s == null ? '' : s)
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
      .replace(/\s+/g, ' ')
      .trim();
    out = out.replace(/[. ]+$/, '');          // Windows 不允許結尾的句點或空白
    if (out.length > 48) out = out.slice(0, 48);
    return out || 'qrcode';
  }

  /**
   * 解析輸入文字：每行一筆，行內的 Tab 之後為顯示文字。
   * @param {string} text
   * @param {number} [maxItems]
   * @returns {Array<{value: string, caption: string}>}
   */
  function parseInput(text, maxItems) {
    var limit = maxItems || Infinity;
    var lines = String(text || '').split(/\r\n|\n|\r/);
    var items = [];

    for (var i = 0; i < lines.length; i++) {
      var raw = lines[i];
      if (!raw || !raw.trim()) continue;

      var value, caption = '';
      var tab = raw.indexOf('\t');
      if (tab !== -1) {
        value = raw.slice(0, tab).trim();
        caption = raw.slice(tab + 1).trim();
      } else {
        value = raw.trim();
      }
      if (!value) continue;

      items.push({ value: value, caption: caption });
      if (items.length >= limit) break;
    }
    return items;
  }

  /**
   * 解析分隔檔（支援引號、雙引號跳脫、CRLF）。
   * @param {string} text
   * @param {string} delimiter 單一字元
   * @returns {string[][]}
   */
  function parseDelimited(text, delimiter) {
    var rows = [];
    var row = [];
    var field = '';
    var inQuotes = false;
    var i = 0;

    while (i < text.length) {
      var ch = text[i];

      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          inQuotes = false; i++; continue;
        }
        field += ch; i++; continue;
      }

      // 引號只有在欄位開頭才代表「進入引號欄位」；
      // 欄位中段的引號一律視為普通字元（Excel 貼上常見），
      // 否則 `abc"def,ghi` 會把逗號也吞進同一欄，造成整列錯位。
      if (ch === '"') {
        if (field === '') { inQuotes = true; i++; continue; }
        field += ch; i++; continue;
      }
      if (ch === delimiter) { row.push(field); field = ''; i++; continue; }
      if (ch === '\r') {
        if (text[i + 1] === '\n') i++;
        row.push(field); field = ''; rows.push(row); row = []; i++; continue;
      }
      if (ch === '\n') {
        row.push(field); field = ''; rows.push(row); row = []; i++; continue;
      }
      field += ch; i++;
    }

    if (field !== '' || row.length) { row.push(field); rows.push(row); }

    // 濾掉整列空白的資料
    return rows.filter(function (r) {
      return r.some(function (cell) { return String(cell).trim() !== ''; });
    });
  }

  /** 從前幾列猜測分隔符號（逗號／分號／Tab／直線）。 */
  function detectDelimiter(text) {
    var candidates = [',', ';', '\t', '|'];
    var sample = String(text || '').split(/\r\n|\n|\r/).slice(0, 5).join('\n');
    var best = ',';
    var bestCount = 0;

    candidates.forEach(function (delimiter) {
      var firstRow = parseDelimited(sample, delimiter)[0];
      var count = firstRow ? firstRow.length - 1 : 0;
      if (count > bestCount) { bestCount = count; best = delimiter; }
    });

    return best;
  }

  /**
   * 第一列是否看起來像標題列。
   *
   * 關鍵：必須「每一欄」都像標題才判定為標題列。
   * 早期版本用 some()（任一欄像就算），導致第一筆資料若剛好含
   * 「內容／名稱／編號」等字（例如「產品名稱A」），會被誤判成標題而
   * 靜默丟掉第一筆資料。改成 every() 後偽陽性大幅降低。
   */
  function guessHeader(rows) {
    if (!rows || !rows.length) return false;

    var english = /^(value|values|data|datum|text|content|barcode|code|url|link|no|name|caption|label|title|description|desc|remark|note|qty|quantity|sku|id|qrcode|qr)$/i;
    var cjk = /(條碼|條形碼|二維碼|二維|內容|資料|數據|編號|序號|名稱|品名|文字|標籤|網址|連結|備註|說明|描述|數量|欄位|值)/;

    var cells = rows[0].filter(function (cell) {
      return String(cell == null ? '' : cell).trim() !== '';
    });
    if (!cells.length) return false;

    return cells.every(function (cell) {
      var s = String(cell).trim();
      if (s.length > 12) return false;
      // 標題是標籤，結尾通常是文字；資料值經常以數字結尾（例如「編號001」）。
      // 少了這條，單欄檔案的第一筆資料仍可能被誤判成標題。
      if (/\d$/.test(s)) return false;
      if (english.test(s)) return true;
      return /[\u4e00-\u9fff]/.test(s) && cjk.test(s);
    });
  }

  /**
   * 將檔案位元組解碼為字串，並處理 Excel 常見的編碼問題。
   * 順序：UTF-16 BOM → UTF-8 BOM → 嚴格 UTF-8 → Big5 → GBK → Shift_JIS → 寬鬆 UTF-8
   */
  function decodeBuffer(buffer) {
    var bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);

    if (bytes.length > 1 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
      return new TextDecoder('utf-16le').decode(bytes.subarray(2));
    }
    if (bytes.length > 1 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
      return new TextDecoder('utf-16be').decode(bytes.subarray(2));
    }
    if (bytes.length > 2 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
      return new TextDecoder('utf-8').decode(bytes.subarray(3));
    }

    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (err) {
      var legacy = ['big5', 'gbk', 'shift_jis'];
      for (var i = 0; i < legacy.length; i++) {
        try { return new TextDecoder(legacy[i]).decode(bytes); } catch (e) { /* 換下一種 */ }
      }
      return new TextDecoder('utf-8').decode(bytes);
    }
  }

  /** 產生「前綴 + 流水號 + 後綴」的序號清單。 */
  function buildSequence(opts) {
    var prefix = opts.prefix || '';
    var suffix = opts.suffix || '';
    var start = Number(opts.start) || 0;
    var count = clampNumber(opts.count, 1, 2000, 1);
    var step = Number(opts.step) || 1;
    var width = clampNumber(opts.pad, 0, 12, 0);

    var lines = [];
    for (var i = 0; i < count; i++) {
      var n = start + i * step;
      lines.push(prefix + (width > 0 ? pad(n, width) : String(n)) + suffix);
    }
    return lines;
  }

  global.QRTools = {
    escapeHtml: escapeHtml,
    clampNumber: clampNumber,
    pad: pad,
    sanitizeFileName: sanitizeFileName,
    parseInput: parseInput,
    parseDelimited: parseDelimited,
    detectDelimiter: detectDelimiter,
    guessHeader: guessHeader,
    decodeBuffer: decodeBuffer,
    buildSequence: buildSequence
  };
})(typeof window !== 'undefined' ? window : globalThis);
