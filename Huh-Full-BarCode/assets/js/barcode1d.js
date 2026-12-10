/* ============================================================
   barcode1d.js — 一維條碼編碼與繪製（EAN-13 / UPC-A / UPC-E / Code 128）
   ------------------------------------------------------------
   與 qrkit.js 平行：qrkit 負責 QR（矩陣），本檔負責 1D（條狀）。
   兩者共用同一組「算繪選項」與相同的輸出形狀（Canvas / SVG），
   讓 app.js 可以用同一個流程處理預覽、列印與下載。

   編碼樣式表來源（皆為公開標準，取自 JsBarcode 的 MIT 實作後逐項核對）：
     - EAN-13：L / G / R 三組 7 模組樣式 + 首位數決定的奇偶結構
     - UPC-A：與 EAN-13 共用 L / R 樣式；UPC-A 等同首位為 0 的 EAN-13
     - UPC-E：6 位數字壓縮碼 + 依檢查碼決定的奇偶結構（E = L 樣式、O = G 樣式）
     - Code 128：107 個 11 模組樣式（最後一個 STOP 為 13 模組）

   驗證方式：tools/verify_barcode1d.py 以獨立撰寫的解碼器逐模組反解；
   EAN-13 / UPC-A / UPC-E 另外用 OpenCV 的 BarcodeDetector 以真實影像解碼交叉驗證
   （見 tools/verify_upc_opencv.py）。
   ============================================================ */
