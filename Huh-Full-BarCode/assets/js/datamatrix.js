/* ============================================================
   datamatrix.js — Data Matrix (ECC200) 產生與繪製核心
   ------------------------------------------------------------
   與 qrkit.js / barcode1d.js 平行：qrkit 負責 QR、barcode1d 負責
   一維條碼，本檔負責 Data Matrix（ECC200）。三者共用同一組
   「算繪選項」與相同的輸出形狀（Canvas / SVG），讓 app.js 可以用
   同一個流程處理預覽、列印與下載。

   實作範圍：
     - 高階編碼：ASCII、C40、Text、ANSI X12、EDIFACT、Base256
       （依 ISO/IEC 16022 的模式切換代價評估，以及 253-state／
        255-state 隨機化填補）
     - 符號選擇：ISO/IEC 16022 的 30 種 ECC200 符號，取最小可容納者。
       **本檔預設只使用正方形符號**（見下方 SQUARE_ONLY 的說明）：
       長方形符號放進本工具的正方形輸出框會被拉伸，模組不再是正方形，
       掃描器就讀不出來了。
     - 錯誤更正：GF(256)（primitive polynomial 0x12D）的 Reed-Solomon，
       生成多項式 g(x) = Π_{i=1..n}(x - α^i) 於執行期計算，
       並依交錯區塊數交錯排列（含 144×144 的 156/155 混合區塊）
     - 模組放置：ISO/IEC 16022 Annex F 的 "utah" 放置演算法與四個
       corner 特例，最後補上 L 形尋找圖案與時序圖案

   樣式表（符號規格）與放置演算法依 ISO/IEC 16022 實作，並已與公開
   的參考實作（ZXing 的 SymbolInfo / ErrorCorrection / DefaultPlacement
   / HighLevelEncoder，Apache-2.0）逐項核對；本檔為自行以 ES5 重寫，
   未直接複製參考實作的程式碼。

   已知的標準歧異（僅影響 144×144，其餘尺寸不受影響）：
     ISO/IEC 16022:2000 Annex G.2 規定 144×144 的糾錯碼字由第 1 個區塊
     開始交錯；但實務上 bwip-js(BWIPP)、Zint 等會把兩個「短區塊」排到
     最前面（等於由第 9 個區塊開始）。本檔採用 ISO 的順序（與 ZXing、
     libdmtx 相同），zxing-cpp 可於第一次嘗試即解出；若改採實務慣例，
     只需調整 addErrorCorrection() 中的 ecSlot 一處。

   驗證方式：
     - .scratch/dm-check.cjs 產生 385 筆測資 → .scratch/verify_decode.py
       （zxing-cpp，完全獨立的解碼器）逐筆解回
     - .scratch/dm-ec-test.cjs 產生「故意翻反整個碼字」的測資，驗證
       Reed-Solomon 在每種區塊結構下的更正邊界
     - .scratch/dm-selftest.cjs 檢查對外介面、矩陣外框結構、繪製幾何、
       SVG 輸出與錯誤訊息
     - 同時與 bwip-js（MIT）逐模組比對，統計相符率
   ============================================================ */
