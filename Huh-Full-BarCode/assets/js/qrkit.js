/* ============================================================
   qrkit.js — QR Code 產生與繪製核心
   ------------------------------------------------------------
   使用 Kazuhiko Arase 的 qrcode-generator（MIT）作為編碼引擎，
   本檔負責：版本自動選擇、UTF-8 編碼、尺寸／邊距運算、
   Canvas 點陣繪製，以及 SVG 向量輸出。
   ============================================================ */
(function (global) {
  'use strict';

  var engine = global.qrcode;

  // 強制使用 UTF-8 位元組模式，確保中文、日文、Emoji 都能正確編碼。
  if (engine && engine.stringToBytesFuncs && engine.stringToBytesFuncs['UTF-8']) {
    engine.stringToBytes = engine.stringToBytesFuncs['UTF-8'];
  }

  var DEFAULT_QUIET_MODULES = 4;   // QR 規範建議的靜區寬度（以模組為單位）
  var FONT_STACK = '"Segoe UI", "Microsoft JhengHei", "PingFang TC", "Noto Sans TC", Arial, sans-serif';

  /* ------------------------------------------------------------
     編碼
     ------------------------------------------------------------ */

  /**
   * 將文字編碼為 QR Code（自動選擇最小可容納的版本）。
   * @param {string} text
   * @param {string} ecLevel 'L' | 'M' | 'Q' | 'H'
   * @returns {{qr: object, moduleCount: number, version: number}}
   */
  function build(text, ecLevel) {
    if (!engine) {
      throw new Error('QR 編碼引擎未載入。');
    }
    if (text === '' || text === null || text === undefined) {
      throw new Error('內容為空。');
    }

    var ec = ecLevel || 'M';
    // typeNumber 傳 0 代表由引擎自動選擇版本；make() 失敗即代表資料過長。
    var qr = engine(0, ec);
    qr.addData(String(text), 'Byte');
    qr.make();

    var count = qr.getModuleCount();
    return {
      qr: qr,
      moduleCount: count,
      version: (count - 17) / 4
    };
  }

  /** 該版本在目前尺寸下最小需要多少像素，才能讓每個模組至少 1px。 */
  function minViableSize(moduleCount) {
    return moduleCount + DEFAULT_QUIET_MODULES * 2;
  }

  /* ------------------------------------------------------------
     尺寸運算
     ------------------------------------------------------------ */

  /**
   * 計算繪製幾何（所有數值皆為裝置像素，已含 scale）。
   * @param {number} moduleCount
   * @param {object} opts {width, height, marginMode, marginPx, marginModules, showText, caption}
   * @param {number} scale
   */
  function computeLayout(moduleCount, opts, scale) {
    scale = scale || 1;

    var W = Math.max(1, Math.round(opts.width * scale));
    var H = Math.max(1, Math.round(opts.height * scale));
    var quiet = (opts.marginModules == null) ? DEFAULT_QUIET_MODULES : opts.marginModules;

    var marginX, marginY;

    if (opts.marginMode === 'modules') {
      // 整體（含靜區）撐滿指定尺寸：總寬 = (模組數 + 2×靜區) × 模組尺寸
      var denom = moduleCount + 2 * quiet;
      marginX = W * quiet / denom;
      marginY = H * quiet / denom;
    } else {
      var m = Number(opts.marginPx) || 0;
      var maxMargin = Math.min(W, H) / 2 - 1;
      m = Math.max(0, Math.min(m, maxMargin));
      marginX = m;
      marginY = m;
    }

    var unitX = (W - 2 * marginX) / moduleCount;
    var unitY = (H - 2 * marginY) / moduleCount;

    // 將模組邊界對齊整數像素：避免模組之間出現縫隙或模糊。
    var ex = new Array(moduleCount + 1);
    var ey = new Array(moduleCount + 1);
    for (var i = 0; i <= moduleCount; i++) {
      ex[i] = Math.round(marginX + i * unitX);
      ey[i] = Math.round(marginY + i * unitY);
    }

    var caption = opts.caption ? String(opts.caption) : '';
    var showText = !!(opts.showText && caption);

    var fontSize = Math.max(9, Math.round(H * 0.058));
    var bandHeight = showText ? Math.round(fontSize * 1.8) : 0;

    return {
      W: W,
      H: H,
      totalHeight: H + bandHeight,
      ex: ex,
      ey: ey,
      showText: showText,
      caption: caption,
      fontSize: fontSize,
      bandHeight: bandHeight
    };
  }

  /** 以 ctx 既有的字型設定，將文字裁切成可容納的長度。 */
  function fitText(ctx, text, maxWidth) {
    if (ctx.measureText(text).width <= maxWidth) return text;
    var ellipsis = '…';
    var lo = 0, hi = text.length;
    while (lo < hi) {
      var mid = Math.ceil((lo + hi) / 2);
      if (ctx.measureText(text.slice(0, mid) + ellipsis).width <= maxWidth) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    return text.slice(0, lo) + ellipsis;
  }

  /* ------------------------------------------------------------
     Canvas 繪製
     ------------------------------------------------------------ */

  /**
   * 將 QR Code 繪製到 canvas。
   * @param {HTMLCanvasElement} canvas
   * @param {object} qr 由 build() 取得的 qr 物件
   * @param {object} opts
   * @param {number} scale
   */
  function drawToCanvas(canvas, qr, opts, scale) {
    scale = scale || 1;
    var moduleCount = qr.getModuleCount();
    var layout = computeLayout(moduleCount, opts, scale);

    canvas.width = layout.W;
    canvas.height = layout.totalHeight;

    var ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    var bg = opts.bg || '#ffffff';
    var fg = opts.fg || '#000000';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, layout.W, layout.totalHeight);

    // 深色模組：以單一路徑一次填滿，速度快且不會有接縫。
    ctx.fillStyle = fg;
    ctx.beginPath();
    for (var r = 0; r < moduleCount; r++) {
      var y0 = layout.ey[r];
      var y1 = layout.ey[r + 1];
      if (y1 <= y0) continue;
      for (var c = 0; c < moduleCount; c++) {
        if (!qr.isDark(r, c)) continue;
        var x0 = layout.ex[c];
        var x1 = layout.ex[c + 1];
        if (x1 <= x0) continue;
        ctx.rect(x0, y0, x1 - x0, y1 - y0);
      }
    }
    ctx.fill();

    if (layout.showText) {
      ctx.fillStyle = fg;
      ctx.font = '600 ' + layout.fontSize + 'px ' + FONT_STACK;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      var maxWidth = layout.W - Math.max(4, Math.round(layout.W * 0.04));
      var label = fitText(ctx, layout.caption, maxWidth);
      ctx.fillText(label, layout.W / 2, layout.H + layout.bandHeight / 2, maxWidth);
    }

    return layout;
  }

  /** 產生一張獨立（離線）canvas，尺寸即為下載尺寸。 */
  function renderCanvas(qr, opts) {
    var canvas = document.createElement('canvas');
    drawToCanvas(canvas, qr, opts, 1);
    return canvas;
  }

  /* ------------------------------------------------------------
     SVG 輸出
     ------------------------------------------------------------ */

  function escXml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function round2(n) {
    return Math.round(n * 100) / 100;
  }

  /** 產生向量 SVG 字串（尺寸等於輸出尺寸，可無限放大）。 */
  function buildSvg(qr, opts) {
    var moduleCount = qr.getModuleCount();
    var layout = computeLayout(moduleCount, opts, 1);
    var bg = opts.bg || '#ffffff';
    var fg = opts.fg || '#000000';

    var path = '';
    for (var r = 0; r < moduleCount; r++) {
      var y0 = layout.ey[r];
      var y1 = layout.ey[r + 1];
      if (y1 <= y0) continue;
      for (var c = 0; c < moduleCount; c++) {
        if (!qr.isDark(r, c)) continue;
        var x0 = layout.ex[c];
        var x1 = layout.ex[c + 1];
        if (x1 <= x0) continue;
        path += 'M' + round2(x0) + ' ' + round2(y0) +
                'h' + round2(x1 - x0) +
                'v' + round2(y1 - y0) +
                'h-' + round2(x1 - x0) + 'z';
      }
    }

    var out = [];
    out.push('<svg xmlns="http://www.w3.org/2000/svg" width="' + layout.W + '" height="' + layout.totalHeight +
             '" viewBox="0 0 ' + layout.W + ' ' + layout.totalHeight + '" shape-rendering="crispEdges">');
    out.push('<rect width="' + layout.W + '" height="' + layout.totalHeight + '" fill="' + escXml(bg) + '"/>');
    out.push('<path fill="' + escXml(fg) + '" d="' + path + '"/>');

    if (layout.showText) {
      out.push('<text x="' + round2(layout.W / 2) + '" y="' + round2(layout.H + layout.bandHeight / 2) +
               '" fill="' + escXml(fg) + '" font-family="' + escXml(FONT_STACK) + '" font-size="' +
               layout.fontSize + '" font-weight="600" text-anchor="middle" dominant-baseline="central">' +
               escXml(layout.caption) + '</text>');
    }

    out.push('</svg>');
    return out.join('');
  }

  /* ------------------------------------------------------------
     對外介面
     ------------------------------------------------------------ */
  global.QRKit = {
    build: build,
    minViableSize: minViableSize,
    computeLayout: computeLayout,
    drawToCanvas: drawToCanvas,
    renderCanvas: renderCanvas,
    buildSvg: buildSvg,
    DEFAULT_QUIET_MODULES: DEFAULT_QUIET_MODULES,
    FONT_STACK: FONT_STACK
  };
})(window);