(function (global) {
  'use strict';

  /* ------------------------------------------------------------
     EAN-13
     ------------------------------------------------------------ */

  var EAN_SIDE = '101';
  var EAN_MIDDLE = '01010';

  var EAN_L = ['0001101', '0011001', '0010011', '0111101', '0100011',
               '0110001', '0101111', '0111011', '0110111', '0001011'];
  var EAN_G = ['0100111', '0110011', '0011011', '0100001', '0011101',
               '0111001', '0000101', '0010001', '0001001', '0010111'];
  var EAN_R = ['1110010', '1100110', '1101100', '1000010', '1011100',
               '1001110', '1010000', '1000100', '1001000', '1110100'];

  // 首位數決定左側六位要用 L 還是 G 編碼
  var EAN13_STRUCTURE = [
    'LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG',
    'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'
  ];

  /** EAN-13 檢查碼：奇位 ×1、偶位 ×3，取 10 的補數。 */
  function ean13CheckDigit(digits12) {
    var sum = 0;
    for (var i = 0; i < 12; i++) {
      var d = digits12.charCodeAt(i) - 48;
      sum += (i % 2 === 0) ? d : d * 3;
    }
    return (10 - (sum % 10)) % 10;
  }

  /**
   * 編碼 EAN-13。接受 12 位（自動補檢查碼）或 13 位（驗證檢查碼）。
   * @returns {{format:string, bits:string, text:string, modules:number}}
   */
  function encodeEAN13(raw) {
    var value = String(raw == null ? '' : raw).trim();

    if (!/^[0-9]+$/.test(value)) {
      throw new Error('EAN-13 只能使用數字（0-9）');
    }
    if (value.length === 12) {
      value += String(ean13CheckDigit(value));
    } else if (value.length !== 13) {
      throw new Error('EAN-13 需要 12 或 13 位數字，目前是 ' + value.length + ' 位');
    } else {
      var expected = ean13CheckDigit(value.slice(0, 12));
      if (Number(value[12]) !== expected) {
        throw new Error('EAN-13 檢查碼不正確：應為 ' + expected +
                        '（' + value.slice(0, 12) + expected + '）');
      }
    }

    var structure = EAN13_STRUCTURE[Number(value[0])];
    var bits = EAN_SIDE;

    // 左側六位（第 2-7 位），依首位數決定 L/G
    for (var i = 1; i <= 6; i++) {
      var digit = Number(value[i]);
      bits += (structure[i - 1] === 'L') ? EAN_L[digit] : EAN_G[digit];
    }

    bits += EAN_MIDDLE;

    // 右側六位（第 8-13 位），一律使用 R
    for (var j = 7; j <= 12; j++) {
      bits += EAN_R[Number(value[j])];
    }

    bits += EAN_SIDE;

    return { format: 'ean13', bits: bits, text: value, modules: bits.length };
  }

  /* ------------------------------------------------------------
     UPC-A
     ------------------------------------------------------------ */

  /**
   * UPC-A 檢查碼：奇位（第 1、3、5…位）×3、偶位 ×1，取 10 的補數。
   * 注意奇偶與 EAN-13 的 ean13CheckDigit 相反 —— EAN-13 的公式是站在
   * 「13 碼」的角度寫的，兩者其實是同一個檢查碼（UPC-A = 首位 0 的 EAN-13）。
   */
  function upcaCheckDigit(digits11) {
    var sum = 0;
    for (var i = 0; i < 11; i++) {
      var d = digits11.charCodeAt(i) - 48;
      sum += (i % 2 === 0) ? d * 3 : d;
    }
    return (10 - (sum % 10)) % 10;
  }

  /**
   * 把 UPC-E 的 8 碼（數字系統 + 6 位壓縮碼 + 檢查碼）還原成 UPC-A 的 12 碼。
   *
   * 規則是依「第 6 位壓縮碼」決定要被還原的 0 的數量：
   *   X6 = 0/1/2 → N X1 X2 X6 0000 X3 X4 X5 C
   *   X6 = 3     → N X1 X2 X3 00000 X4 X5 C
   *   X6 = 4     → N X1 X2 X3 X4 00000 X5 C
   *   X6 = 5..9  → N X1 X2 X3 X4 X5 0000 X6 C
   */
  function expandUPCEToUPCA(upce8) {
    var n = upce8[0];
    var x = upce8.slice(1, 7);
    var c = upce8[7];
    var body;
    switch (x[5]) {
      case '0': case '1': case '2':
        body = x[0] + x[1] + x[5] + '0000' + x[2] + x[3] + x[4]; break;
      case '3':
        body = x[0] + x[1] + x[2] + '00000' + x[3] + x[4]; break;
      case '4':
        body = x[0] + x[1] + x[2] + x[3] + '00000' + x[4]; break;
      default:
        body = x[0] + x[1] + x[2] + x[3] + x[4] + '0000' + x[5]; break;
    }
    return n + body + c;
  }

  /**
   * 編碼 UPC-A。接受 11 位（自動補檢查碼）或 12 位（驗證檢查碼）。
   * @returns {{format:string, bits:string, text:string, modules:number}}
   */
  function encodeUPCA(raw) {
    var value = String(raw == null ? '' : raw).trim();

    if (!/^[0-9]+$/.test(value)) {
      throw new Error('UPC-A 只能使用數字（0-9）');
    }
    if (value.length === 11) {
      value += String(upcaCheckDigit(value));
    } else if (value.length !== 12) {
      throw new Error('UPC-A 需要 11 或 12 位數字，目前是 ' + value.length + ' 位');
    } else {
      var expected = upcaCheckDigit(value.slice(0, 11));
      if (Number(value[11]) !== expected) {
        throw new Error('UPC-A 檢查碼不正確：應為 ' + expected +
                        '（' + value.slice(0, 11) + expected + '）');
      }
    }

    var bits = EAN_SIDE;
    for (var i = 0; i <= 5; i++) bits += EAN_L[Number(value[i])];
    bits += EAN_MIDDLE;
    for (var j = 6; j <= 11; j++) bits += EAN_R[Number(value[j])];
    bits += EAN_SIDE;

    return { format: 'upca', bits: bits, text: value, modules: bits.length };
  }

  /* ------------------------------------------------------------
     UPC-E
     ------------------------------------------------------------ */

  /*
    六位壓縮碼的奇偶結構由「檢查碼」決定（數字系統 0）；數字系統 1 時整組反轉（E ↔ O）。
      E = even parity（偶同位）→ 使用 EAN_G 樣式（樣式中有偶數個 1）
      O = odd  parity（奇同位）→ 使用 EAN_L 樣式（樣式中有奇數個 1）
    注意：這裡的 E / O 指的是「同位性」，與 EAN_L / EAN_G 的命名直覺相反，
    因此對應關係是 E → G、O → L（已用獨立解碼器驗證）。
  */
  var UPCE_PARITY = [
    'EEEOOO', 'EEOEOO', 'EEOOEO', 'EEOOOE', 'EOEEOO',
    'EOOEEO', 'EOOOEE', 'EOEOEO', 'EOEOOE', 'EOOEOE'
  ];

  /** UPC-E 的結束防護列（6 模組，比一般 3 模組的防護列長）。 */
  var UPCE_END = '010101';

  /**
   * 編碼 UPC-E。接受三種輸入長度：
   *   6 位：6 位壓縮碼（數字系統固定為 0），檢查碼自動計算
   *   7 位：數字系統 0 + 6 位壓縮碼 + 檢查碼（與 JsBarcode 的慣例一致）
   *   8 位：數字系統（0 或 1）+ 6 位壓縮碼 + 檢查碼 —— 標籤上最常見的完整寫法
   * @returns {{format:string, bits:string, text:string, modules:number}}
   */
  function encodeUPCE(raw) {
    var value = String(raw == null ? '' : raw).trim();

    if (!/^[0-9]+$/.test(value)) {
      throw new Error('UPC-E 只能使用數字（0-9）');
    }

    var system, digits, check;

    if (value.length === 6) {
      system = '0';
      digits = value;
      // 檢查碼要看還原後的 UPC-A，所以先補一個 0 佔位再取前 11 位算
      check = String(upcaCheckDigit(expandUPCEToUPCA(system + digits + '0').slice(0, 11)));
    } else if (value.length === 7) {
      system = '0';
      digits = value.slice(0, 6);
      check = value[6];
      var want7 = String(upcaCheckDigit(expandUPCEToUPCA(system + digits + check).slice(0, 11)));
      if (check !== want7) {
        throw new Error('UPC-E 檢查碼不正確：應為 ' + want7 +
                        '（' + system + digits + want7 + '）');
      }
    } else if (value.length === 8) {
      system = value[0];
      digits = value.slice(1, 7);
      check = value[7];
      if (system !== '0' && system !== '1') {
        throw new Error('UPC-E 的數字系統碼只能是 0 或 1，目前是 ' + system);
      }
      var want8 = String(upcaCheckDigit(expandUPCEToUPCA(system + digits + check).slice(0, 11)));
      if (check !== want8) {
        throw new Error('UPC-E 檢查碼不正確：應為 ' + want8 +
                        '（' + system + digits + want8 + '）');
      }
    } else {
      throw new Error('UPC-E 需要 6、7 或 8 位數字，目前是 ' + value.length + ' 位');
    }

    var pattern = UPCE_PARITY[Number(check)];
    if (system === '1') {
      pattern = pattern.replace(/E/g, 'x').replace(/O/g, 'E').replace(/x/g, 'O');
    }

    var bits = EAN_SIDE;
    for (var i = 0; i < 6; i++) {
      var d = Number(digits[i]);
      bits += (pattern[i] === 'E') ? EAN_G[d] : EAN_L[d];
    }
    bits += UPCE_END;

    return {
      format: 'upce',
      bits: bits,
      text: system + digits + check,
      modules: bits.length
    };
  }

  /**
   * 把 UPC-A 的 12 碼壓縮成 UPC-E 的 8 碼；無法壓縮時回傳 null。
   *
   * 規則是 expandUPCEToUPCA 的反函式，依 GS1 的優先順序判斷：
   *   1. 製造商碼以 000/100/200 結尾，且產品碼為 00xxx  → X6 = 0/1/2
   *   2. 製造商碼以 00 結尾，產品碼為 000xx             → X6 = 3
   *   3. 製造商碼以 0 結尾，產品碼為 0000x              → X6 = 4
   *   4. 產品碼為 0000x（x = 5–9）                      → X6 = 5–9
   * 規則 1 與 2 在「產品碼為 000xx」時可能同時成立，此時取規則 1（與 GS1 的列舉順序一致）。
   * 每一條規則最後都用 expandUPCEToUPCA 反推驗證，確保來回一致。
   */
  function compressUPCA(upca12) {
    if (!/^[0-9]{12}$/.test(upca12)) return null;
    var n = upca12[0];
    var m = upca12.slice(1, 6);        // 製造商碼 5 位
    var p = upca12.slice(6, 11);       // 產品碼 5 位
    var c = upca12[11];
    var x = null;

    if (m[3] === '0' && m[4] === '0' && p[0] === '0' && p[1] === '0' &&
        m[2] >= '0' && m[2] <= '2') {
      x = m[0] + m[1] + p[2] + p[3] + p[4] + m[2];
    } else if (m[3] === '0' && m[4] === '0' && p[0] === '0' && p[1] === '0' && p[2] === '0') {
      x = m[0] + m[1] + m[2] + p[3] + p[4] + '3';
    } else if (m[4] === '0' && p[0] === '0' && p[1] === '0' && p[2] === '0' && p[3] === '0') {
      x = m[0] + m[1] + m[2] + m[3] + p[4] + '4';
    } else if (p[0] === '0' && p[1] === '0' && p[2] === '0' && p[3] === '0' && p[4] >= '5') {
      x = m.slice(0, 5) + p[4];
    }

    if (!x) return null;
    // 來回驗證：展開回去必須得到同一個 UPC-A，否則這個壓縮不合法
    if (expandUPCEToUPCA(n + x + c) !== upca12) return null;
    return n + x + c;
  }

  /* ------------------------------------------------------------
     Code 128
     ------------------------------------------------------------ */

  // 107 個符號樣式：0-102 為資料符號，103/104/105 為 Start A/B/C，106 為 Stop
  var C128_BARS = [
    '11011001100', '11001101100', '11001100110', '10010011000', '10010001100',
    '10001001100', '10011001000', '10011000100', '10001100100', '11001001000',
    '11001000100', '11000100100', '10110011100', '10011011100', '10011001110',
    '10111001100', '10011101100', '10011100110', '11001110010', '11001011100',
    '11001001110', '11011100100', '11001110100', '11101101110', '11101001100',
    '11100101100', '11100100110', '11101100100', '11100110100', '11100110010',
    '11011011000', '11011000110', '11000110110', '10100011000', '10001011000',
    '10001000110', '10110001000', '10001101000', '10001100010', '11010001000',
    '11000101000', '11000100010', '10110111000', '10110001110', '10001101110',
    '10111011000', '10111000110', '10001110110', '11101110110', '11010001110',
    '11000101110', '11011101000', '11011100010', '11011101110', '11101011000',
    '11101000110', '11100010110', '11101101000', '11101100010', '11100011010',
    '11101111010', '11001000010', '11110001010', '10100110000', '10100001100',
    '10010110000', '10010000110', '10000101100', '10000100110', '10110010000',
    '10110000100', '10011010000', '10011000010', '10000110100', '10000110010',
    '11000010010', '11001010000', '11110111010', '11000010100', '10001111010',
    '10100111100', '10010111100', '10010011110', '10111100100', '10011110100',
    '10011110010', '11110100100', '11110010100', '11110010010', '11011011110',
    '11011110110', '11110110110', '10101111000', '10100011110', '10001011110',
    '10111101000', '10111100010', '11110101000', '11110100010', '10111011110',
    '10111101110', '11101011110', '11110101110', '11010000100', '11010010000',
    '11010011100', '1100011101011'
  ];

  var C128_START_A = 103;
  var C128_START_B = 104;
  var C128_START_C = 105;
  var C128_STOP = 106;
  var C128_MODULO = 103;
  var C128_CODE_A = 101;   // 從 B 切換到 A
  var C128_CODE_B = 100;   // 從 A/C 切換到 B
  var C128_CODE_C = 99;    // 從 A/B 切換到 C

  // Code 128 支援 ASCII 0-127；本實作只處理可列印字元（空白到 ~）
  var C128_MIN = 32;
  var C128_MAX = 127;

  function digitsAt(value, pos) {
    var n = 0;
    while (pos + n < value.length) {
      var c = value.charCodeAt(pos + n);
      if (c < 48 || c > 57) break;
      n++;
    }
    return n;
  }

  /**
   * 編碼 Code 128（自動選用 Code B，並在夠長的數字串改用 Code C 以縮短長度）。
   *
   * 限制：只支援 ASCII 32-127（可列印字元）。控制字元需要 Code A，
   * 對倉庫標籤的用途沒有幫助，因此明確拒絕並回報原因，而不是產生錯誤的條碼。
   *
   * @returns {{format:string, bits:string, text:string, modules:number}}
   */
  function encodeCode128(raw) {
    var value = String(raw == null ? '' : raw);

    if (!value.length) {
      throw new Error('Code 128 內容不可為空');
    }

    for (var i = 0; i < value.length; i++) {
      var code = value.charCodeAt(i);
      if (code < C128_MIN || code > C128_MAX) {
        throw new Error('Code 128 只支援可列印的 ASCII 字元（空白到 ~）；' +
                        '第 ' + (i + 1) + ' 個字元不支援');
      }
    }

    if (value.length > 200) {
      throw new Error('Code 128 內容過長（上限 200 個字元）');
    }

    var codes = [];
    var pos = 0;
    var set = null;

    // 決定起始符號：開頭就是夠長的數字串就用 Code C
    var headRun = digitsAt(value, 0);
    if (headRun >= 4 || (headRun === value.length && headRun >= 2 && headRun % 2 === 0)) {
      codes.push(C128_START_C);
      set = 'C';
    } else {
      codes.push(C128_START_B);
      set = 'B';
    }

    while (pos < value.length) {
      if (set === 'C') {
        var runC = digitsAt(value, pos);
        var take = runC - (runC % 2);          // 只用偶數個數字
        if (take >= 2) {
          for (var k = 0; k < take; k += 2) {
            codes.push(Number(value.substr(pos + k, 2)));
          }
          pos += take;
        }
        if (pos >= value.length) break;
        // 還有殘餘（非數字或落單的數字）→ 切回 Code B
        codes.push(C128_CODE_B);
        set = 'B';
        continue;
      }

      // set === 'B'
      var runB = digitsAt(value, pos);
      var atStart = (pos === 0);
      var atEnd = (pos + runB === value.length);
      if (runB >= 6 || (runB >= 4 && (atStart || atEnd))) {
        codes.push(C128_CODE_C);
        set = 'C';
        continue;
      }

      codes.push(value.charCodeAt(pos) - 32);
      pos++;
    }

    // 檢查碼：起始值 + Σ(符號值 × 位置)，位置由 1 起算
    var sum = codes[0];
    for (var n = 1; n < codes.length; n++) {
      sum += codes[n] * n;
    }
    var checksum = sum % C128_MODULO;
    codes.push(checksum);
    codes.push(C128_STOP);

    var bits = '';
    for (var m = 0; m < codes.length; m++) {
      bits += C128_BARS[codes[m]];
    }

    return { format: 'code128', bits: bits, text: value, modules: bits.length };
  }

  /* ------------------------------------------------------------
     對外編碼入口
     ------------------------------------------------------------ */

  var ENCODERS = {
    ean13: encodeEAN13,
    upca: encodeUPCA,
    upce: encodeUPCE,
    code128: encodeCode128
  };

  /** 是否為本模組支援的格式。 */
  function supports(format) {
    return Object.prototype.hasOwnProperty.call(ENCODERS, format);
  }

  function encode(format, value) {
    var encoder = ENCODERS[format];
    if (!encoder) throw new Error('不支援的一維條碼格式：' + format);
    return encoder(value);
  }

  /* ------------------------------------------------------------
     尺寸運算
     ------------------------------------------------------------ */

  // 各格式規範要求的最小靜區（左右不同）
  // UPC-A：左右各 9 模組；UPC-E：左 9、右 7 模組（GS1 General Specifications）
  var QUIET_ZONES = {
    ean13: { left: 11, right: 7 },
    upca: { left: 9, right: 9 },
    upce: { left: 9, right: 7 },
    code128: { left: 10, right: 10 }
  };

  var FONT_STACK = '"Segoe UI", "Microsoft JhengHei", "PingFang TC", "Noto Sans TC", Arial, sans-serif';

  /** 每個模組至少要有 1 個像素才不會失真。 */
  function minViableWidth(symbol) {
    var quiet = QUIET_ZONES[symbol.format] || { left: 10, right: 10 };
    return quiet.left + symbol.modules + quiet.right;
  }

  function computeLayout(symbol, opts, scale) {
    scale = scale || 1;

    var W = Math.max(1, Math.round(opts.width * scale));
    var H = Math.max(1, Math.round(opts.height * scale));
    var quiet = QUIET_ZONES[symbol.format] || { left: 10, right: 10 };
    var totalModules = quiet.left + symbol.modules + quiet.right;

    var leftPx, rightPx;
    if (opts.marginMode === 'modules') {
      var unit = W / totalModules;
      leftPx = quiet.left * unit;
      rightPx = quiet.right * unit;
    } else {
      var m = Number(opts.marginPx) || 0;
      m = Math.max(0, Math.min(m, W / 2 - 1));
      leftPx = m;
      rightPx = m;
    }

    var unitX = (W - leftPx - rightPx) / symbol.modules;
    var edges = new Array(symbol.modules + 1);
    for (var i = 0; i <= symbol.modules; i++) {
      edges[i] = Math.round(leftPx + i * unitX);
    }

    var caption = opts.caption ? String(opts.caption) : '';
    var showText = !!(opts.showText && caption);
    var fontSize = Math.max(9, Math.round(H * 0.058));
    var bandHeight = showText ? Math.round(fontSize * 1.8) : 0;

    return {
      W: W,
      H: H,
      totalHeight: H + bandHeight,
      edges: edges,
      modules: symbol.modules,
      showText: showText,
      caption: caption,
      fontSize: fontSize,
      bandHeight: bandHeight
    };
  }

  /** 取出所有的深色區段（僅用於 Canvas / SVG 繪製）。 */
  function barRuns(bits) {
    var runs = [];
    var start = -1;
    for (var i = 0; i < bits.length; i++) {
      if (bits[i] === '1') {
        if (start === -1) start = i;
      } else if (start !== -1) {
        runs.push([start, i]);
        start = -1;
      }
    }
    if (start !== -1) runs.push([start, bits.length]);
    return runs;
  }

  function fitText(ctx, text, maxWidth) {
    if (ctx.measureText(text).width <= maxWidth) return text;
    var lo = 0, hi = text.length;
    while (lo < hi) {
      var mid = Math.ceil((lo + hi) / 2);
      if (ctx.measureText(text.slice(0, mid) + '…').width <= maxWidth) lo = mid;
      else hi = mid - 1;
    }
    return text.slice(0, lo) + '…';
  }

  /* ------------------------------------------------------------
     Canvas 繪製
     ------------------------------------------------------------ */

  function drawToCanvas(canvas, symbol, opts, scale) {
    scale = scale || 1;
    var layout = computeLayout(symbol, opts, scale);

    canvas.width = layout.W;
    canvas.height = layout.totalHeight;

    var ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    var bg = opts.bg || '#ffffff';
    var fg = opts.fg || '#000000';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, layout.W, layout.totalHeight);

    // 條狀：深色區段貫穿整個高度，以單一路徑一次填滿
    var runs = barRuns(symbol.bits);
    ctx.fillStyle = fg;
    ctx.beginPath();
    for (var i = 0; i < runs.length; i++) {
      var x0 = layout.edges[runs[i][0]];
      var x1 = layout.edges[runs[i][1]];
      if (x1 > x0) ctx.rect(x0, 0, x1 - x0, layout.H);
    }
    ctx.fill();

    if (layout.showText) {
      ctx.fillStyle = fg;
      ctx.font = '600 ' + layout.fontSize + 'px ' + FONT_STACK;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      var maxWidth = layout.W - Math.max(4, Math.round(layout.W * 0.04));
      ctx.fillText(fitText(ctx, layout.caption, maxWidth), layout.W / 2,
                   layout.H + layout.bandHeight / 2, maxWidth);
    }

    return layout;
  }

  function renderCanvas(symbol, opts) {
    var canvas = document.createElement('canvas');
    drawToCanvas(canvas, symbol, opts, 1);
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

  function round2(n) { return Math.round(n * 100) / 100; }

  function buildSvg(symbol, opts) {
    var layout = computeLayout(symbol, opts, 1);
    var bg = opts.bg || '#ffffff';
    var fg = opts.fg || '#000000';

    var runs = barRuns(symbol.bits);
    var path = '';
    for (var i = 0; i < runs.length; i++) {
      var x0 = layout.edges[runs[i][0]];
      var x1 = layout.edges[runs[i][1]];
      if (x1 <= x0) continue;
      path += 'M' + round2(x0) + ' 0h' + round2(x1 - x0) + 'v' + layout.H + 'h-' + round2(x1 - x0) + 'z';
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
  global.Barcode1D = {
    encode: encode,
    supports: supports,
    encodeEAN13: encodeEAN13,
    encodeUPCA: encodeUPCA,
    encodeUPCE: encodeUPCE,
    encodeCode128: encodeCode128,
    ean13CheckDigit: ean13CheckDigit,
    upcaCheckDigit: upcaCheckDigit,
    expandUPCEToUPCA: expandUPCEToUPCA,
    compressUPCA: compressUPCA,
    minViableWidth: minViableWidth,
    computeLayout: computeLayout,
    barRuns: barRuns,
    drawToCanvas: drawToCanvas,
    renderCanvas: renderCanvas,
    buildSvg: buildSvg,
    QUIET_ZONES: QUIET_ZONES,
    C128_BARS: C128_BARS,
    EAN_L: EAN_L,
    EAN_G: EAN_G,
    EAN_R: EAN_R,
    EAN13_STRUCTURE: EAN13_STRUCTURE,
    UPCE_PARITY: UPCE_PARITY,
    UPCE_END: UPCE_END
  };
})(typeof window !== 'undefined' ? window : globalThis);