(function (global) {
  'use strict';

  var DEFAULT_QUIET_MODULES = 4;
  var FONT_STACK = '"Segoe UI", "Microsoft JhengHei", "PingFang TC", "Noto Sans TC", Arial, sans-serif';

  /* ------------------------------------------------------------
     GF(256) 與 Reed-Solomon
     ------------------------------------------------------------ */

  var MODULO_VALUE = 0x12D;

  var GF_LOG = new Array(256);
  var GF_ALOG = new Array(255);

  (function () {
    var p = 1;
    for (var i = 0; i < 255; i++) {
      GF_ALOG[i] = p;
      GF_LOG[p] = i;
      p *= 2;
      if (p >= 256) p ^= MODULO_VALUE;
    }
  })();

  /** α^n（n 會先對 255 取模）。 */
  function gfExp(n) {
    return GF_ALOG[((n % 255) + 255) % 255];
  }

  /** 有限體乘法。 */
  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    var s = GF_LOG[a] + GF_LOG[b];
    if (s >= 255) s -= 255;
    return GF_ALOG[s];
  }

  var GENERATOR_CACHE = {};

  /**
   * ECC200 的 RS 生成多項式 g(x) = Π_{i=1..n}(x - α^i)。
   * @returns {number[]} 高次到低次的係數，長度 n + 1，首項固定為 1。
   */
  function generatorPoly(n) {
    if (GENERATOR_CACHE[n]) return GENERATOR_CACHE[n];
    var poly = [1];
    for (var i = 1; i <= n; i++) {
      var root = gfExp(i);
      var next = [];
      for (var j = 0; j < poly.length + 1; j++) next.push(0);
      for (var k = 0; k < poly.length; k++) {
        next[k] ^= poly[k];                 // x * poly[k]
        next[k + 1] ^= gfMul(poly[k], root); // poly[k] * (-α^i)，減法等同 XOR
      }
      poly = next;
    }
    GENERATOR_CACHE[n] = poly;
    return poly;
  }

  /**
   * 對一段資料碼字計算 numEC 個 RS 糾錯碼字。
   * 使用生成多項式除法（LFSR 形式），與 ZXing 的 ErrorCorrection 等價。
   * @returns {number[]} 長度 numEC
   */
  function rsEncode(data, numEC) {
    var gen = generatorPoly(numEC);          // 長度 numEC + 1，gen[0] === 1
    var factors = gen.slice(1).reverse();    // 低次到高次、去掉首項
    var ecc = [];
    for (var i = 0; i < numEC; i++) ecc.push(0);

    for (var d = 0; d < data.length; d++) {
      var m = ecc[numEC - 1] ^ data[d];
      for (var k = numEC - 1; k > 0; k--) {
        if (m !== 0 && factors[k] !== 0) {
          var s = GF_LOG[m] + GF_LOG[factors[k]];
          ecc[k] = ecc[k - 1] ^ GF_ALOG[s % 255];
        } else {
          ecc[k] = ecc[k - 1];
        }
      }
      if (m !== 0 && factors[0] !== 0) {
        ecc[0] = GF_ALOG[(GF_LOG[m] + GF_LOG[factors[0]]) % 255];
      } else {
        ecc[0] = 0;
      }
    }

    // LFSR 暫存器是由低位往高位推進，輸出時需反轉。
    var out = [];
    for (var r = 0; r < numEC; r++) out.push(ecc[numEC - 1 - r]);
    return out;
  }

  /* ------------------------------------------------------------
     符號規格表（ISO/IEC 16022 ECC200，依資料容量排序，同容量正方形優先）
     rect    是否長方形
     data    資料碼字數
     ec      糾錯碼字數
     mw/mh   單一資料區的模組寬／高
     hor/ver 水平／垂直資料區個數
     blocks  RS 交錯區塊數
     rsData  每區塊資料碼字數（144×144 為混合長度，見 dataSizes）
     rsError 每區塊糾錯碼字數
     ------------------------------------------------------------ */

  var SYMBOLS = [
    { rect: false, data: 3, ec: 5, mw: 8, mh: 8, hor: 1, ver: 1, blocks: 1, rsData: 3, rsError: 5 },
    { rect: false, data: 5, ec: 7, mw: 10, mh: 10, hor: 1, ver: 1, blocks: 1, rsData: 5, rsError: 7 },
    { rect: true, data: 5, ec: 7, mw: 16, mh: 6, hor: 1, ver: 1, blocks: 1, rsData: 5, rsError: 7 },
    { rect: false, data: 8, ec: 10, mw: 12, mh: 12, hor: 1, ver: 1, blocks: 1, rsData: 8, rsError: 10 },
    { rect: true, data: 10, ec: 11, mw: 14, mh: 6, hor: 2, ver: 1, blocks: 1, rsData: 10, rsError: 11 },
    { rect: false, data: 12, ec: 12, mw: 14, mh: 14, hor: 1, ver: 1, blocks: 1, rsData: 12, rsError: 12 },
    { rect: true, data: 16, ec: 14, mw: 24, mh: 10, hor: 1, ver: 1, blocks: 1, rsData: 16, rsError: 14 },
    { rect: false, data: 18, ec: 14, mw: 16, mh: 16, hor: 1, ver: 1, blocks: 1, rsData: 18, rsError: 14 },
    { rect: false, data: 22, ec: 18, mw: 18, mh: 18, hor: 1, ver: 1, blocks: 1, rsData: 22, rsError: 18 },
    { rect: true, data: 22, ec: 18, mw: 16, mh: 10, hor: 2, ver: 1, blocks: 1, rsData: 22, rsError: 18 },
    { rect: false, data: 30, ec: 20, mw: 20, mh: 20, hor: 1, ver: 1, blocks: 1, rsData: 30, rsError: 20 },
    { rect: true, data: 32, ec: 24, mw: 16, mh: 14, hor: 2, ver: 1, blocks: 1, rsData: 32, rsError: 24 },
    { rect: false, data: 36, ec: 24, mw: 22, mh: 22, hor: 1, ver: 1, blocks: 1, rsData: 36, rsError: 24 },
    { rect: false, data: 44, ec: 28, mw: 24, mh: 24, hor: 1, ver: 1, blocks: 1, rsData: 44, rsError: 28 },
    { rect: true, data: 49, ec: 28, mw: 22, mh: 14, hor: 2, ver: 1, blocks: 1, rsData: 49, rsError: 28 },
    { rect: false, data: 62, ec: 36, mw: 14, mh: 14, hor: 2, ver: 2, blocks: 1, rsData: 62, rsError: 36 },
    { rect: false, data: 86, ec: 42, mw: 16, mh: 16, hor: 2, ver: 2, blocks: 1, rsData: 86, rsError: 42 },
    { rect: false, data: 114, ec: 48, mw: 18, mh: 18, hor: 2, ver: 2, blocks: 1, rsData: 114, rsError: 48 },
    { rect: false, data: 144, ec: 56, mw: 20, mh: 20, hor: 2, ver: 2, blocks: 1, rsData: 144, rsError: 56 },
    { rect: false, data: 174, ec: 68, mw: 22, mh: 22, hor: 2, ver: 2, blocks: 1, rsData: 174, rsError: 68 },
    { rect: false, data: 204, ec: 84, mw: 24, mh: 24, hor: 2, ver: 2, blocks: 2, rsData: 102, rsError: 42 },
    { rect: false, data: 280, ec: 112, mw: 14, mh: 14, hor: 4, ver: 4, blocks: 2, rsData: 140, rsError: 56 },
    { rect: false, data: 368, ec: 144, mw: 16, mh: 16, hor: 4, ver: 4, blocks: 4, rsData: 92, rsError: 36 },
    { rect: false, data: 456, ec: 192, mw: 18, mh: 18, hor: 4, ver: 4, blocks: 4, rsData: 114, rsError: 48 },
    { rect: false, data: 576, ec: 224, mw: 20, mh: 20, hor: 4, ver: 4, blocks: 4, rsData: 144, rsError: 56 },
    { rect: false, data: 696, ec: 272, mw: 22, mh: 22, hor: 4, ver: 4, blocks: 4, rsData: 174, rsError: 68 },
    { rect: false, data: 816, ec: 336, mw: 24, mh: 24, hor: 4, ver: 4, blocks: 6, rsData: 136, rsError: 56 },
    { rect: false, data: 1050, ec: 408, mw: 18, mh: 18, hor: 6, ver: 6, blocks: 6, rsData: 175, rsError: 68 },
    { rect: false, data: 1304, ec: 496, mw: 20, mh: 20, hor: 6, ver: 6, blocks: 8, rsData: 163, rsError: 62 },
    { rect: false, data: 1558, ec: 620, mw: 22, mh: 22, hor: 6, ver: 6, blocks: 10,
      rsData: 0, rsError: 62, dataSizes: [156, 155] }
  ];

  var MAX_DATA_CODEWORDS = SYMBOLS[SYMBOLS.length - 1].data;

  function symWidth(s) { return s.mw * s.hor + 2 * s.hor; }
  function symHeight(s) { return s.mh * s.ver + 2 * s.ver; }
  function dataWidth(s) { return s.mw * s.hor; }
  function dataHeight(s) { return s.mh * s.ver; }

  /** 第 block 個（0 基）交錯區塊的資料碼字數。 */
  function blockDataLength(s, block) {
    if (s.dataSizes) return block < 8 ? s.dataSizes[0] : s.dataSizes[1];
    return s.rsData;
  }

  /**
   * 是否只使用正方形符號。
   *
   * ISO/IEC 16022 允許長方形符號（18×8、32×8、26×12、36×12、36×16、48×16），
   * 而且在「最小可容納」的規則下，某些資料量確實會選到長方形。
   * 但本工具的介面把二維條碼的輸出框固定成正方形（預設 300 × 300，
   * 與 QR Code 一致），長方形符號放進正方形框會被垂直或水平拉伸 2～4 倍，
   * 模組不再是正方形 —— 那樣的符號掃描器讀不出來。
   *
   * 因此這裡強制只挑正方形符號：與 QR Code 的行為一致、輸出框永遠剛好，
   * 也與 bwip-js 的 datamatrix 預設（只出正方形）相同。
   * 若日後要支援長方形，把它改成 false，並讓 computeLayout 保持長寬比
   * （比照 pdf417.js 的作法）即可。
   */
  var SQUARE_ONLY = true;

  /** 取得最小可容納 len 個資料碼字的符號；找不到代表內容過長。 */
  function lookupSymbol(len) {
    for (var i = 0; i < SYMBOLS.length; i++) {
      if (SQUARE_ONLY && SYMBOLS[i].rect) continue;
      if (len <= SYMBOLS[i].data) return SYMBOLS[i];
    }
    return null;
  }

  function tooLongError() {
    var err = new Error('內容過長，超出 Data Matrix 可容納的容量');
    err.dataMatrixTooLong = true;
    return err;
  }

  /* ------------------------------------------------------------
     高階編碼（ISO/IEC 16022 模式切換）
     ------------------------------------------------------------ */

  var PAD = 129;
  var LATCH_TO_C40 = 230;
  var LATCH_TO_BASE256 = 231;
  var UPPER_SHIFT = 235;
  var LATCH_TO_ANSIX12 = 238;
  var LATCH_TO_TEXT = 239;
  var LATCH_TO_EDIFACT = 240;
  var UNLATCH = 254;

  var ASCII_ENC = 0;
  var C40_ENC = 1;
  var TEXT_ENC = 2;
  var X12_ENC = 3;
  var EDIFACT_ENC = 4;
  var BASE256_ENC = 5;

  /** 把字串轉成 UTF-8 位元組陣列（支援中文與 Emoji 的代理對）。 */
  function utf8Bytes(str) {
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c >= 0xD800 && c <= 0xDBFF && i + 1 < str.length) {
        var c2 = str.charCodeAt(i + 1);
        if (c2 >= 0xDC00 && c2 <= 0xDFFF) {
          c = 0x10000 + ((c - 0xD800) << 10) + (c2 - 0xDC00);
          i++;
        }
      }
      if (c < 0x80) {
        out.push(c);
      } else if (c < 0x800) {
        out.push(0xC0 | (c >> 6), 0x80 | (c & 63));
      } else if (c < 0x10000) {
        out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      } else {
        out.push(0xF0 | (c >> 18), 0x80 | ((c >> 12) & 63),
                 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      }
    }
    return out;
  }

  /** Base256 的 255-state 隨機化。 */
  function randomize255State(ch, pos) {
    var pseudo = ((149 * pos) % 255) + 1;
    var t = ch + pseudo;
    return t <= 255 ? t : t - 256;
  }

  /** 填補用的 253-state 隨機化。 */
  function randomize253State(pos) {
    var pseudo = ((149 * pos) % 253) + 1;
    var t = PAD + pseudo;
    return t <= 254 ? t : t - 254;
  }

  /* ---- 字元分類（msg 為位元組陣列，每個元素 0..255） ---- */

  function isDigit(c) { return c >= 48 && c <= 57; }
  function isExtendedASCII(c) { return c >= 128 && c <= 255; }
  function isNativeC40(c) { return c === 32 || (c >= 48 && c <= 57) || (c >= 65 && c <= 90); }
  function isNativeText(c) { return c === 32 || (c >= 48 && c <= 57) || (c >= 97 && c <= 122); }
  function isX12TermSep(c) { return c === 13 || c === 42 || c === 62; }
  function isNativeX12(c) {
    return isX12TermSep(c) || c === 32 || (c >= 48 && c <= 57) || (c >= 65 && c <= 90);
  }
  function isNativeEDIFACT(c) { return c >= 32 && c <= 94; }

  function determineConsecutiveDigitCount(msg, startpos) {
    var idx = startpos;
    while (idx < msg.length && isDigit(msg[idx])) idx++;
    return idx - startpos;
  }

  /* ---- 編碼過程的共用狀態 ---- */

  function Context(msg) {
    this.msg = msg;
    this.pos = 0;
    this.codewords = [];
    this.newEncoding = -1;
    this.symbolInfo = null;
  }

  Context.prototype.hasMoreCharacters = function () {
    return this.pos < this.msg.length;
  };

  Context.prototype.remainingCharacters = function () {
    return this.msg.length - this.pos;
  };

  Context.prototype.writeCodeword = function (cw) {
    this.codewords.push(cw & 255);
  };

  Context.prototype.writeCodewords = function (list) {
    for (var i = 0; i < list.length; i++) this.codewords.push(list[i] & 255);
  };

  Context.prototype.signalEncoderChange = function (mode) {
    this.newEncoding = mode;
  };

  Context.prototype.resetEncoderSignal = function () {
    this.newEncoding = -1;
  };

  Context.prototype.updateSymbolInfo = function (len) {
    if (len == null) len = this.codewords.length;
    if (!this.symbolInfo || len > this.symbolInfo.data) {
      var sym = lookupSymbol(len);
      if (!sym) throw tooLongError();
      this.symbolInfo = sym;
    }
  };

  function minOf5(a, b, c, d, e) { return Math.min(Math.min(a, b), Math.min(Math.min(c, d), e)); }
  function minOf4(a, b, c, d) { return Math.min(Math.min(a, b), Math.min(c, d)); }

  /* ---- 模式選擇的向前評估（ISO 16022 Annex P 的做法） ---- */

  // 成本累計使用單精度浮點：ISO 16022 Annex P 以「實數成本」比較，並未規定進位方式，
  // 而 ZXing 是「先向上取整再比較」、BWIPP／bwip-js 是「單精度累計後直接比較」。
  // 這裡採用後者（與最廣泛部署的參考實作一致），以讓模式選擇與市面上的條碼一致。
  var fround = (typeof Math.fround === 'function')
    ? Math.fround
    : function (x) { return x; };

  function findMinimums(charCounts, intCharCounts, mins) {
    var min = Infinity;
    for (var i = 0; i < 6; i++) {
      var current = intCharCounts[i] = Math.ceil(charCounts[i]);
      if (min > current) {
        min = current;
        for (var j = 0; j < 6; j++) mins[j] = 0;
      }
      if (min === current) mins[i]++;
    }
    return min;
  }

  function lookAheadTest(msg, startpos, currentMode) {
    var newMode = lookAheadTestIntern(msg, startpos, currentMode);

    // 若目前就在 X12／EDIFACT，必須確認接下來幾個字元仍是原生字元，否則退回 ASCII。
    if (currentMode === X12_ENC && newMode === X12_ENC) {
      var endpos = Math.min(startpos + 3, msg.length);
      for (var i = startpos; i < endpos; i++) {
        if (!isNativeX12(msg[i])) return ASCII_ENC;
      }
    } else if (currentMode === EDIFACT_ENC && newMode === EDIFACT_ENC) {
      var endpos2 = Math.min(startpos + 4, msg.length);
      for (var k = startpos; k < endpos2; k++) {
        if (!isNativeEDIFACT(msg[k])) return ASCII_ENC;
      }
    }
    return newMode;
  }

  function lookAheadTestIntern(msg, startpos, currentMode) {
    if (startpos >= msg.length) return currentMode;

    var charCounts;
    if (currentMode === ASCII_ENC) {
      charCounts = [0, 1, 1, 1, 1, 1.25];
    } else {
      charCounts = [1, 2, 2, 2, 2, 2.25];
      charCounts[currentMode] = 0;
    }

    var charsProcessed = 0;
    var mins = [0, 0, 0, 0, 0, 0];
    var intCharCounts = [0, 0, 0, 0, 0, 0];

    for (;;) {
      if ((startpos + charsProcessed) === msg.length) {
        for (var z = 0; z < 6; z++) { mins[z] = 0; intCharCounts[z] = 0; }
        var min = findMinimums(charCounts, intCharCounts, mins);
        var minCount = 0;
        for (var n = 0; n < 6; n++) minCount += mins[n];

        if (intCharCounts[ASCII_ENC] === min) return ASCII_ENC;
        if (minCount === 1) {
          if (mins[BASE256_ENC] > 0) return BASE256_ENC;
          if (mins[EDIFACT_ENC] > 0) return EDIFACT_ENC;
          if (mins[TEXT_ENC] > 0) return TEXT_ENC;
          if (mins[X12_ENC] > 0) return X12_ENC;
        }
        return C40_ENC;
      }

      var c = msg[startpos + charsProcessed];
      charsProcessed++;

      if (isDigit(c)) {
        charCounts[ASCII_ENC] = fround(charCounts[ASCII_ENC] + 0.5);
      } else if (isExtendedASCII(c)) {
        charCounts[ASCII_ENC] = fround(Math.ceil(charCounts[ASCII_ENC]) + 2);
      } else {
        charCounts[ASCII_ENC] = fround(Math.ceil(charCounts[ASCII_ENC]) + 1);
      }

      if (isNativeC40(c)) {
        charCounts[C40_ENC] = fround(charCounts[C40_ENC] + 2 / 3);
      } else if (isExtendedASCII(c)) {
        charCounts[C40_ENC] = fround(charCounts[C40_ENC] + 8 / 3);
      } else {
        charCounts[C40_ENC] = fround(charCounts[C40_ENC] + 4 / 3);
      }

      if (isNativeText(c)) {
        charCounts[TEXT_ENC] = fround(charCounts[TEXT_ENC] + 2 / 3);
      } else if (isExtendedASCII(c)) {
        charCounts[TEXT_ENC] = fround(charCounts[TEXT_ENC] + 8 / 3);
      } else {
        charCounts[TEXT_ENC] = fround(charCounts[TEXT_ENC] + 4 / 3);
      }

      if (isNativeX12(c)) {
        charCounts[X12_ENC] = fround(charCounts[X12_ENC] + 2 / 3);
      } else if (isExtendedASCII(c)) {
        charCounts[X12_ENC] = fround(charCounts[X12_ENC] + 13 / 3);
      } else {
        charCounts[X12_ENC] = fround(charCounts[X12_ENC] + 10 / 3);
      }

      if (isNativeEDIFACT(c)) {
        charCounts[EDIFACT_ENC] = fround(charCounts[EDIFACT_ENC] + 3 / 4);
      } else if (isExtendedASCII(c)) {
        charCounts[EDIFACT_ENC] = fround(charCounts[EDIFACT_ENC] + 17 / 4);
      } else {
        charCounts[EDIFACT_ENC] = fround(charCounts[EDIFACT_ENC] + 13 / 4);
      }

      // isSpecialB256 在 ISO 16022 中只關係到 FNC1／巨集，本實作不使用。
      charCounts[BASE256_ENC] = fround(charCounts[BASE256_ENC] + 1);

      if (charsProcessed >= 4) {
        // 以累計成本直接比較（+1 代表切換模式本身要多付一個碼字）。
        if (charCounts[ASCII_ENC] + 1 <= minOf5(charCounts[BASE256_ENC],
              charCounts[C40_ENC], charCounts[TEXT_ENC],
              charCounts[X12_ENC], charCounts[EDIFACT_ENC])) {
          return ASCII_ENC;
        }
        if (charCounts[BASE256_ENC] + 1 <= charCounts[ASCII_ENC] ||
            charCounts[BASE256_ENC] + 1 < minOf4(charCounts[C40_ENC],
              charCounts[TEXT_ENC], charCounts[X12_ENC], charCounts[EDIFACT_ENC])) {
          return BASE256_ENC;
        }
        if (charCounts[EDIFACT_ENC] + 1 < minOf5(charCounts[BASE256_ENC],
              charCounts[C40_ENC], charCounts[TEXT_ENC],
              charCounts[X12_ENC], charCounts[ASCII_ENC])) {
          return EDIFACT_ENC;
        }
        if (charCounts[TEXT_ENC] + 1 < minOf5(charCounts[BASE256_ENC],
              charCounts[C40_ENC], charCounts[EDIFACT_ENC],
              charCounts[X12_ENC], charCounts[ASCII_ENC])) {
          return TEXT_ENC;
        }
        if (charCounts[X12_ENC] + 1 < minOf5(charCounts[BASE256_ENC],
              charCounts[C40_ENC], charCounts[EDIFACT_ENC],
              charCounts[TEXT_ENC], charCounts[ASCII_ENC])) {
          return X12_ENC;
        }
        if (charCounts[C40_ENC] + 1 < minOf4(charCounts[ASCII_ENC],
              charCounts[TEXT_ENC], charCounts[EDIFACT_ENC],
              charCounts[BASE256_ENC])) {
          if (charCounts[C40_ENC] < charCounts[X12_ENC]) return C40_ENC;
          if (charCounts[C40_ENC] === charCounts[X12_ENC]) {
            var p = startpos + charsProcessed + 1;
            while (p < msg.length) {
              var tc = msg[p];
              if (isX12TermSep(tc)) return X12_ENC;
              if (!isNativeX12(tc)) break;
              p++;
            }
            return C40_ENC;
          }
        }
      }
    }
  }

  /* ---- ASCII ---- */

  function encodeASCII(ctx) {
    var n = determineConsecutiveDigitCount(ctx.msg, ctx.pos);
    if (n >= 2) {
      var num = (ctx.msg[ctx.pos] - 48) * 10 + (ctx.msg[ctx.pos + 1] - 48);
      ctx.writeCodeword(num + 130);
      ctx.pos += 2;
      return;
    }

    var c = ctx.msg[ctx.pos];
    var newMode = lookAheadTest(ctx.msg, ctx.pos, ASCII_ENC);

    if (newMode !== ASCII_ENC) {
      if (newMode === BASE256_ENC) {
        ctx.writeCodeword(LATCH_TO_BASE256);
        ctx.signalEncoderChange(BASE256_ENC);
        return;
      }
      if (newMode === C40_ENC) {
        ctx.writeCodeword(LATCH_TO_C40);
        ctx.signalEncoderChange(C40_ENC);
        return;
      }
      if (newMode === X12_ENC) {
        ctx.writeCodeword(LATCH_TO_ANSIX12);
        ctx.signalEncoderChange(X12_ENC);
      } else if (newMode === TEXT_ENC) {
        ctx.writeCodeword(LATCH_TO_TEXT);
        ctx.signalEncoderChange(TEXT_ENC);
      } else if (newMode === EDIFACT_ENC) {
        ctx.writeCodeword(LATCH_TO_EDIFACT);
        ctx.signalEncoderChange(EDIFACT_ENC);
      } else {
        throw new Error('Data Matrix 內部編碼模式錯誤：' + newMode);
      }
    } else if (isExtendedASCII(c)) {
      ctx.writeCodeword(UPPER_SHIFT);
      ctx.writeCodeword(c - 128 + 1);
      ctx.pos++;
    } else {
      ctx.writeCodeword(c + 1);
      ctx.pos++;
    }
  }

  /* ---- C40 / Text 共用骨架 ---- */

  /**
   * 將三個 C40/Text 值（各 0..39）壓成兩個碼字。
   * ISO/IEC 16022 的公式：v = c1×1600 + c2×40 + c3 + 1，再拆成 v 的高位元組與低位元組。
   */
  function ctxEncodeToCodewords(vals) {
    var len = vals.length;
    if (len === 0) throw new Error('Data Matrix 內部編碼錯誤：三連組為空');
    var c1 = vals[0];
    var c2 = len >= 2 ? vals[1] : 0;
    var c3 = len >= 3 ? vals[2] : 0;
    var v = c1 * 1600 + c2 * 40 + c3 + 1;
    return [(v >> 8) & 255, v & 255];
  }

  function ctxWriteNextTriplet(ctx, buffer) {
    ctx.writeCodewords(ctxEncodeToCodewords(buffer));
    buffer.splice(0, 3);
  }

  function encodeC40Char(c, sb) {
    if (c === 32) { sb.push(3); return 1; }
    if (c >= 48 && c <= 57) { sb.push(c - 48 + 4); return 1; }
    if (c >= 65 && c <= 90) { sb.push(c - 65 + 14); return 1; }
    if (c < 32) { sb.push(0); sb.push(c); return 2; }
    if (c <= 47) { sb.push(1); sb.push(c - 33); return 2; }
    if (c <= 64) { sb.push(1); sb.push(c - 58 + 15); return 2; }
    if (c <= 95) { sb.push(1); sb.push(c - 91 + 22); return 2; }
    if (c <= 127) { sb.push(2); sb.push(c - 96); return 2; }
    // 擴充 ASCII：Shift 2 之後接 Upper Shift（值 30），再依一般規則編碼 c - 128
    sb.push(1);
    sb.push(30);
    return 2 + encodeC40Char(c - 128, sb);
  }

  function encodeTextChar(c, sb) {
    if (c === 32) { sb.push(3); return 1; }
    if (c >= 48 && c <= 57) { sb.push(c - 48 + 4); return 1; }
    if (c >= 97 && c <= 122) { sb.push(c - 97 + 14); return 1; }
    if (c < 32) { sb.push(0); sb.push(c); return 2; }
    if (c <= 47) { sb.push(1); sb.push(c - 33); return 2; }
    if (c <= 64) { sb.push(1); sb.push(c - 58 + 15); return 2; }
    if (c >= 91 && c <= 95) { sb.push(1); sb.push(c - 91 + 22); return 2; }
    if (c === 96) { sb.push(2); sb.push(0); return 2; }
    if (c <= 90) { sb.push(2); sb.push(c - 65 + 1); return 2; }
    if (c <= 127) { sb.push(2); sb.push(c - 123 + 27); return 2; }
    // 擴充 ASCII：同 C40，改走 Text 的編碼規則
    sb.push(1);
    sb.push(30);
    return 2 + encodeTextChar(c - 128, sb);
  }

  function ctxBacktrackOneCharacter(ctx, buffer, encodeChar, lastCharSize) {
    var count = buffer.length;
    buffer.length = count - lastCharSize;
    ctx.pos--;
    ctx.symbolInfo = null;   // 符號可能因此變小，重新查表
    return encodeChar(ctx.msg[ctx.pos], []);
  }

  function ctxHandleEOD(ctx, buffer) {
    var unwritten = Math.floor(buffer.length / 3) * 2;
    var rest = buffer.length % 3;

    var curCodewordCount = ctx.codewords.length + unwritten;
    ctx.updateSymbolInfo(curCodewordCount);
    var available = ctx.symbolInfo.data - curCodewordCount;

    if (rest === 2) {
      buffer.push(0);   // Shift 1
      while (buffer.length >= 3) ctxWriteNextTriplet(ctx, buffer);
      if (ctx.hasMoreCharacters()) ctx.writeCodeword(UNLATCH);
    } else if (available === 1 && rest === 1) {
      while (buffer.length >= 3) ctxWriteNextTriplet(ctx, buffer);
      if (ctx.hasMoreCharacters()) ctx.writeCodeword(UNLATCH);
      // 否則不需要 unlatch
      ctx.pos--;
    } else if (rest === 0) {
      while (buffer.length >= 3) ctxWriteNextTriplet(ctx, buffer);
      if (available > 0 || ctx.hasMoreCharacters()) ctx.writeCodeword(UNLATCH);
    } else {
      throw new Error('Data Matrix 內部編碼錯誤：C40/Text EOD 狀態不合法');
    }
    ctx.signalEncoderChange(ASCII_ENC);
  }

  function encodeC40Like(ctx, mode, encodeChar) {
    var buffer = [];
    while (ctx.hasMoreCharacters()) {
      var c = ctx.msg[ctx.pos];
      ctx.pos++;

      var lastCharSize = encodeChar(c, buffer);
      var unwritten = Math.floor(buffer.length / 3) * 2;
      var curCodewordCount = ctx.codewords.length + unwritten;
      ctx.updateSymbolInfo(curCodewordCount);
      var available = ctx.symbolInfo.data - curCodewordCount;

      if (!ctx.hasMoreCharacters()) {
        // 避免最後一個三連組只帶一個 6-bit 值
        if ((buffer.length % 3) === 2 && available !== 2) {
          lastCharSize = ctxBacktrackOneCharacter(ctx, buffer, encodeChar, lastCharSize);
        }
        while ((buffer.length % 3) === 1 && (lastCharSize > 3 || available !== 1)) {
          lastCharSize = ctxBacktrackOneCharacter(ctx, buffer, encodeChar, lastCharSize);
        }
        break;
      }

      if ((buffer.length % 3) === 0) {
        var newMode = lookAheadTest(ctx.msg, ctx.pos, mode);
        if (newMode !== mode) {
          ctx.signalEncoderChange(ASCII_ENC);   // 交回 ASCII，由它負責切換模式
          break;
        }
      }
    }
    ctxHandleEOD(ctx, buffer);
  }

  /* ---- ANSI X12 ---- */

  function encodeX12Char(c, sb) {
    if (c === 13) { sb.push(0); return 1; }
    if (c === 42) { sb.push(1); return 1; }
    if (c === 62) { sb.push(2); return 1; }
    if (c === 32) { sb.push(3); return 1; }
    if (c >= 48 && c <= 57) { sb.push(c - 48 + 4); return 1; }
    if (c >= 65 && c <= 90) { sb.push(c - 65 + 14); return 1; }
    throw new Error('Data Matrix 內部編碼錯誤：X12 不允許的字元');
  }

  function encodeX12(ctx) {
    var buffer = [];
    while (ctx.hasMoreCharacters()) {
      var c = ctx.msg[ctx.pos];
      ctx.pos++;
      encodeX12Char(c, buffer);

      if ((buffer.length % 3) === 0) {
        ctxWriteNextTriplet(ctx, buffer);
        var newMode = lookAheadTest(ctx.msg, ctx.pos, X12_ENC);
        if (newMode !== X12_ENC) {
          ctx.signalEncoderChange(ASCII_ENC);
          break;
        }
      }
    }

    // X12 的 EOD 處理：不完整的值交回 ASCII 重新編碼
    ctx.updateSymbolInfo();
    var available = ctx.symbolInfo.data - ctx.codewords.length;
    var count = buffer.length;
    ctx.pos -= count;
    if (ctx.remainingCharacters() > 1 || available > 1 ||
        ctx.remainingCharacters() !== available) {
      ctx.writeCodeword(UNLATCH);
    }
    if (ctx.newEncoding < 0) ctx.signalEncoderChange(ASCII_ENC);
  }

  /* ---- EDIFACT ---- */

  function encodeEDIFACTChar(c, sb) {
    if (c >= 32 && c <= 63) {
      sb.push(c);
    } else if (c >= 64 && c <= 94) {
      sb.push(c - 64);
    } else {
      throw new Error('Data Matrix 內部編碼錯誤：EDIFACT 不允許的字元');
    }
  }

  /** 將 EDIFACT 的 6-bit 值壓成碼字：4 個值 → 3 碼字、3 個值 → 3 碼字、2 個 → 2 碼字。 */
  function edifactEncodeToCodewords(vals) {
    var len = vals.length;
    if (len === 0) throw new Error('Data Matrix 內部編碼錯誤：EDIFACT 緩衝區為空');
    var c1 = vals[0];
    var c2 = len >= 2 ? vals[1] : 0;
    var c3 = len >= 3 ? vals[2] : 0;
    var c4 = len >= 4 ? vals[3] : 0;
    var v = (c1 << 18) + (c2 << 12) + (c3 << 6) + c4;
    var out = [(v >> 16) & 255];
    if (len >= 2) out.push((v >> 8) & 255);
    if (len >= 3) out.push(v & 255);
    return out;
  }

  function edifactHandleEOD(ctx, buffer) {
    var count = buffer.length;
    if (count === 0) {
      ctx.signalEncoderChange(ASCII_ENC);
      return;
    }

    if (count === 1) {
      // 緩衝區裡只有 unlatch：若剩餘資料放得下，就不需要真的寫出 unlatch
      ctx.updateSymbolInfo();
      var available = ctx.symbolInfo.data - ctx.codewords.length;
      var remaining = ctx.remainingCharacters();
      if (remaining > available) {
        ctx.updateSymbolInfo(ctx.codewords.length + 1);
        available = ctx.symbolInfo.data - ctx.codewords.length;
      }
      if (remaining <= available && available <= 2) {
        ctx.signalEncoderChange(ASCII_ENC);
        return;
      }
    }

    if (count > 4) throw new Error('Data Matrix 內部編碼錯誤：EDIFACT 緩衝區過長');

    var restChars = count - 1;
    var encoded = edifactEncodeToCodewords(buffer);
    var endOfSymbolReached = !ctx.hasMoreCharacters();
    var restInAscii = endOfSymbolReached && restChars <= 2;

    if (restChars <= 2) {
      ctx.updateSymbolInfo(ctx.codewords.length + restChars);
      var avail2 = ctx.symbolInfo.data - ctx.codewords.length;
      if (avail2 >= 3) {
        restInAscii = false;
        ctx.updateSymbolInfo(ctx.codewords.length + encoded.length);
      }
    }

    if (restInAscii) {
      ctx.symbolInfo = null;
      ctx.pos -= restChars;
    } else {
      ctx.writeCodewords(encoded);
    }
    ctx.signalEncoderChange(ASCII_ENC);
  }

  function encodeEDIFACT(ctx) {
    var buffer = [];
    while (ctx.hasMoreCharacters()) {
      var c = ctx.msg[ctx.pos];
      encodeEDIFACTChar(c, buffer);
      ctx.pos++;

      if (buffer.length >= 4) {
        ctx.writeCodewords(edifactEncodeToCodewords(buffer));
        buffer.splice(0, 4);

        var newMode = lookAheadTest(ctx.msg, ctx.pos, EDIFACT_ENC);
        if (newMode !== EDIFACT_ENC) {
          ctx.signalEncoderChange(ASCII_ENC);
          break;
        }
      }
    }
    buffer.push(31);   // unlatch
    edifactHandleEOD(ctx, buffer);
  }

  /* ---- Base256 ---- */

  function encodeBase256(ctx) {
    var buffer = [0];   // 先預留長度欄位
    while (ctx.hasMoreCharacters()) {
      var c = ctx.msg[ctx.pos];
      buffer.push(c);
      ctx.pos++;

      var newMode = lookAheadTest(ctx.msg, ctx.pos, BASE256_ENC);
      if (newMode !== BASE256_ENC) {
        ctx.signalEncoderChange(ASCII_ENC);   // 交回 ASCII 處理後續切換
        break;
      }
    }

    var dataCount = buffer.length - 1;
    var currentSize = ctx.codewords.length + dataCount + 1;
    ctx.updateSymbolInfo(currentSize);
    var mustPad = (ctx.symbolInfo.data - currentSize) > 0;

    if (ctx.hasMoreCharacters() || mustPad) {
      if (dataCount <= 249) {
        buffer[0] = dataCount;
      } else if (dataCount <= 1555) {
        buffer[0] = Math.floor(dataCount / 250) + 249;
        buffer.splice(1, 0, dataCount % 250);
      } else {
        throw tooLongError();
      }
    }

    for (var i = 0; i < buffer.length; i++) {
      ctx.writeCodeword(randomize255State(buffer[i], ctx.codewords.length + 1));
    }
  }

  /* ---- 主流程 ---- */

  function encodeHighLevel(msg) {
    var ctx = new Context(msg);
    var encodingMode = ASCII_ENC;

    while (ctx.hasMoreCharacters()) {
      if (encodingMode === ASCII_ENC) {
        encodeASCII(ctx);
      } else if (encodingMode === C40_ENC) {
        encodeC40Like(ctx, C40_ENC, encodeC40Char);
      } else if (encodingMode === TEXT_ENC) {
        encodeC40Like(ctx, TEXT_ENC, encodeTextChar);
      } else if (encodingMode === X12_ENC) {
        encodeX12(ctx);
      } else if (encodingMode === EDIFACT_ENC) {
        encodeEDIFACT(ctx);
      } else if (encodingMode === BASE256_ENC) {
        encodeBase256(ctx);
      } else {
        throw new Error('Data Matrix 內部編碼模式錯誤：' + encodingMode);
      }

      if (ctx.newEncoding >= 0) {
        encodingMode = ctx.newEncoding;
        ctx.resetEncoderSignal();
      }
    }

    var len = ctx.codewords.length;
    ctx.updateSymbolInfo(len);
    var capacity = ctx.symbolInfo.data;

    if (len < capacity && encodingMode !== ASCII_ENC &&
        encodingMode !== BASE256_ENC && encodingMode !== EDIFACT_ENC) {
      ctx.writeCodeword(UNLATCH);
    }

    if (ctx.codewords.length < capacity) ctx.writeCodeword(PAD);
    while (ctx.codewords.length < capacity) {
      ctx.codewords.push(randomize253State(ctx.codewords.length + 1));
    }

    return { codewords: ctx.codewords, symbol: ctx.symbolInfo };
  }

  /**
   * 備援編碼器：只使用 ASCII 與 Base256，邏輯單純、一定合法。
   * 僅在高階編碼器遇到未預期的內部錯誤時使用，確保仍能產生可解碼的符號。
   */
  function appendBase256Segment(cws, segment) {
    var dataCount = segment.length;
    var all = [];
    if (dataCount <= 249) {
      all.push(dataCount);
    } else {
      all.push(Math.floor(dataCount / 250) + 249);
      all.push(dataCount % 250);
    }
    for (var i = 0; i < segment.length; i++) all.push(segment[i]);
    for (var k = 0; k < all.length; k++) {
      cws.push(randomize255State(all[k], cws.length + 1));
    }
  }

  function encodeFallback(msg) {
    var cws = [];
    var i = 0;
    while (i < msg.length) {
      var c = msg[i];
      if (c >= 128) {
        var segment = [];
        while (i < msg.length && msg[i] >= 128) {
          segment.push(msg[i]);
          i++;
        }
        cws.push(LATCH_TO_BASE256);
        appendBase256Segment(cws, segment);
        continue;
      }
      if (isDigit(c) && i + 1 < msg.length && isDigit(msg[i + 1])) {
        cws.push((c - 48) * 10 + (msg[i + 1] - 48) + 130);
        i += 2;
      } else {
        cws.push(c + 1);
        i++;
      }
    }

    var sym = lookupSymbol(cws.length);
    if (!sym) throw tooLongError();
    var capacity = sym.data;

    if (cws.length < capacity) cws.push(PAD);
    while (cws.length < capacity) cws.push(randomize253State(cws.length + 1));

    return { codewords: cws, symbol: sym };
  }

  /* ------------------------------------------------------------
     錯誤更正與交錯
     ------------------------------------------------------------ */

  function addErrorCorrection(cws, sym) {
    var out = [];
    var i;
    for (i = 0; i < sym.data; i++) out.push(cws[i]);
    for (i = 0; i < sym.ec; i++) out.push(0);

    if (sym.blocks === 1) {
      var ecc = rsEncode(cws, sym.ec);
      for (i = 0; i < sym.ec; i++) out[sym.data + i] = ecc[i];
      return out;
    }

    var dataLen, ecLen;
    for (var block = 0; block < sym.blocks; block++) {
      dataLen = blockDataLength(sym, block);
      ecLen = sym.rsError;

      var data = [];
      for (var d = block; d < sym.data; d += sym.blocks) data.push(cws[d]);
      if (data.length !== dataLen) {
        throw new Error('Data Matrix 內部錯誤：交錯區塊長度不符');
      }

      var blockEcc = rsEncode(data, ecLen);
      // 糾錯碼字在交錯串流中的位置：ISO/IEC 16022 Annex G.2 由第 1 個區塊開始。
      // （BWIPP／Zint 等實作在 144×144 會把短區塊排到最前面，即 ecSlot 改為
      //   (block + 8) % sym.blocks；本檔採 ISO 的順序。）
      var ecSlot = block;
      var p = 0;
      for (var e = ecSlot; e < ecLen * sym.blocks; e += sym.blocks) {
        out[sym.data + e] = blockEcc[p++];
      }
    }
    return out;
  }

  /* ------------------------------------------------------------
     模組放置（ISO/IEC 16022 Annex F）
     ------------------------------------------------------------ */

  /**
   * 將碼字位元放到 symbolData 寬 × symbolData 高的資料格上。
   * @returns {{bits: number[], cols: number, rows: number, getBit: function}}
   */
  function placeCodewords(cws, cols, rows) {
    var bits = [];
    var t;
    for (t = 0; t < cols * rows; t++) bits.push(-1);

    function getBit(col, row) { return bits[row * cols + col] === 1; }
    function setBit(col, row, v) { bits[row * cols + col] = v ? 1 : 0; }
    function noBit(col, row) { return bits[row * cols + col] < 0; }

    function placeModule(row, col, pos, bit) {
      if (row < 0) {
        row += rows;
        col += 4 - ((rows + 4) % 8);
      }
      if (col < 0) {
        col += cols;
        row += 4 - ((cols + 4) % 8);
      }
      var v = cws[pos] & (1 << (8 - bit));
      setBit(col, row, v !== 0);
    }

    // utah：一個符號字元的 8 個位元
    function utah(row, col, pos) {
      placeModule(row - 2, col - 2, pos, 1);
      placeModule(row - 2, col - 1, pos, 2);
      placeModule(row - 1, col - 2, pos, 3);
      placeModule(row - 1, col - 1, pos, 4);
      placeModule(row - 1, col, pos, 5);
      placeModule(row, col - 2, pos, 6);
      placeModule(row, col - 1, pos, 7);
      placeModule(row, col, pos, 8);
    }

    function corner1(pos) {
      placeModule(rows - 1, 0, pos, 1);
      placeModule(rows - 1, 1, pos, 2);
      placeModule(rows - 1, 2, pos, 3);
      placeModule(0, cols - 2, pos, 4);
      placeModule(0, cols - 1, pos, 5);
      placeModule(1, cols - 1, pos, 6);
      placeModule(2, cols - 1, pos, 7);
      placeModule(3, cols - 1, pos, 8);
    }

    function corner2(pos) {
      placeModule(rows - 3, 0, pos, 1);
      placeModule(rows - 2, 0, pos, 2);
      placeModule(rows - 1, 0, pos, 3);
      placeModule(0, cols - 4, pos, 4);
      placeModule(0, cols - 3, pos, 5);
      placeModule(0, cols - 2, pos, 6);
      placeModule(0, cols - 1, pos, 7);
      placeModule(1, cols - 1, pos, 8);
    }

    function corner3(pos) {
      placeModule(rows - 3, 0, pos, 1);
      placeModule(rows - 2, 0, pos, 2);
      placeModule(rows - 1, 0, pos, 3);
      placeModule(0, cols - 2, pos, 4);
      placeModule(0, cols - 1, pos, 5);
      placeModule(1, cols - 1, pos, 6);
      placeModule(2, cols - 1, pos, 7);
      placeModule(3, cols - 1, pos, 8);
    }

    function corner4(pos) {
      placeModule(rows - 1, 0, pos, 1);
      placeModule(rows - 1, cols - 1, pos, 2);
      placeModule(0, cols - 3, pos, 3);
      placeModule(0, cols - 2, pos, 4);
      placeModule(0, cols - 1, pos, 5);
      placeModule(1, cols - 3, pos, 6);
      placeModule(1, cols - 2, pos, 7);
      placeModule(1, cols - 1, pos, 8);
    }

    var pos = 0;
    var row = 4;
    var col = 0;

    do {
      if (row === rows && col === 0) corner1(pos++);
      if (row === rows - 2 && col === 0 && (cols % 4) !== 0) corner2(pos++);
      if (row === rows - 2 && col === 0 && (cols % 8) === 4) corner3(pos++);
      if (row === rows + 4 && col === 2 && (cols % 8) === 0) corner4(pos++);

      // 往右上斜向掃描
      do {
        if (row < rows && col >= 0 && noBit(col, row)) utah(row, col, pos++);
        row -= 2;
        col += 2;
      } while (row >= 0 && col < cols);
      row += 1;
      col += 3;

      // 往左下斜向掃描
      do {
        if (row >= 0 && col < cols && noBit(col, row)) utah(row, col, pos++);
        row += 2;
        col -= 2;
      } while (row < rows && col >= 0);
      row += 3;
      col += 1;
    } while (row < rows || col < cols);

    // 右下角若仍未被填滿，補上固定樣式
    if (noBit(cols - 1, rows - 1)) {
      setBit(cols - 1, rows - 1, true);
      setBit(cols - 2, rows - 2, true);
    }

    return { bits: bits, cols: cols, rows: rows, getBit: getBit };
  }

  /**
   * 把資料格加上 L 形尋找圖案與時序圖案，組成完整符號矩陣。
   * @returns {number[][]} rows × cols 的 0/1 矩陣
   */
  function assembleMatrix(placement, sym) {
    var dw = dataWidth(sym);
    var dh = dataHeight(sym);
    var sw = symWidth(sym);
    var sh = symHeight(sym);

    var m = [];
    var x, y;
    for (y = 0; y < sh; y++) {
      var blank = [];
      for (x = 0; x < sw; x++) blank.push(0);
      m.push(blank);
    }

    var my = 0;
    for (y = 0; y < dh; y++) {
      var mx;
      // 每個資料區列的上緣：時序圖案 1010…
      if ((y % sym.mh) === 0) {
        mx = 0;
        for (x = 0; x < sw; x++) {
          m[my][mx] = (x % 2) === 0 ? 1 : 0;
          mx++;
        }
        my++;
      }

      mx = 0;
      for (x = 0; x < dw; x++) {
        // 每個資料區的左緣：全暗
        if ((x % sym.mw) === 0) {
          m[my][mx] = 1;
          mx++;
        }
        m[my][mx] = placement.getBit(x, y) ? 1 : 0;
        mx++;
        // 每個資料區的右緣：時序圖案 1010…
        if ((x % sym.mw) === sym.mw - 1) {
          m[my][mx] = (y % 2) === 0 ? 1 : 0;
          mx++;
        }
      }
      my++;

      // 每個資料區列的下緣：全暗
      if ((y % sym.mh) === sym.mh - 1) {
        mx = 0;
        for (x = 0; x < sw; x++) {
          m[my][mx] = 1;
          mx++;
        }
        my++;
      }
    }

    return m;
  }

  /* ------------------------------------------------------------
     對外：編碼
     ------------------------------------------------------------ */

  /**
   * 將文字編碼為 Data Matrix（自動選擇最小可容納的符號）。
   * @param {string} text
   * @returns {{format:string, cols:number, rows:number, matrix:number[][],
   *            text:string, codewords:number, sizeText:string}}
   */
  function build(text) {
    if (text === '' || text === null || text === undefined) {
      throw new Error('內容為空。');
    }

    var str = String(text);
    var msg = utf8Bytes(str);
    if (msg.length === 0) throw new Error('內容為空。');

    var result;
    try {
      result = encodeHighLevel(msg);
    } catch (err) {
      if (err && err.dataMatrixTooLong) throw err;
      result = encodeFallback(msg);
    }

    var cws = result.codewords;
    if (cws.length > MAX_DATA_CODEWORDS) throw tooLongError();

    var sym = lookupSymbol(cws.length);
    if (!sym) throw tooLongError();
    if (cws.length !== sym.data) {
      // 高階編碼已補齊到容量，理論上必定相等
      if (cws.length < sym.data) {
        cws = cws.slice();
        if (cws.length < sym.data) cws.push(PAD);
        while (cws.length < sym.data) cws.push(randomize253State(cws.length + 1));
      } else {
        throw tooLongError();
      }
    }

    var full = addErrorCorrection(cws, sym);
    var placement = placeCodewords(full, dataWidth(sym), dataHeight(sym));
    var matrix = assembleMatrix(placement, sym);

    var w = symWidth(sym);
    var h = symHeight(sym);

    return {
      format: 'datamatrix',
      cols: w,
      rows: h,
      matrix: matrix,
      text: str,
      codewords: sym.data,
      sizeText: w + ' × ' + h
    };
  }

  /** 該符號在目前尺寸下最小需要多少像素，才能讓每個模組至少 1px。 */
  function minViableSize(symbol) {
    var m = Math.max(symbol.cols, symbol.rows);
    return m + DEFAULT_QUIET_MODULES * 2;
  }

  /* ------------------------------------------------------------
     尺寸運算
     ------------------------------------------------------------ */

  /**
   * 計算繪製幾何（所有數值皆為裝置像素，已含 scale）。
   * @param {object} symbol
   * @param {object} opts {width, height, marginMode, marginPx, marginModules, showText, caption}
   * @param {number} scale
   */
  function computeLayout(symbol, opts, scale) {
    scale = scale || 1;

    var cols = symbol.cols;
    var rows = symbol.rows;

    var W = Math.max(1, Math.round(opts.width * scale));
    var H = Math.max(1, Math.round(opts.height * scale));
    var quiet = (opts.marginModules == null) ? DEFAULT_QUIET_MODULES : opts.marginModules;

    var marginX, marginY;

    if (opts.marginMode === 'modules') {
      // 整體（含靜區）撐滿指定尺寸：總寬 = (模組數 + 2×靜區) × 模組尺寸
      marginX = W * quiet / (cols + 2 * quiet);
      marginY = H * quiet / (rows + 2 * quiet);
    } else {
      var m = Number(opts.marginPx) || 0;
      var maxMargin = Math.min(W, H) / 2 - 1;
      m = Math.max(0, Math.min(m, maxMargin));
      marginX = m;
      marginY = m;
    }

    var unitX = (W - 2 * marginX) / cols;
    var unitY = (H - 2 * marginY) / rows;

    // 將模組邊界對齊整數像素：避免模組之間出現縫隙或模糊。
    var ex = new Array(cols + 1);
    var ey = new Array(rows + 1);
    var i;
    for (i = 0; i <= cols; i++) ex[i] = Math.round(marginX + i * unitX);
    for (i = 0; i <= rows; i++) ey[i] = Math.round(marginY + i * unitY);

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
   * 將 Data Matrix 繪製到 canvas。
   * @param {HTMLCanvasElement} canvas
   * @param {object} symbol 由 build() 取得
   * @param {object} opts
   * @param {number} scale
   */
  function drawToCanvas(canvas, symbol, opts, scale) {
    scale = scale || 1;
    var layout = computeLayout(symbol, opts, scale);
    var matrix = symbol.matrix;
    var rows = symbol.rows;
    var cols = symbol.cols;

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
    for (var r = 0; r < rows; r++) {
      var y0 = layout.ey[r];
      var y1 = layout.ey[r + 1];
      if (y1 <= y0) continue;
      for (var c = 0; c < cols; c++) {
        if (!matrix[r][c]) continue;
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

  function round2(n) {
    return Math.round(n * 100) / 100;
  }

  /** 產生向量 SVG 字串（尺寸等於輸出尺寸，可無限放大）。 */
  function buildSvg(symbol, opts) {
    var layout = computeLayout(symbol, opts, 1);
    var matrix = symbol.matrix;
    var rows = symbol.rows;
    var cols = symbol.cols;
    var bg = opts.bg || '#ffffff';
    var fg = opts.fg || '#000000';

    var path = '';
    for (var r = 0; r < rows; r++) {
      var y0 = layout.ey[r];
      var y1 = layout.ey[r + 1];
      if (y1 <= y0) continue;
      for (var c = 0; c < cols; c++) {
        if (!matrix[r][c]) continue;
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

  global.DataMatrix = {
    build: build,
    minViableSize: minViableSize,
    computeLayout: computeLayout,
    drawToCanvas: drawToCanvas,
    renderCanvas: renderCanvas,
    buildSvg: buildSvg,
    DEFAULT_QUIET_MODULES: DEFAULT_QUIET_MODULES,
    FONT_STACK: FONT_STACK
  };
})(typeof window !== 'undefined' ? window : globalThis);
