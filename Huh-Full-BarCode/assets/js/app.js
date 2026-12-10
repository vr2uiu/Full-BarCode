/* ============================================================
   app.js — QR Code Studio 主程式
   ============================================================ */
(function () {
  'use strict';

  /* ------------------------------------------------------------
     小工具
     ------------------------------------------------------------ */
  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  };

  function debounce(fn, wait) {
    var timer = null;
    return function () {
      var args = arguments, self = this;
      clearTimeout(timer);
      timer = setTimeout(function () { fn.apply(self, args); }, wait);
    };
  }

  /**
   * 排程下一個工作批次。
   * 優先使用 requestAnimationFrame 以維持畫面流暢，但額外加上計時器保險：
   * 當分頁位於背景、或被無頭瀏覽器接管時，rAF 可能完全不被服務；
   * 若只依賴 rAF，繪製與編碼流程會永久停擺。
   */
  function later(fn) {
    var called = false;
    var rafId = requestAnimationFrame(function () {
      if (called) return;
      called = true;
      fn();
    });
    setTimeout(function () {
      if (called) return;
      called = true;
      cancelAnimationFrame(rafId);
      fn();
    }, 120);
  }

  // 純資料處理工具定義於 parse.js，這裡建立區域別名方便呼叫。
  var escapeHtml = QRTools.escapeHtml;
  var clampNumber = QRTools.clampNumber;
  var sanitizeFileName = QRTools.sanitizeFileName;
  var pad = QRTools.pad;
  var parseInput = QRTools.parseInput;
  var parseDelimited = QRTools.parseDelimited;
  var detectDelimiter = QRTools.detectDelimiter;
  var guessHeader = QRTools.guessHeader;
  var decodeBuffer = QRTools.decodeBuffer;

  function timestamp() {
    var d = new Date();
    return d.getFullYear() + pad(d.getMonth() + 1, 2) + pad(d.getDate(), 2) + '-' +
           pad(d.getHours(), 2) + pad(d.getMinutes(), 2);
  }

  function toast(message, type, ms) {
    var host = $('#toasts');
    var el = document.createElement('div');
    el.className = 'toast' + (type ? ' toast--' + type : '');
    el.textContent = message;
    host.appendChild(el);
    setTimeout(function () {
      el.classList.add('toast--out');
      setTimeout(function () { el.remove(); }, 220);
    }, ms || (type === 'err' ? 4600 : 2600));
  }

  function canvasToBlob(canvas, mime, quality) {
    return new Promise(function (resolve, reject) {
      if (canvas.toBlob) {
        canvas.toBlob(function (blob) {
          // 有些瀏覽器的 toBlob 對不支援的格式會回 null 而不是丟錯，
          // 這裡必須明確報錯，否則整批下載會靜默失敗。
          if (blob) resolve(blob);
          else reject(new Error('此瀏覽器無法輸出 ' + mime));
        }, mime, quality);
        return;
      }
      try {
        var dataUrl = canvas.toDataURL(mime, quality);
        var bin = atob(dataUrl.split(',')[1]);
        var bytes = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        resolve(new Blob([bytes], { type: mime }));
      } catch (err) {
        reject(err);
      }
    });
  }

  function saveBlob(blob, fileName) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 8000);
  }

  /* ------------------------------------------------------------
     狀態
     ------------------------------------------------------------ */
  var STORAGE_KEY = 'qrcode-studio:v1';
  var MAX_ITEMS = 3000;

  /**
   * 內建示範資料：以 index.html#demo 開啟時自動填入。
   * 用途是讓任何人（以及截圖驗證流程）不必手動輸入就能看到完整結果，
   * 也讓「產生驗證截圖」這件事可以重現。已有存檔內容時不會覆蓋。
   */
  var DEMO_INPUT = [
    'huh*FL901\t產品標籤 A-01',
    'huh*FL902\t產品標籤 A-02',
    'huh*FL903',
    'https://example.com/商品/12345\t商品連結',
    '測試中文內容 😀\t中文與表情符號',
    'SKU-2024-0001\t庫存編號 1',
    'SKU-2024-0002\t庫存編號 2',
    'SKU-2024-0003\t庫存編號 3',
    'WIFI:T:WPA;S:MyNetwork;P:my-password;H:false;\tWi-Fi 設定',
    'TEL:+886912345678\t聯絡電話',
    'huh*FL904\t產品標籤 A-04',
    'huh*FL905\t產品標籤 A-05'
  ].join('\n');

  var DEFAULT_OPTIONS = {
    showText: true,
    maxDisplayWidth: 120,
    width: 300,
    height: 300,
    lockAspect: true,
    marginMode: 'modules',
    marginPx: 10,
    marginModules: 4,
    ec: 'M',
    fg: '#000000',
    bg: '#ffffff',
    downloadFormat: 'png'
  };

  var state = {
    input: '',
    items: [],
    format: 'qrcode',        // 'qrcode' | 'ean13' | 'code128'
    options: Object.assign({}, DEFAULT_OPTIONS),
    theme: 'auto',
    webpSupported: null,     // 啟動時偵測，見 detectWebpSupport()
    localSave: null,         // 有本機伺服器時為 { downloadDir }，見 detectLocalSave()
    dirHandle: null,         // 使用者選定的存檔資料夾（File System Access API）
    lastSaved: null          // 最後一次存檔結果，供自動化測試驗證下載路徑
  };

  var buildToken = 0;
  var drawQueue = [];
  var drawing = false;
  var activeJob = null;

  var gridEl, emptyEl, countBadge, metaBadge, progressEl, progressFill, progressText, inputEl;

  /* ------------------------------------------------------------
     localStorage
     ------------------------------------------------------------ */
  // 儲存格式版本。日後若選項結構改變，只要遞增此號碼，
  // 舊資料就會被安全地忽略（而不是把不存在的欄位合併進來）。
  var STORAGE_VERSION = 1;
  var storageWarned = false;

  var persist = debounce(function () {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        version: STORAGE_VERSION,
        input: state.input,
        format: state.format,
        options: state.options,
        theme: state.theme
      }));
    } catch (err) {
      // 以前的版本在這裡完全靜默，使用者會以為設定有被記住。
      // 只在第一次失敗時提示，避免每次都跳。
      if (!storageWarned) {
        storageWarned = true;
        toast('無法保存設定（瀏覽器停用了儲存空間，或內容超過容量上限）。功能仍可正常使用。', 'err', 6000);
      }
    }
  }, 400);

  /**
   * 只接受 DEFAULT_OPTIONS 已知的欄位，並逐一做型別與範圍檢查。
   * 直接 Object.assign 會把舊版／損壞的欄位原封帶進來，
   * 之後任何讀取該欄位的程式碼都可能拿到非預期的值。
   */
  function mergeOptions(saved) {
    var out = Object.assign({}, DEFAULT_OPTIONS);
    if (!saved || typeof saved !== 'object') return out;

    Object.keys(DEFAULT_OPTIONS).forEach(function (key) {
      if (saved[key] !== undefined && saved[key] !== null) out[key] = saved[key];
    });

    out.maxDisplayWidth = clampNumber(out.maxDisplayWidth, 40, 800, DEFAULT_OPTIONS.maxDisplayWidth);
    out.width = clampNumber(out.width, 32, 4000, DEFAULT_OPTIONS.width);
    out.height = clampNumber(out.height, 32, 4000, DEFAULT_OPTIONS.height);
    out.marginPx = clampNumber(out.marginPx, 0, 400, DEFAULT_OPTIONS.marginPx);
    out.marginModules = clampNumber(out.marginModules, 0, 16, DEFAULT_OPTIONS.marginModules);
    out.showText = !!out.showText;
    out.lockAspect = !!out.lockAspect;

    if (['L', 'M', 'Q', 'H'].indexOf(out.ec) === -1) out.ec = DEFAULT_OPTIONS.ec;
    if (['modules', 'px'].indexOf(out.marginMode) === -1) out.marginMode = DEFAULT_OPTIONS.marginMode;
    if (!DOWNLOAD_FORMATS[out.downloadFormat]) out.downloadFormat = DEFAULT_OPTIONS.downloadFormat;
    if (!/^#[0-9a-f]{6}$/i.test(String(out.fg))) out.fg = DEFAULT_OPTIONS.fg;
    if (!/^#[0-9a-f]{6}$/i.test(String(out.bg))) out.bg = DEFAULT_OPTIONS.bg;

    return out;
  }

  function restore() {
    var raw;
    try { raw = localStorage.getItem(STORAGE_KEY); } catch (err) { return; }
    if (!raw) return;

    var saved;
    try { saved = JSON.parse(raw); } catch (err) { return; }
    if (!saved || typeof saved !== 'object') return;

    if (saved.version !== STORAGE_VERSION) {
      // 格式版本不符：保留輸入內容（那是使用者的資料），選項一律回預設。
      if (typeof saved.input === 'string') state.input = saved.input;
      return;
    }

    state.options = mergeOptions(saved.options);
    if (typeof saved.input === 'string') state.input = saved.input;
    if (SUPPORTED_FORMATS[saved.format]) state.format = saved.format;
    if (['auto', 'light', 'dark'].indexOf(saved.theme) !== -1) state.theme = saved.theme;
  }

  /* ------------------------------------------------------------
     左欄：格式清單
     ------------------------------------------------------------
     注意命名：這裡是「可選格式目錄」（陣列，用於左欄清單），
     與下面下載用的 DOWNLOAD_FORMATS（物件，格式→MIME/副檔名）不同。
     兩者曾經同名為 FORMATS，後者覆蓋前者導致 init() 直接拋錯。
     ------------------------------------------------------------ */
  var FORMAT_CATALOG = [
    { key: 'upca',   label: 'UPC-A',       group: '一維條碼', thumb: 'realupca', seed: 11 },
    { key: 'upce',   label: 'UPC-E',       group: '一維條碼', thumb: 'realupce', seed: 22 },
    { key: 'gs114',  label: 'GS1-14',      group: '一維條碼', thumb: 'bars',   seed: 33 },
    { key: 'ean8',   label: 'EAN-8',       group: '一維條碼', thumb: 'bars',   seed: 44 },
    { key: 'ean13',  label: 'EAN-13',      group: '一維條碼', thumb: 'realean13', seed: 55 },
    { key: 'code128',label: 'Code 128',    group: '一維條碼', thumb: 'realcode128', seed: 66 },
    { key: 'qrcode', label: 'QR Code',     group: '二維條碼', thumb: 'realqr', seed: 77 },
    { key: 'datamatrix', label: 'Data Matrix', group: '二維條碼', thumb: 'realdatamatrix', seed: 88 },
    { key: 'pdf417', label: 'PDF417',      group: '二維條碼', thumb: 'realpdf417', seed: 99 },
    { key: 'aztec',  label: 'Aztec Code',  group: '二維條碼', thumb: 'matrix', seed: 111 }
  ];

  /**
   * 目前已實作的格式。清單裡的其他項目只保留版面位置。
   * 新增格式時：這裡加一筆、encodeItem / 繪製分派加一個分支、
   * Huh-BarCode.html 的 script 若需要新模組也要加。
   *
   * kind 決定很多行為：
   *   '1d' → 條狀（Barcode1D），預設尺寸 500 × 200，沒有容錯等級
   *   '2d' → 矩陣（QRKit / DataMatrix / PDF417），預設尺寸 300 × 300
   * ec 為 true 者才有使用者可選的容錯等級（目前只有 QR Code）。
   */
  var SUPPORTED_FORMATS = {
    upca:       { label: 'UPC-A',       kind: '1d' },
    upce:       { label: 'UPC-E',       kind: '1d' },
    ean13:      { label: 'EAN-13',      kind: '1d' },
    code128:    { label: 'Code 128',    kind: '1d' },
    qrcode:     { label: 'QR Code',     kind: '2d', ec: true },
    datamatrix: { label: 'Data Matrix', kind: '2d' },
    pdf417:     { label: 'PDF417',      kind: '2d', keepAspect: true }
  };

  /**
   * 切換格式時的預設尺寸。
   * 一維條碼是橫長形（500 × 200），二維條碼是方形（300 × 300）。
   * 一維條碼不可能維持正方形，因此切到一維時會自動解除長寬鎖定。
   */
  var SIZE_PRESETS = {
    '1d': { width: 500, height: 200, lockAspect: false },
    '2d': { width: 300, height: 300, lockAspect: true }
  };

  /** 這個格式是不是二維（矩陣）條碼。 */
  function isMatrixFormat(format) {
    var info = SUPPORTED_FORMATS[format || state.format];
    return !info || info.kind === '2d';
  }

  /** 這個格式的使用者可選容錯等級是否有效（只有 QR Code 有）。 */
  function hasEcOption(format) {
    var info = SUPPORTED_FORMATS[format || state.format];
    return !!(info && info.ec);
  }

  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** 產生格式縮圖（已實作的格式都用真實編碼結果）。 */
  function thumbMarkup(kind, seed) {
    var linear = function (symbol) {
      return Barcode1D.buildSvg(symbol, {
        width: 200, height: 55, marginMode: 'modules',
        showText: false, fg: '#111111', bg: '#ffffff'
      });
    };
    var matrixThumb = function (module) {
      // 二維模組（QRKit / DataMatrix / PDF417）共用同一組算繪介面
      var opts = {
        width: 44, height: 44, marginMode: 'modules', marginModules: 2,
        showText: false, fg: '#111111', bg: '#ffffff'
      };
      if (kind === 'realpdf417') { opts.width = 44; opts.height = 20; }
      return module.buildSvg(module.build('HUH*FL901'), opts);
    };
    try {
      if (kind === 'realqr') return matrixThumb(QRKit);
      if (kind === 'realdatamatrix' && typeof DataMatrix !== 'undefined') {
        return matrixThumb(DataMatrix);
      }
      if (kind === 'realpdf417' && typeof PDF417 !== 'undefined') {
        return matrixThumb(PDF417);
      }
      if (kind === 'realean13') return linear(Barcode1D.encodeEAN13('5901234123457'));
      if (kind === 'realupca') return linear(Barcode1D.encodeUPCA('036000291452'));
      if (kind === 'realupce') return linear(Barcode1D.encodeUPCE('01234565'));
      if (kind === 'realcode128') return linear(Barcode1D.encodeCode128('HUH*FL901'));
    } catch (err) { /* 退回裝飾圖案 */ }

    var rnd = mulberry32(seed);
    var svg = '<svg viewBox="0 0 120 60" preserveAspectRatio="xMidYMid meet" aria-hidden="true">';
    svg += '<rect width="120" height="60" fill="#fff"/>';

    if (kind === 'bars') {
      var x = 6;
      while (x < 112) {
        var w = 1 + Math.floor(rnd() * 3);
        if (x + w > 114) break;
        svg += '<rect x="' + x + '" y="6" width="' + w + '" height="40" fill="#111"/>';
        x += w + 1 + Math.floor(rnd() * 3);
      }
    } else if (kind === 'stack') {
      for (var row = 0; row < 8; row++) {
        var y = 6 + row * 6.5;
        var bx = 6;
        while (bx < 112) {
          var bw = 1 + Math.floor(rnd() * 3);
          if (bx + bw > 114) break;
          if (rnd() > 0.35) svg += '<rect x="' + bx + '" y="' + y + '" width="' + bw + '" height="5" fill="#111"/>';
          bx += bw + 1 + Math.floor(rnd() * 2);
        }
      }
    } else {
      var n = 15, cell = 4, ox = 30, oy = 0;
      for (var r = 0; r < n; r++) {
        for (var c = 0; c < n; c++) {
          if (rnd() > 0.52) {
            svg += '<rect x="' + (ox + c * cell) + '" y="' + (oy + r * cell) + '" width="' + cell + '" height="' + cell + '" fill="#111"/>';
          }
        }
      }
      // 三個定位圖案
      [[0, 0], [0, 11], [11, 0]].forEach(function (p) {
        var fx = ox + p[1] * cell, fy = p[0] * cell;
        svg += '<rect x="' + fx + '" y="' + fy + '" width="' + (4 * cell) + '" height="' + (4 * cell) + '" fill="#111"/>';
        svg += '<rect x="' + (fx + cell) + '" y="' + (fy + cell) + '" width="' + (2 * cell) + '" height="' + (2 * cell) + '" fill="#fff"/>';
      });
    }

    svg += '</svg>';
    return svg;
  }

  /** 目前選取的格式在目錄中的 label。 */
  function formatLabel(format) {
    var info = SUPPORTED_FORMATS[format];
    return info ? info.label : format;
  }

  function renderFormatList() {
    var host = $('#formatList');
    var groups = {};
    var order = [];
    FORMAT_CATALOG.forEach(function (f) {
      if (!groups[f.group]) { groups[f.group] = []; order.push(f.group); }
      groups[f.group].push(f);
    });

    var html = '';
    order.forEach(function (groupName) {
      html += '<div class="fmtgroup" data-group="' + escapeHtml(groupName) + '"><h3>' + escapeHtml(groupName) + '</h3>';
      groups[groupName].forEach(function (f) {
        var supported = !!SUPPORTED_FORMATS[f.key];
        var active = supported && f.key === state.format;
        html += '<button type="button" class="fmt' + (active ? ' is-active' : '') + '"' +
                ' data-format="' + f.key + '" data-label="' + escapeHtml(f.label.toLowerCase()) + '"' +
                (supported ? '' : ' disabled aria-disabled="true"') + '>' +
                '<span class="fmt__thumb">' + thumbMarkup(f.thumb, f.seed) + '</span>' +
                '<span>' + escapeHtml(f.label) + '</span>' +
                '<span class="fmt__tag">' + (supported ? (active ? '使用中' : '可用') : '未啟用') + '</span>' +
                '</button>';
      });
      html += '</div>';
    });
    host.innerHTML = html;

    host.addEventListener('click', function (event) {
      var btn = event.target.closest('.fmt');
      if (!btn || btn.disabled) return;
      setFormat(btn.dataset.format);
    });

    $('#formatSearch').addEventListener('input', function (event) {
      var q = event.target.value.trim().toLowerCase();
      $$('.fmt', host).forEach(function (btn) {
        var hit = !q || btn.dataset.label.indexOf(q) !== -1;
        btn.style.display = hit ? '' : 'none';
      });
      $$('.fmtgroup', host).forEach(function (group) {
        var visible = $$('.fmt', group).some(function (b) { return b.style.display !== 'none'; });
        group.style.display = visible ? '' : 'none';
      });
    });
  }

  /**
   * 套用該格式種類的預設尺寸。
   *   一維 → 500 × 200（並解除長寬鎖定，因為一維本來就不是正方形）
   *   二維 → 300 × 300（並恢復鎖定，維持正方形以確保可掃描）
   * 只有在「種類改變」時才套用，這樣使用者在同一種類裡調整過的尺寸不會被蓋掉。
   */
  function applySizePreset(kind) {
    var preset = SIZE_PRESETS[kind] || SIZE_PRESETS['2d'];
    state.options.width = preset.width;
    state.options.height = preset.height;
    state.options.lockAspect = preset.lockAspect;

    if ($('#optWidth')) $('#optWidth').value = preset.width;
    if ($('#optHeight')) $('#optHeight').value = preset.height;
    if ($('#optLock')) {
      var lockBtn = $('#optLock');
      lockBtn.classList.toggle('is-on', preset.lockAspect);
      lockBtn.setAttribute('aria-pressed', String(preset.lockAspect));
      lockBtn.innerHTML = '<svg><use href="#i-' + (preset.lockAspect ? 'lock' : 'unlock') + '"/></svg>';
    }
    updateSummary();
  }

  /** 切換條碼格式：更新左欄標記、選項可用性，並重新編碼全部項目。 */
  function setFormat(format) {
    if (!SUPPORTED_FORMATS[format] || format === state.format) return;

    var previousKind = isMatrixFormat() ? '2d' : '1d';
    state.format = format;
    var nextKind = isMatrixFormat() ? '2d' : '1d';

    $$('.fmt', $('#formatList')).forEach(function (btn) {
      var supported = !!SUPPORTED_FORMATS[btn.dataset.format];
      var active = supported && btn.dataset.format === format;
      btn.classList.toggle('is-active', active);
      var tag = btn.querySelector('.fmt__tag');
      if (tag) tag.textContent = supported ? (active ? '使用中' : '可用') : '未啟用';
    });

    // 一維 ↔ 二維 互換時回到該種類的預設尺寸
    if (previousKind !== nextKind) applySizePreset(nextKind);

    syncFormatFields();
    updateSaveTarget();
    persist();
    rebuild();
    toast('已切換為 ' + formatLabel(format) + '。', 'ok');
  }

  /* ------------------------------------------------------------
     輸入解析
     ------------------------------------------------------------ */
  function makeItem(parsed, index) {
    return {
      index: index,
      value: parsed.value,
      caption: parsed.caption,
      displayText: parsed.caption || parsed.value,
      qr: null,
      symbol: null,            // 一維條碼的編碼結果
      moduleCount: 0,
      version: 0,
      error: null
    };
  }

  /**
   * 取得某個二維格式的編碼模組。
   * QR 有自己的物件模型（item.qr），Data Matrix 與 PDF417 則和其它格式一樣
   * 把結果放在 item.symbol，並提供同一組 drawToCanvas / renderCanvas / buildSvg。
   */
  function moduleFor(format) {
    if (format === 'datamatrix') return (typeof DataMatrix !== 'undefined') ? DataMatrix : null;
    if (format === 'pdf417') return (typeof PDF417 !== 'undefined') ? PDF417 : null;
    return QRKit;
  }

  /**
   * 編碼單筆資料。依目前選擇的格式分派：
   *   QR Code          → QRKit（結果放 item.qr）
   *   一維條碼          → Barcode1D
   *   Data Matrix / PDF417 → 各自的模組（結果放 item.symbol）
   */
  function encodeItem(item) {
    var format = state.format;
    var info = SUPPORTED_FORMATS[format];
    try {
      if (format === 'qrcode' || !info) {
        var built = QRKit.build(item.value, state.options.ec);
        item.qr = built.qr;
        item.symbol = null;
        item.moduleCount = built.moduleCount;
        item.version = built.version;
      } else if (info.kind === '1d') {
        var symbol = Barcode1D.encode(format, item.value);
        item.symbol = symbol;
        item.qr = null;
        item.moduleCount = symbol.modules;
        item.version = 0;
        // 一維條碼的顯示文字預設要是「實際編碼的內容」。
        // 例如 EAN-13 輸入 12 位時會自動補上檢查碼，標籤上必須顯示 13 位，
        // 否則印出來的號碼與條碼內容不一致。
        if (!item.caption) item.displayText = symbol.text;
      } else {
        var mod = moduleFor(format);
        if (!mod) throw new Error(formatLabel(format) + ' 的編碼模組未載入');
        var sym = mod.build(item.value);
        item.symbol = sym;
        item.qr = null;
        // 「模組數」在中繼資訊列代表符號的寬度（模組為單位）。
        // Data Matrix 用 cols（正方形，cols === rows）；
        // PDF417 的 cols 是「資料欄數」不是模組數，要用 moduleCols。
        item.moduleCount = sym.moduleCols || sym.cols || 0;
        item.version = 0;
        if (!item.caption && sym.text) item.displayText = sym.text;
      }
      item.error = null;
    } catch (err) {
      var message = (typeof err === 'string') ? err : (err && err.message) || '編碼失敗';
      if (format === 'qrcode' && /overflow|length|too long/i.test(message)) {
        message = '資料過長，超出 QR Code 可容納的容量';
      }
      item.qr = null;
      item.symbol = null;
      item.error = message;
    }
    return item;
  }

  /* ------------------------------------------------------------
     輸出格線
     ------------------------------------------------------------ */
  function cardMarkup(item, total) {
    var width = String(total).length;
    var index = pad(item.index + 1, Math.max(1, width));

    if (item.error) {
      return '<div class="card card--error" data-index="' + item.index + '">' +
             '<span class="card__index">' + escapeHtml(index) + '</span>' +
             '<div class="card__error">' + escapeHtml(item.error) + '</div>' +
             '<div class="card__value">' + escapeHtml(item.value) + '</div>' +
             '</div>';
    }

    var caption = state.options.showText
      ? '<div class="card__caption">' + escapeHtml(item.displayText) + '</div>'
      : '';
    var valueLine = (item.caption && item.caption !== item.value)
      ? '<div class="card__value">' + escapeHtml(item.value) + '</div>'
      : '';

    return '<div class="card" data-index="' + item.index + '">' +
           '<span class="card__index">' + escapeHtml(index) + '</span>' +
           '<button type="button" class="card__dl" data-download="' + item.index + '" title="下載這張條碼" aria-label="下載這張條碼"><svg><use href="#i-download"/></svg></button>' +
           '<canvas width="10" height="10"></canvas>' +
           caption + valueLine +
           '</div>';
  }

  function renderGrid() {
    var total = state.items.length;
    emptyEl.hidden = total > 0;

    if (!total) {
      gridEl.innerHTML = '';
      updateBadges();
      return;
    }

    var chunks = [];
    for (var i = 0; i < total; i++) {
      chunks.push(cardMarkup(state.items[i], total));
    }
    gridEl.innerHTML = chunks.join('');
    updateBadges();
  }

  function updateBadges() {
    var total = state.items.length;
    countBadge.textContent = String(total);

    var encoded = state.items.filter(hasSymbol);
    if (!encoded.length) {
      metaBadge.textContent = total ? '無法編碼' : '';
      return;
    }

    var modulesList = encoded.map(function (i) { return i.moduleCount; });
    var mMin = Math.min.apply(null, modulesList);
    var mMax = Math.max.apply(null, modulesList);
    var text;

    if (state.format === 'qrcode') {
      // QR：顯示版本與模組數
      var versions = encoded.map(function (i) { return i.version; });
      var vMin = Math.min.apply(null, versions);
      var vMax = Math.max.apply(null, versions);
      text = (vMin === vMax ? '版本 ' + vMin : '版本 ' + vMin + '–' + vMax) + ' · ' +
             (mMin === mMax ? mMin + ' 模組' : mMin + '–' + mMax + ' 模組');
    } else if (isMatrixFormat()) {
      // Data Matrix / PDF417：模組數（寬度）＋ 第一筆的符號尺寸說明
      var first = encoded[0].symbol;
      text = formatLabel(state.format) + ' · ' +
             (mMin === mMax ? mMin + ' 模組' : mMin + '–' + mMax + ' 模組');
      if (first && first.sizeText) text += ' · ' + first.sizeText;
    } else {
      // 一維：版本不適用，只顯示模組數
      text = formatLabel(state.format) + ' · ' +
             (mMin === mMax ? mMin + ' 模組' : mMin + '–' + mMax + ' 模組');
    }

    if (encoded.length < total) text += ' · ' + (total - encoded.length) + ' 筆失敗';
    metaBadge.textContent = text;
  }

  /* ------------------------------------------------------------
     繪製佇列
     ------------------------------------------------------------
     可見度判斷刻意不使用 IntersectionObserver：它與 rAF 一樣依賴瀏覽器
     產生畫面框架，在背景分頁或無頭環境可能完全得不到回呼，屆時 QR 圖
     永遠不會被畫出來。這裡改用 getBoundingClientRect 直接判斷，
     搭配捲動事件分批繪製，行為完全可預期。
     ------------------------------------------------------------ */

  var VIEWPORT_MARGIN = 320;   // 畫面外多遠的卡片就先畫好

  /** 將目前（或即將）進入可視範圍的卡片排入繪製佇列。 */
  function enqueueVisibleCards() {
    var cards = $$('.card', gridEl);
    if (!cards.length) return;

    var gridRect = gridEl.getBoundingClientRect();
    var top = gridRect.top - VIEWPORT_MARGIN;
    var bottom = gridRect.bottom + VIEWPORT_MARGIN;

    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      if (card.__drawn) continue;
      var rect = card.getBoundingClientRect();
      if (rect.bottom >= top && rect.top <= bottom) enqueueCard(card);
    }
  }

  function enqueueCard(card) {
    if (!card || card.__drawn) return;
    var item = state.items[Number(card.dataset.index)];
    if (!item || !hasSymbol(item)) return;
    if (drawQueue.indexOf(card) === -1) drawQueue.push(card);
    scheduleDraw();
  }

  /* ------------------------------------------------------------
     算繪分派：QR 走 QRKit，一維走 Barcode1D，Data Matrix / PDF417 走各自模組
     ------------------------------------------------------------ */

  /** 該項目是否已成功編碼（兩種格式各有自己的欄位）。 */
  function hasSymbol(item) {
    return !!(item && (item.qr || item.symbol));
  }

  /** 這個項目要用哪個算繪模組。 */
  function renderModule(item) {
    if (item.symbol) {
      var f = item.symbol.format;
      if (f === 'datamatrix' || f === 'pdf417') return moduleFor(f) || Barcode1D;
      return Barcode1D;
    }
    return QRKit;
  }

  /** 要傳給算繪模組的資料本體（QR 傳 qr 物件，其餘傳 symbol）。 */
  function renderPayload(item) {
    return item.symbol || item.qr;
  }

  /** 每個模組至少需要多少像素才不會失真（預覽時用來避免條碼被壓爛）。 */
  function minViableSize(item) {
    if (item.symbol) {
      var mod = renderModule(item);
      if (mod === Barcode1D) return Barcode1D.minViableWidth(item.symbol);
      if (typeof mod.minViableSize === 'function') return mod.minViableSize(item.symbol);
    }
    return QRKit.minViableSize(item.moduleCount);
  }

  function drawSymbolToCanvas(canvas, item, opts, scale) {
    return renderModule(item).drawToCanvas(canvas, renderPayload(item), opts, scale);
  }

  function renderSymbolCanvas(item, opts) {
    return renderModule(item).renderCanvas(renderPayload(item), opts);
  }

  function buildSymbolSvg(item, opts) {
    return renderModule(item).buildSvg(renderPayload(item), opts);
  }

  function scheduleDraw() {
    if (drawing) return;
    drawing = true;
    later(runDrawBatch);
  }

  function runDrawBatch() {
    if (!drawing) return;          // 已經有另一個排程處理掉了
    drawing = false;

    var deadline = performance.now() + 12;
    while (drawQueue.length && performance.now() < deadline) {
      drawCard(drawQueue.shift());
    }
    if (drawQueue.length) scheduleDraw();
  }

  /**
   * 算繪選項的唯一來源，預覽與下載共用。
   * 這兩條路徑以前各有一份欄位清單，新增選項時很容易只改到其中一邊，
   * 造成「預覽對、下載錯」。集中一處即可避免。
   *
   * @param {object|null} item          要算繪的項目（預覽時不需要）
   * @param {boolean} includeCaption    true = 下載（文字繪入圖中）；false = 預覽
   */
  function renderOptions(item, includeCaption) {
    var o = state.options;
    var withCaption = !!(includeCaption && item);

    return {
      width: o.width,
      height: o.height,
      marginMode: o.marginMode,
      marginPx: o.marginPx,
      marginModules: o.marginModules,
      // 預覽的說明文字以 HTML 呈現，確保清晰可讀，所以不繪入 canvas
      showText: withCaption && o.showText,
      caption: withCaption ? item.displayText : '',
      fg: o.fg,
      bg: o.bg
    };
  }

  function previewOptions() {
    return renderOptions(null, false);
  }

  function drawCard(card) {
    if (!card || card.__drawn || !card.isConnected) return;
    var item = state.items[Number(card.dataset.index)];
    var canvas = card.querySelector('canvas');
    if (!item || !hasSymbol(item) || !canvas) return;

    var o = state.options;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);

    // 一維條碼模組數多（EAN-13 就有 113 個），用 QR 的預覽寬度會擠成一團。
    // PDF417 也很寬。這裡只調高這兩類的預覽目標，方形二維的行為完全不變。
    var previewFloor = 0;
    if (!isMatrixFormat()) previewFloor = 260;
    else if (state.format === 'pdf417') previewFloor = 320;
    var targetCss = Math.max(Math.min(o.maxDisplayWidth, o.width), previewFloor);
    targetCss = Math.min(targetCss, o.width);
    // 每個模組至少要有 1 個實體像素，否則條碼會毀損
    targetCss = Math.max(targetCss, minViableSize(item));

    var scale = (targetCss * dpr) / o.width;
    var layout = drawSymbolToCanvas(canvas, item, previewOptions(), scale);

    canvas.style.width = Math.round(layout.W / dpr) + 'px';
    canvas.style.height = 'auto';
    card.__drawn = true;
  }

  /** 尺寸／邊距／顏色改變時重新繪製（不需重新編碼）。 */
  function invalidatePreviews() {
    drawQueue.length = 0;
    $$('.card', gridEl).forEach(function (card) { card.__drawn = false; });
    enqueueVisibleCards();
  }

  /** 同步繪製所有卡片（列印前使用）。 */
  function drawAllCards() {
    drawQueue.length = 0;
    $$('.card', gridEl).forEach(function (card) { drawCard(card); });
  }

  /* ------------------------------------------------------------
     重建流程
     ------------------------------------------------------------ */
  function rebuild() {
    var token = ++buildToken;

    // 多解析一筆來判斷「是否真的被截斷」。
    // 舊寫法用 parsed.length >= MAX_ITEMS，剛好 3000 筆時會誤報已截斷。
    var parsed = parseInput(state.input, MAX_ITEMS + 1);
    var truncated = parsed.length > MAX_ITEMS;
    if (truncated) parsed = parsed.slice(0, MAX_ITEMS);

    drawQueue.length = 0;

    if (truncated) {
      toast('一次最多處理 ' + MAX_ITEMS + ' 筆，已截斷後續內容。', 'err');
    }

    state.items = parsed.map(makeItem);
    renderGrid();

    if (!state.items.length) {
      hideProgress();
      return;
    }

    var large = state.items.length > 120;

    if (large) showProgress('正在編碼…', 0, state.items.length);
    else hideProgress();

    var index = 0;
    function step() {
      if (token !== buildToken) return;   // 已被較新的輸入取代
      var deadline = performance.now() + 10;
      while (index < state.items.length && performance.now() < deadline) {
        encodeItem(state.items[index]);
        index++;
      }
      if (large) setProgress(index, state.items.length);

      if (index < state.items.length) {
        later(step);
        return;
      }

      // 編碼完成：更新中繼資訊與失敗卡片，並重畫可見項目
      hideProgress();
      updateBadges();
      fixFailedCards();
      invalidatePreviews();
    }
    step();
  }

  /**
   * 編碼完成後校正卡片內容。
   *
   * 兩件事：
   *  1. 編碼失敗的卡片換成錯誤樣式（反之亦然）。
   *  2. 更新成功卡片的顯示文字。
   *
   * 第 2 點是必要的：卡片是在「編碼之前」就建立好的，而顯示文字可能
   * 要等編碼後才確定 —— 例如 EAN-13 輸入 12 位時會自動補上檢查碼，
   * 標籤上必須顯示 13 位，不能停留在使用者輸入的 12 位。
   */
  function fixFailedCards() {
    $$('.card', gridEl).forEach(function (card) {
      var item = state.items[Number(card.dataset.index)];
      if (!item) return;

      var isErrorCard = card.classList.contains('card--error');
      if (!!item.error !== isErrorCard) {
        card.outerHTML = cardMarkup(item, state.items.length);
        return;
      }

      if (!item.error && state.options.showText) {
        var caption = card.querySelector('.card__caption');
        if (caption && caption.textContent !== item.displayText) {
          caption.textContent = item.displayText;
        }
      }
    });
  }

  /* ------------------------------------------------------------
     進度顯示
     ------------------------------------------------------------ */
  function showProgress(label, done, total) {
    progressEl.hidden = false;
    progressText.textContent = label + ' ' + done + ' / ' + total;
    progressFill.style.width = (total ? (done / total) * 100 : 0) + '%';
  }
  function setProgress(done, total) {
    progressText.textContent = '正在編碼… ' + done + ' / ' + total;
    progressFill.style.width = (total ? (done / total) * 100 : 0) + '%';
  }
  function hideProgress() {
    progressEl.hidden = true;
    progressFill.style.width = '0%';
  }

  /* ------------------------------------------------------------
     下載
     ------------------------------------------------------------ */
  function downloadOptions(item) {
    return renderOptions(item, true);
  }

  /**
   * 下載格式的單一來源。
   * 以前 MIME、副檔名、是否為向量格式分散在三處各自判斷，
   * 新增格式時只要漏改一處，就會出現「單筆下載對、批次下載錯」。
   * 新增格式（例如 webp）只需要在這裡加一列。
   */
  var DOWNLOAD_FORMATS = {
    png: { ext: 'png', mime: 'image/png', label: 'PNG' },
    jpg: { ext: 'jpg', mime: 'image/jpeg', quality: 0.94, label: 'JPG' },
    webp: { ext: 'webp', mime: 'image/webp', quality: 0.95, label: 'WEBP' },
    svg: { ext: 'svg', mime: 'image/svg+xml;charset=utf-8', vector: true, label: 'SVG' }
  };

  function formatInfo(format) {
    return DOWNLOAD_FORMATS[format] || DOWNLOAD_FORMATS.png;
  }

  function extOf(format) {
    return formatInfo(format).ext;
  }

  function fileNameFor(item, format, index, total) {
    var width = String(total || state.items.length).length;
    return pad(index + 1, Math.max(1, width)) + '-' + sanitizeFileName(item.displayText) + '.' + extOf(format);
  }

  /* ------------------------------------------------------------
     存檔：本機伺服器直接寫入，否則交給瀏覽器下載
     ------------------------------------------------------------
     網頁基於安全限制無法指定下載路徑。若本工具是經由 tools/serve.cjs
     啟動的（http://127.0.0.1:…），頁面會偵測到並改走 /__save 端點，
     把檔案直接寫進 <專案資料夾>/Downloads/，完全不跳「另存新檔」視窗。
     若是以 file:// 直接開啟，則維持原本的瀏覽器下載行為。
     ------------------------------------------------------------ */

  /** 偵測是否有本機伺服器可以提供直接存檔。 */
  function detectLocalSave() {
    return new Promise(function (resolve) {
      // file:// 之下 fetch 會失敗，會直接落到 catch
      fetch('/__status', { cache: 'no-store' })
        .then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return res.json();
        })
        .then(function (info) {
          if (!info || !info.canSave || !info.downloadDir) throw new Error('不支援直接存檔');
          resolve({ downloadDir: info.downloadDir, app: info.app });
        })
        .catch(function () { resolve(null); });
    });
  }

  /**
   * 儲存檔案。優先順序：
   *   1. 使用者自己指定過的資料夾（「變更…」）→ 直接寫入，不跳視窗
   *   2. 本機伺服器（啟動.bat）→ POST /__save，直接寫進 Downloads
   *   3. 都沒有 → 交給瀏覽器下載
   *
   * 第 1 項排在伺服器之前是刻意的：使用者按了「變更…」就是明確要換位置，
   * 那個選擇必須蓋過伺服器的預設 Downloads。要退回預設則按
   * 「回復預設存檔位置」（會清掉 state.dirHandle）。
   * @returns {Promise<{name: string, path: string}|null>}
   */
  function persistFile(blob, fileName) {
    if (state.dirHandle) return saveViaDirectory(state.dirHandle, blob, fileName);
    if (state.localSave) return saveViaServer(blob, fileName);
    saveBlob(blob, fileName);
    state.lastSaved = { name: fileName, path: null, size: blob.size };
    return Promise.resolve(null);
  }

  /** 途徑 1：本機伺服器直接寫檔。 */
  function saveViaServer(blob, fileName) {
    return fetch('/__save?name=' + encodeURIComponent(fileName), {
      method: 'POST',
      headers: { 'X-QR-Save': '1', 'Content-Type': 'application/octet-stream' },
      body: blob
    }).then(function (res) {
      return res.json().then(function (info) {
        if (!res.ok || !info.ok) throw new Error(info && info.error ? info.error : ('HTTP ' + res.status));
        return info;
      });
    }).then(function (info) {
      // 記錄最後一次存檔結果：讓自動化測試能驗證「按下下載鈕之後真的產出了檔案」
      state.lastSaved = { name: info.name, path: info.path, size: info.size };
      toast('已存到 ' + info.path, 'ok', 6000);
      return info;
    }).catch(function (err) {
      // 直接存檔失敗時退回瀏覽器下載，至少不會什麼都沒有
      saveBlob(blob, fileName);
      state.lastSaved = { name: fileName, path: null, size: blob.size, fallback: true };
      toast('直接存檔失敗（' + err.message + '），已改用瀏覽器下載。', 'err', 7000);
      return null;
    });
  }

  /** 途徑 2 的輔助：在同名檔案存在時找出 "name (1).ext"、"name (2).ext"… */
  function nextFreeName(dirHandle, name, n) {
    var candidate = name;
    if (n > 0) {
      var dot = name.lastIndexOf('.');
      var base = dot > 0 ? name.slice(0, dot) : name;
      var ext = dot > 0 ? name.slice(dot) : '';
      candidate = base + ' (' + n + ')' + ext;
    }
    return dirHandle.getFileHandle(candidate).then(
      function () { return nextFreeName(dirHandle, name, n + 1); },
      function (err) {
        if (err && err.name === 'NotFoundError') return candidate;
        throw err;
      }
    );
  }

  /** 途徑 2：寫入使用者選擇的資料夾（File System Access API）。 */
  function saveViaDirectory(dirHandle, blob, fileName) {
    var safeName = sanitizeFileName(fileName);
    return nextFreeName(dirHandle, safeName, 0).then(function (finalName) {
      return dirHandle.getFileHandle(finalName, { create: true }).then(function (fileHandle) {
        return fileHandle.createWritable().then(function (writable) {
          return writable.write(blob).then(function () {
            return writable.close();
          });
        }).then(function () {
          var shownPath = dirHandle.name + '\\' + finalName;
          state.lastSaved = { name: finalName, path: shownPath, size: blob.size };
          toast('已存到 ' + shownPath, 'ok', 6000);
          return { ok: true, name: finalName, path: shownPath, size: blob.size };
        });
      });
    }).catch(function (err) {
      // 權限可能在重新整理後失效，或使用者把資料夾移除了：清掉 handle，
      // 再退回「伺服器的 Downloads」（有的話），否則才交給瀏覽器下載。
      state.dirHandle = null;
      updateSaveTarget();
      var reason = (err && err.message ? err.message : err);
      if (state.localSave) {
        toast('寫入您指定的資料夾失敗（' + reason + '），已改存到 ' +
              state.localSave.downloadDir + '。', 'err', 8000);
        return saveViaServer(blob, fileName);
      }
      saveBlob(blob, fileName);
      state.lastSaved = { name: fileName, path: null, size: blob.size, fallback: true };
      toast('寫入資料夾失敗（' + reason +
            '），已改用瀏覽器下載。請重新選擇存檔資料夾。', 'err', 8000);
      return null;
    });
  }

  /** 這個瀏覽器是否支援「選擇資料夾」。 */
  function canPickFolder() {
    return typeof window.showDirectoryPicker === 'function';
  }

  /**
   * 讓使用者指定存檔資料夾。
   * 這是「變更…」按鈕的動作，無論是用 啟動.bat 開啟（預設存到 Downloads）
   * 或是用 file:// 直接開啟，都可以用；指定之後的優先權高於伺服器的預設路徑。
   */
  function chooseSaveFolder() {
    if (!canPickFolder()) {
      toast('此瀏覽器不支援選擇資料夾，請改用專案內的 啟動.bat 開啟本工具。', 'err', 8000);
      return Promise.resolve(null);
    }
    return window.showDirectoryPicker({ id: 'wms-barcode-save', mode: 'readwrite' })
      .then(function (handle) {
        state.dirHandle = handle;
        updateSaveTarget();
        toast('已設定存檔資料夾：' + handle.name + '。之後的下載會直接存進去。', 'ok', 7000);
        return handle;
      })
      .catch(function (err) {
        if (err && err.name === 'AbortError') return null;   // 使用者取消，不需提示
        toast('無法設定存檔資料夾：' + (err && err.message ? err.message : err), 'err', 7000);
        return null;
      });
  }

  /** 「回復預設存檔位置」：清掉使用者選的資料夾，退回伺服器的 Downloads。 */
  function resetSaveFolder() {
    if (!state.dirHandle) return;
    state.dirHandle = null;
    updateSaveTarget();
    toast(state.localSave
      ? '已回復預設存檔位置：' + state.localSave.downloadDir
      : '已清除指定的存檔資料夾，之後的檔案會由瀏覽器下載。', 'ok', 7000);
  }

  /** 把 buildEntry 的結果轉成 Blob（SVG 是字串，其餘是 Uint8Array）。 */
  function entryToBlob(entry, mime) {
    if (typeof entry.data === 'string') {
      return new Blob([entry.data], { type: 'image/svg+xml;charset=utf-8' });
    }
    return new Blob([entry.data], { type: mime || 'application/octet-stream' });
  }

  function downloadSingle(item, index) {
    var format = state.options.downloadFormat;
    var info = formatInfo(format);
    var name = fileNameFor(item, format, index, state.items.length);

    try {
      if (info.vector) {
        var svg = buildSymbolSvg(item, downloadOptions(item));
        persistFile(new Blob([svg], { type: info.mime }), name);
        return;
      }
      var canvas = renderSymbolCanvas(item, downloadOptions(item));
      canvasToBlob(canvas, info.mime, info.quality).then(function (blob) {
        return persistFile(blob, name);
      }).catch(function (err) {
        toast('產生圖片失敗：' + err.message, 'err');
      });
    } catch (err) {
      toast('產生檔案失敗：' + err.message, 'err');
    }
  }

  function startJob(total, label) {
    var job = { total: total, done: 0, cancelled: false, label: label };
    activeJob = job;
    showProgress(label, 0, total);
    return job;
  }

  function endJob(job) {
    if (activeJob === job) activeJob = null;
    hideProgress();
  }

  function updateJob(job) {
    progressText.textContent = job.label + ' ' + job.done + ' / ' + job.total;
    progressFill.style.width = (job.total ? (job.done / job.total) * 100 : 0) + '%';
  }

  /**
   * 偵測瀏覽器是否真的能輸出 WebP。
   *
   * 為什麼需要：`canvas.toBlob` 存在並不代表支援 WebP —— 不支援時它會回
   * `null` 而不是丟錯。若不做偵測，單筆下載只會壞一筆，但**批次下載會整批
   * 失敗**，使用者只會看到一個沒有說明原因的錯誤。
   */
  function detectWebpSupport() {
    return new Promise(function (resolve) {
      try {
        var canvas = document.createElement('canvas');
        canvas.width = 1;
        canvas.height = 1;
        if (!canvas.toBlob) { resolve(false); return; }
        canvas.toBlob(function (blob) {
          resolve(!!blob && blob.type === 'image/webp');
        }, 'image/webp', 0.9);
      } catch (err) {
        resolve(false);
      }
    });
  }

  /** 產生單筆的檔案資料（SVG 為字串，PNG/JPG/WEBP 為 Uint8Array）。 */
  function buildEntry(item, format, total) {
    var info = formatInfo(format);
    var name = fileNameFor(item, format, item.index, total);

    if (info.vector) {
      return Promise.resolve({ name: name, data: buildSymbolSvg(item, downloadOptions(item)) });
    }

    var canvas = renderSymbolCanvas(item, downloadOptions(item));
    return canvasToBlob(canvas, info.mime, info.quality).then(function (blob) {
      return blob.arrayBuffer();
    }).then(function (buffer) {
      return { name: name, data: new Uint8Array(buffer) };
    });
  }

  function downloadAll() {
    // 用 hasSymbol 而不是 item.qr：一維條碼的編碼結果放在 item.symbol，
    // 若只判斷 item.qr，EAN-13 / Code 128 會被當成「沒有可下載的項目」。
    var encoded = state.items.filter(hasSymbol);
    if (!encoded.length) {
      toast('目前沒有可下載的條碼。', 'err');
      return;
    }

    var format = state.options.downloadFormat;
    var total = state.items.length;

    if (encoded.length === 1) {
      downloadSingle(encoded[0], encoded[0].index);
      return;
    }

    if (state.options.width * state.options.height > 4000000 && encoded.length > 60) {
      toast('輸出尺寸較大且數量較多，產生時間可能較長。');
    }

    // 沒有 ZIP 能力時，退回到逐檔下載
    if (typeof ZipWriter === 'undefined') {
      encoded.forEach(function (item, i) {
        setTimeout(function () { downloadSingle(item, item.index); }, i * 220);
      });
      toast('瀏覽器不支援打包，將逐一下載 ' + encoded.length + ' 個檔案。');
      return;
    }

    var job = startJob(encoded.length, '產生檔案…');
    var results = [];
    var cursor = 0;

    function step() {
      if (job.cancelled) {
        endJob(job);
        toast('已取消下載。');
        return;
      }

      // 每一批處理到超過 40ms 為止，剩下的交給下一個影格，維持介面順暢
      var deadline = performance.now() + 40;
      var batch = [];
      while (cursor < encoded.length && performance.now() < deadline) {
        batch.push(encoded[cursor]);
        cursor++;
      }

      Promise.all(batch.map(function (item) { return buildEntry(item, format, total); }))
        .then(function (list) {
          results = results.concat(list);
          job.done = cursor;
          updateJob(job);

          if (cursor < encoded.length) {
            later(step);
            return;
          }

          endJob(job);
          var zipName = 'qrcodes-' + timestamp() + '.zip';
          var zipBlob = ZipWriter.createZip(results);
          // 一律走 persistFile：有本機伺服器就直接寫檔，否則退回瀏覽器下載
          persistFile(zipBlob, zipName).then(function (info) {
            if (!info) toast('已下載 ' + results.length + ' 個檔案（' + zipName + '）。', 'ok');
          });
        })
        .catch(function (err) {
          endJob(job);
          toast('產生檔案失敗：' + err.message, 'err');
        });
    }

    step();
  }

  /* ------------------------------------------------------------
     CSV 匯入
     ------------------------------------------------------------ */
  var csvState = { rows: [], fileName: '', text: '', delimiter: ',' };

  function openCsvDialog(fileName, text) {
    csvState.fileName = fileName;
    csvState.text = text;
    csvState.delimiter = detectDelimiter(text);
    delete $('#csvHeader').dataset.touched;
    $('#csvDelim').value = 'auto';
    $('#csvFileName').textContent = fileName;
    refreshCsvPreview();
    $('#dlgCsv').showModal();
  }

  function currentCsvRows() {
    var choice = $('#csvDelim').value;
    var delimiter;
    if (choice === 'auto') delimiter = csvState.delimiter || ',';
    else if (choice === '\\t') delimiter = '\t';
    else delimiter = choice;
    return parseDelimited(csvState.text || '', delimiter);
  }

  function refreshCsvPreview() {
    var rows = currentCsvRows();
    csvState.rows = rows;

    var maxCols = rows.reduce(function (max, r) { return Math.max(max, r.length); }, 0);
    maxCols = Math.max(maxCols, 1);

    var headerGuessed = guessHeader(rows);
    if (!$('#csvHeader').dataset.touched) {
      $('#csvHeader').checked = headerGuessed;
    }

    // 欄位下拉選單
    ['#csvValueCol', '#csvCaptionCol'].forEach(function (sel, idx) {
      var select = $(sel);
      var previous = select.value;
      var options = '';
      if (idx === 1) options += '<option value="-1">（不使用）</option>';
      for (var c = 0; c < maxCols; c++) {
        options += '<option value="' + c + '">第 ' + (c + 1) + ' 欄</option>';
      }
      select.innerHTML = options;
      if (previous && Number(previous) < maxCols) select.value = previous;
      else select.value = String(idx === 0 ? 0 : (maxCols > 1 ? 1 : -1));
    });

    renderCsvTable(rows.slice(0, 6), maxCols);
    updateCsvStats(rows);
  }

  function renderCsvTable(rows, maxCols) {
    var html = '<thead><tr>';
    for (var c = 0; c < maxCols; c++) html += '<th>第 ' + (c + 1) + ' 欄</th>';
    html += '</tr></thead><tbody>';
    rows.forEach(function (row) {
      html += '<tr>';
      for (var c = 0; c < maxCols; c++) {
        var cell = row[c] == null ? '' : String(row[c]);
        html += '<td' + (cell === '' ? ' class="is-empty"' : '') + '>' + escapeHtml(cell) + '</td>';
      }
      html += '</tr>';
    });
    html += '</tbody>';
    $('#csvPreview').innerHTML = html;
  }

  function updateCsvStats(rows) {
    var skipHeader = $('#csvHeader').checked;
    var count = rows.length - (skipHeader ? 1 : 0);
    count = Math.max(0, count);
    $('#csvStats').textContent = '共 ' + rows.length + ' 列，將匯入 ' + count + ' 筆條碼。';
  }

  function applyCsv(mode) {
    var rows = csvState.rows.slice();
    if ($('#csvHeader').checked) rows.shift();

    var valueCol = Number($('#csvValueCol').value);
    var captionCol = Number($('#csvCaptionCol').value);

    var lines = [];
    rows.forEach(function (row) {
      var value = String(row[valueCol] == null ? '' : row[valueCol]).trim();
      if (!value) return;
      var caption = captionCol >= 0 ? String(row[captionCol] == null ? '' : row[captionCol]).trim() : '';
      var line = value;
      if (caption) line += '\t' + caption;
      lines.push(line);
    });

    if (!lines.length) {
      toast('沒有讀到可用的資料，請確認欄位對應。', 'err');
      return;
    }

    var existing = state.input.replace(/\s+$/, '');
    inputEl.value = (mode === 'append' && existing) ? (existing + '\n' + lines.join('\n')) : lines.join('\n');
    state.input = inputEl.value;
    persist();
    rebuild();
    $('#dlgCsv').close();
    toast('已匯入 ' + lines.length + ' 筆資料。', 'ok');
  }

  function handleFile(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var text = decodeBuffer(reader.result);
        openCsvDialog(file.name, text);
      } catch (err) {
        toast('讀取檔案失敗：' + err.message, 'err');
      }
    };
    reader.onerror = function () { toast('讀取檔案失敗。', 'err'); };
    reader.readAsArrayBuffer(file);
  }

  /* ------------------------------------------------------------
     序號產生器
     ------------------------------------------------------------ */
  function sequenceLines() {
    return QRTools.buildSequence({
      prefix: $('#seqPrefix').value,
      suffix: $('#seqSuffix').value,
      start: Number($('#seqStart').value) || 0,
      count: $('#seqCount').value,
      step: Number($('#seqStep').value) || 1,
      pad: $('#seqPad').value
    });
  }

  function updateSeqPreview() {
    var lines = sequenceLines();
    var preview = lines.slice(0, 3).join('　');
    if (lines.length > 3) preview += ' … ' + lines[lines.length - 1];
    $('#seqPreview').textContent = preview || '—';
  }

  function applySequence() {
    var lines = sequenceLines();
    if (!lines.length) return;
    var replace = $('#seqReplace').checked;
    var existing = state.input.replace(/\s+$/, '');
    inputEl.value = (replace || !existing) ? lines.join('\n') : (existing + '\n' + lines.join('\n'));
    state.input = inputEl.value;
    persist();
    rebuild();
    $('#dlgSeq').close();
    toast('已產生 ' + lines.length + ' 筆序號。', 'ok');
  }

  /* ------------------------------------------------------------
     選項綁定
     ------------------------------------------------------------ */
  function syncOptionsToUi() {
    var o = state.options;
    $('#optShowText').checked = o.showText;
    $('#optMaxDisplay').value = o.maxDisplayWidth;
    $('#optWidth').value = o.width;
    $('#optHeight').value = o.height;
    $('#optMarginMode').value = o.marginMode;
    $('#optMarginPx').value = o.marginPx;
    $('#optMarginPx').disabled = o.marginMode !== 'px';
    $('#optEc').value = o.ec;
    $('#optFg').value = o.fg;
    $('#optBg').value = o.bg;
    $('#optFormat').value = o.downloadFormat;

    var lockBtn = $('#optLock');
    lockBtn.classList.toggle('is-on', o.lockAspect);
    lockBtn.setAttribute('aria-pressed', String(o.lockAspect));
    lockBtn.innerHTML = '<svg><use href="#i-' + (o.lockAspect ? 'lock' : 'unlock') + '"/></svg>';

    updateSummary();
  }

  function updateSummary() {
    var o = state.options;
    var marginText = o.marginMode === 'modules' ? ('靜區 ' + o.marginModules + ' 模組') : ('邊距 ' + o.marginPx + ' px');
    var parts = [formatLabel(state.format), o.width + ' × ' + o.height + ' px'];
    if (hasEcOption()) parts.push('容錯 ' + o.ec);
    parts.push(marginText);
    // PDF417 會保持自己的長寬比，實際高度由寬度決定
    if (SUPPORTED_FORMATS[state.format] && SUPPORTED_FORMATS[state.format].keepAspect) {
      parts.push('自動保持比例');
    }
    $('#optSummary').textContent = parts.join(' · ');
  }

  /**
   * 依目前格式調整選項面板：
   *   容錯等級只有 QR 有意義（Data Matrix 與 PDF417 的容錯由符號本身決定），
   *   選其他格式時要停用並說明原因。
   *   靜區在一維條碼是「依規範的固定模組數」，標籤要跟著改。
   */
  function syncFormatFields() {
    var matrix = isMatrixFormat();
    var ec = hasEcOption();
    var isPdf = state.format === 'pdf417';

    // 一維條碼與 PDF417 需要更寬的卡片才看得清楚；方形二維維持原本的欄寬。
    if (gridEl) gridEl.style.setProperty('--card-min', matrix ? (isPdf ? '320px' : '132px') : '300px');

    var ecField = $('#fieldEc');
    var ecSelect = $('#optEc');
    var ecHint = $('#ecHint');
    if (ecField && ecSelect) {
      ecSelect.disabled = !ec;
      ecField.classList.toggle('field--disabled', !ec);
      if (ecHint) {
        ecHint.hidden = ec;
        var why;
        if (state.format === 'datamatrix') {
          why = 'Data Matrix（ECC200）的糾錯碼字由符號尺寸決定，沒有使用者可選的等級。';
        } else if (isPdf) {
          why = 'PDF417 的糾錯等級由符號的列數與欄數自動決定，沒有使用者可選的等級。';
        } else {
          why = '一維條碼沒有容錯等級。';
        }
        ecHint.textContent = why + '容錯等級選項只在 QR Code 生效。';
      }
    }

    var marginOption = $('#optMarginModules');
    var marginHint = $('#marginHint');
    if (marginOption) {
      marginOption.textContent = matrix ? '標準（依符碼規範）' : '標準（依條碼規範）';
    }
    if (marginHint) {
      if (state.format === 'datamatrix') {
        marginHint.textContent = 'Data Matrix 規範要求至少 1 模組靜區，PDF417 至少 2 模組；' +
                                 '本工具預設留得比規範更寬，改為自訂時數值為輸出像素。';
      } else if (isPdf) {
        marginHint.textContent = 'PDF417 規範要求左右至少 2 模組靜區；' +
                                 '改為自訂時數值為輸出像素。';
      } else if (matrix) {
        marginHint.textContent = '標準靜區可確保掃描穩定；改為自訂時數值為輸出像素。';
      } else {
        marginHint.textContent = 'EAN-13 左右靜區依規範為 11 / 7 模組、UPC-A 為 9 / 9、' +
                                 'UPC-E 為 9 / 7、Code 128 為 10 / 10；改為自訂時數值為輸出像素。';
      }
    }

    updateSummary();
  }

  /**
   * 在「下載」按鈕下方顯示檔案實際會存到哪裡。
   *
   * 「變更…」按鈕在**任何情況**下都會出現（只要瀏覽器支援選擇資料夾），
   * 包含已經用 啟動.bat 開啟、預設存到 Downloads 的時候 ——
   * 使用者隨時可以指定別的位置，指定之後那個選擇的優先權高於伺服器的預設路徑。
   * 選過之後會多一個「回復預設存檔位置」可以退回原本的 Downloads。
   */
  function updateSaveTarget() {
    var el = $('#saveTarget');
    if (!el) return;

    var btn = $('#btnChooseFolder');
    var resetBtn = $('#btnResetFolder');
    var btnLabel = '變更…';

    if (state.dirHandle) {
      // 使用者自己指定過資料夾：優先寫進那裡
      el.className = 'save-target save-target--ok';
      el.innerHTML = '檔案將直接存到您指定的資料夾：<code>' +
                     escapeHtml(state.dirHandle.name) + '</code>' +
                     '<br>（重新整理畫面後需要重新選擇一次）';
      btnLabel = '重新選擇…';
    } else if (state.localSave) {
      // 預設：本機伺服器（啟動.bat）直接寫進 Downloads
      el.className = 'save-target save-target--ok';
      el.innerHTML = '檔案將直接存到：<code>' +
                     escapeHtml(state.localSave.downloadDir) + '</code>';
    } else {
      // 既沒有伺服器、也沒有指定資料夾：只能交給瀏覽器下載
      el.className = 'save-target save-target--warn';
      el.innerHTML = '目前<b>不會</b>自動存到固定位置，檔案會由瀏覽器下載到它自己的位置。<br>' +
                     '要直接存進 <code>Downloads</code>，請<b>雙擊專案內的 <code>啟動.bat</code></b> 開啟本工具' +
                     (canPickFolder() ? '，或按右邊按鈕指定存檔資料夾。' : '。');
    }

    if (btn) {
      btn.hidden = !canPickFolder();
      btn.innerHTML = '<svg><use href="#i-folder"/></svg>' + btnLabel;
    }
    if (resetBtn) {
      // 只有在「使用者自己選過、而且預設路徑還存在」時才需要這個按鈕
      resetBtn.hidden = !(state.dirHandle && state.localSave);
    }
  }

  function bindOptions() {
    $('#optShowText').addEventListener('change', function (e) {
      state.options.showText = e.target.checked;
      // 只影響卡片上的文字與下載內容，不需要重新編碼
      $$('.card', gridEl).forEach(function (card) {
        var item = state.items[Number(card.dataset.index)];
        if (!item || item.error) return;
        var existing = card.querySelector('.card__caption');
        if (state.options.showText && !existing) {
          var div = document.createElement('div');
          div.className = 'card__caption';
          div.textContent = item.displayText;
          var canvas = card.querySelector('canvas');
          canvas.insertAdjacentElement('afterend', div);
        } else if (!state.options.showText && existing) {
          existing.remove();
        }
      });
      persist();
    });

    $('#optMaxDisplay').addEventListener('input', debounce(function (e) {
      state.options.maxDisplayWidth = clampNumber(e.target.value, 40, 800, 120);
      persist();
      invalidatePreviews();
    }, 200));

    $('#optWidth').addEventListener('input', debounce(function (e) {
      var value = clampNumber(e.target.value, 32, 4000, 300);
      state.options.width = value;
      if (state.options.lockAspect) {
        state.options.height = value;
        $('#optHeight').value = value;
      }
      persist();
      updateSummary();
      invalidatePreviews();
    }, 200));

    $('#optHeight').addEventListener('input', debounce(function (e) {
      var value = clampNumber(e.target.value, 32, 4000, 300);
      state.options.height = value;
      if (state.options.lockAspect) {
        state.options.width = value;
        $('#optWidth').value = value;
      }
      persist();
      updateSummary();
      invalidatePreviews();
    }, 200));

    $('#optLock').addEventListener('click', function () {
      state.options.lockAspect = !state.options.lockAspect;
      if (state.options.lockAspect) {
        state.options.height = state.options.width;
        $('#optHeight').value = state.options.height;
      }
      syncOptionsToUi();
      persist();
      invalidatePreviews();
    });

    $('#optMarginMode').addEventListener('change', function (e) {
      state.options.marginMode = e.target.value;
      $('#optMarginPx').disabled = state.options.marginMode !== 'px';
      persist();
      updateSummary();
      invalidatePreviews();
    });

    $('#optMarginPx').addEventListener('input', debounce(function (e) {
      state.options.marginPx = clampNumber(e.target.value, 0, 400, 10);
      persist();
      updateSummary();
      invalidatePreviews();
    }, 200));

    $('#optEc').addEventListener('change', function (e) {
      state.options.ec = e.target.value;
      persist();
      updateSummary();
      rebuild();          // 容錯等級改變必須重新編碼
    });

    $('#optFg').addEventListener('input', debounce(function (e) {
      state.options.fg = e.target.value;
      persist();
      invalidatePreviews();
    }, 150));

    $('#optBg').addEventListener('input', debounce(function (e) {
      state.options.bg = e.target.value;
      persist();
      invalidatePreviews();
    }, 150));

    $('#optFormat').addEventListener('change', function (e) {
      state.options.downloadFormat = e.target.value;
      persist();
    });

    $('#btnDownload').addEventListener('click', downloadAll);
    $('#btnDownloadAll').addEventListener('click', downloadAll);
    $('#btnChooseFolder').addEventListener('click', chooseSaveFolder);
    $('#btnResetFolder').addEventListener('click', resetSaveFolder);

    $('#btnReset').addEventListener('click', function () {
      state.options = Object.assign({}, DEFAULT_OPTIONS);
      // 回復預設時也要依目前格式種類套用對應的尺寸（一維 500×200／二維 300×300）
      applySizePreset(isMatrixFormat() ? '2d' : '1d');
      syncOptionsToUi();
      syncFormatFields();
      persist();
      rebuild();
      toast('已回復預設選項。', 'ok');
    });
  }

  /* ------------------------------------------------------------
     其他操作
     ------------------------------------------------------------ */
  function copyAll() {
    var text = state.input;
    if (!text.trim()) { toast('沒有可複製的內容。', 'err'); return; }

    function fallback() {
      var area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      try {
        document.execCommand('copy');
        toast('已複製 ' + state.items.length + ' 筆內容。', 'ok');
      } catch (err) {
        toast('複製失敗，請手動選取。', 'err');
      }
      area.remove();
    }

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        toast('已複製 ' + state.items.length + ' 筆內容。', 'ok');
      }).catch(fallback);
    } else {
      fallback();
    }
  }

  function printLabels() {
    if (!state.items.length) { toast('沒有可列印的內容。', 'err'); return; }
    if (state.items.length > 800) {
      toast('列印數量較多，可能需要一點時間。');
    }
    drawAllCards();
    setTimeout(function () { window.print(); }, 120);
  }

  function clearAll() {
    inputEl.value = '';
    state.input = '';
    persist();
    rebuild();
  }

  /* ------------------------------------------------------------
     初始化
     ------------------------------------------------------------ */
  function bindEvents() {
    inputEl.addEventListener('input', debounce(function () {
      state.input = inputEl.value;
      persist();
      rebuild();
    }, 260));

    $('#btnImport').addEventListener('click', function () { $('#fileInput').click(); });
    $('#fileInput').addEventListener('change', function (e) {
      var file = e.target.files && e.target.files[0];
      handleFile(file);
      e.target.value = '';
    });

    $('#btnSequence').addEventListener('click', function () {
      updateSeqPreview();
      $('#dlgSeq').showModal();
    });
    ['#seqPrefix', '#seqSuffix', '#seqStart', '#seqCount', '#seqStep', '#seqPad'].forEach(function (sel) {
      $(sel).addEventListener('input', updateSeqPreview);
    });
    $('#seqGenerate').addEventListener('click', applySequence);

    $('#csvDelim').addEventListener('change', refreshCsvPreview);
    $('#csvHeader').addEventListener('change', function () {
      $('#csvHeader').dataset.touched = '1';
      updateCsvStats(csvState.rows);
    });
    $('#csvReplace').addEventListener('click', function () { applyCsv('replace'); });
    $('#csvAppend').addEventListener('click', function () { applyCsv('append'); });

    $('#btnCopy').addEventListener('click', copyAll);
    $('#btnPrint').addEventListener('click', printLabels);
    $('#btnClear').addEventListener('click', clearAll);
    $('#btnHelp').addEventListener('click', function () { $('#dlgHelp').showModal(); });

    $('#btnTheme').addEventListener('click', function () {
      var next = state.theme === 'auto' ? 'light' : state.theme === 'light' ? 'dark' : 'auto';
      state.theme = next;
      applyTheme();
      persist();
      toast('主題：' + ({ auto: '跟隨系統', light: '淺色', dark: '深色' })[next]);
    });

    $('#btnCancelJob').addEventListener('click', function () {
      if (activeJob) activeJob.cancelled = true;
      buildToken++;            // 一併中止進行中的編碼
      hideProgress();
    });

    // 捲動時補畫進入可視範圍的卡片（節流，避免每次捲動都掃描全部）。
    // 用 capture 監聽整份文件：一般情況捲動發生在 .grid，但視窗高度不足時
    // CSS 會改成由 .panel--work 捲動，只綁 .grid 會漏掉後者而不補畫。
    var scrollPending = false;
    document.addEventListener('scroll', function () {
      if (scrollPending) return;
      scrollPending = true;
      later(function () {
        scrollPending = false;
        enqueueVisibleCards();
      });
    }, { passive: true, capture: true });

    window.addEventListener('resize', debounce(function () {
      enqueueVisibleCards();
    }, 200));

    // 卡片上的單筆下載
    gridEl.addEventListener('click', function (event) {
      var btn = event.target.closest('[data-download]');
      if (!btn) return;
      var item = state.items[Number(btn.dataset.download)];
      if (!item || !hasSymbol(item)) return;
      downloadSingle(item, item.index);
    });

    // 對話框關閉按鈕
    $$('[data-close]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var dlg = btn.closest('dialog');
        if (dlg) dlg.close();
      });
    });

    // 拖放匯入
    var editor = $('.work__editor');
    var dropzone = $('#dropzone');
    var dragDepth = 0;

    editor.addEventListener('dragenter', function (e) {
      e.preventDefault();
      dragDepth++;
      dropzone.hidden = false;
    });
    editor.addEventListener('dragover', function (e) { e.preventDefault(); });
    editor.addEventListener('dragleave', function () {
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) dropzone.hidden = true;
    });
    editor.addEventListener('drop', function (e) {
      e.preventDefault();
      dragDepth = 0;
      dropzone.hidden = true;
      var file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) handleFile(file);
    });

    // Ctrl/Cmd + S 觸發下載
    document.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        downloadAll();
      }
    });
  }

  function applyTheme() {
    document.documentElement.dataset.theme = state.theme;
  }

  function init() {
    gridEl = $('#outputGrid');
    emptyEl = $('#emptyState');
    countBadge = $('#countBadge');
    metaBadge = $('#metaBadge');
    progressEl = $('#progress');
    progressFill = $('#progressFill');
    progressText = $('#progressText');
    inputEl = $('#input');

    restore();
    applyTheme();

    // WebP 能力偵測（見 detectWebpSupport 的說明）。
    // 不支援時把選項移除，避免使用者選到一個註定整批失敗的格式。
    detectWebpSupport().then(function (supported) {
      state.webpSupported = supported;
      if (supported) return;

      var option = $('#optFormat option[value="webp"]');
      if (option) option.remove();
      if (state.options.downloadFormat === 'webp') {
        state.options.downloadFormat = 'png';
        $('#optFormat').value = 'png';
      }
    });

    // 偵測是否有本機伺服器（tools/serve.cjs）可以提供直接存檔。
    // 有的話，「下載」與「下載全部」都會直接寫入 <專案>/Downloads/，不跳視窗。
    detectLocalSave().then(function (local) {
      state.localSave = local;
      updateSaveTarget();
    });

    // index.html#demo：填入內建示範資料（不覆蓋使用者已存的內容）
    if (location.hash === '#demo' && !state.input) {
      state.input = DEMO_INPUT;
    }

    // 相容舊版儲存的選項
    if (state.options.marginModules == null) state.options.marginModules = 4;

    renderFormatList();
    syncOptionsToUi();
    syncFormatFields();
    bindOptions();
    bindEvents();

    inputEl.value = state.input || '';
    rebuild();
  }

  /* ------------------------------------------------------------
     除錯／自動化測試用的檢視介面（唯讀，不影響一般使用）
     tools/apptest.html 會透過這裡驅動並驗證真實的應用程式碼。
     ------------------------------------------------------------ */
  window.QRStudio = {
    state: state,
    // 流程控制
    rebuild: rebuild,
    drawAllCards: drawAllCards,
    enqueueVisibleCards: enqueueVisibleCards,
    downloadAll: downloadAll,
    downloadSingle: downloadSingle,
    // 下載管線（供測試在不觸發瀏覽器下載的前提下驗證實際輸出）
    buildEntry: buildEntry,
    fileNameFor: fileNameFor,
    formatInfo: formatInfo,
    mergeOptions: mergeOptions,
    detectWebpSupport: detectWebpSupport,
    detectLocalSave: detectLocalSave,
    persistFile: persistFile,
    chooseSaveFolder: chooseSaveFolder,
    resetSaveFolder: resetSaveFolder,
    canPickFolder: canPickFolder,
    updateSaveTarget: updateSaveTarget,
    setFormat: setFormat,
    isMatrixFormat: isMatrixFormat,
    hasEcOption: hasEcOption,
    applySizePreset: applySizePreset,
    formatLabel: formatLabel,
    SUPPORTED_FORMATS: SUPPORTED_FORMATS,
    SIZE_PRESETS: SIZE_PRESETS,
    moduleFor: moduleFor,
    // 狀態查詢
    getDrawQueue: function () { return drawQueue.slice(); },
    isDrawing: function () { return drawing; },
    getActiveJob: function () { return activeJob; }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
