/* ============================================================
   zip.js — 最小化的 ZIP 打包器（僅使用 STORE 儲存模式）
   ------------------------------------------------------------
   PNG／JPG 本身已是壓縮資料，因此不再壓縮可省下大量程式碼與時間。
   產出的 ZIP 符合 PKZIP 規格，Windows / macOS / Linux 皆可直接解壓。
   ============================================================ */
(function (global) {
  'use strict';

  var CRC_TABLE = (function () {
    var table = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) {
        c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      }
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    }
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function dosDateTime(date) {
    var time = ((date.getHours() & 0x1F) << 11) |
               ((date.getMinutes() & 0x3F) << 5) |
               ((date.getSeconds() / 2) & 0x1F);
    var day = (((date.getFullYear() - 1980) & 0x7F) << 9) |
              (((date.getMonth() + 1) & 0x0F) << 5) |
              (date.getDate() & 0x1F);
    return { time: time & 0xFFFF, day: day & 0xFFFF };
  }

  function Writer() {
    this.chunks = [];
    this.length = 0;
  }
  Writer.prototype._push = function (bytes) {
    this.chunks.push(bytes);
    this.length += bytes.length;
  };
  Writer.prototype.u16 = function (v) {
    var b = new Uint8Array(2);
    b[0] = v & 0xFF;
    b[1] = (v >>> 8) & 0xFF;
    this._push(b);
  };
  Writer.prototype.u32 = function (v) {
    var b = new Uint8Array(4);
    b[0] = v & 0xFF;
    b[1] = (v >>> 8) & 0xFF;
    b[2] = (v >>> 16) & 0xFF;
    b[3] = (v >>> 24) & 0xFF;
    this._push(b);
  };
  Writer.prototype.bytes = function (b) {
    this._push(b instanceof Uint8Array ? b : new Uint8Array(b));
  };
  Writer.prototype.blob = function (type) {
    var out = new Uint8Array(this.length);
    var offset = 0;
    for (var i = 0; i < this.chunks.length; i++) {
      out.set(this.chunks[i], offset);
      offset += this.chunks[i].length;
    }
    return new Blob([out], { type: type || 'application/zip' });
  };

  /**
   * 建立 ZIP。
   * @param {Array<{name: string, data: Uint8Array|string}>} entries
   * @returns {Blob}
   */
  function createZip(entries) {
    var encoder = new TextEncoder();
    var stamp = dosDateTime(new Date());
    var writer = new Writer();
    var central = [];

    entries.forEach(function (entry) {
      var data = (typeof entry.data === 'string')
        ? encoder.encode(entry.data)
        : entry.data;
      var nameBytes = encoder.encode(entry.name);
      var crc = crc32(data);
      var offset = writer.length;

      // --- 本地檔案標頭 ---
      writer.u32(0x04034B50);        // 簽章
      writer.u16(20);                // 解壓所需版本
      writer.u16(0x0800);            // 檔名為 UTF-8
      writer.u16(0);                 // 壓縮方式：0 = STORE
      writer.u16(stamp.time);
      writer.u16(stamp.day);
      writer.u32(crc);
      writer.u32(data.length);       // 壓縮後大小
      writer.u32(data.length);       // 原始大小
      writer.u16(nameBytes.length);
      writer.u16(0);                 // 額外欄位長度
      writer.bytes(nameBytes);
      writer.bytes(data);

      central.push({ nameBytes: nameBytes, crc: crc, size: data.length, offset: offset });
    });

    var centralStart = writer.length;

    central.forEach(function (item) {
      writer.u32(0x02014B50);        // 中央目錄簽章
      writer.u16(20);                // 建立版本
      writer.u16(20);                // 解壓所需版本
      writer.u16(0x0800);
      writer.u16(0);
      writer.u16(stamp.time);
      writer.u16(stamp.day);
      writer.u32(item.crc);
      writer.u32(item.size);
      writer.u32(item.size);
      writer.u16(item.nameBytes.length);
      writer.u16(0);                 // 額外欄位
      writer.u16(0);                 // 註解
      writer.u16(0);                 // 磁碟編號
      writer.u16(0);                 // 內部屬性
      writer.u32(0);                 // 外部屬性
      writer.u32(item.offset);
      writer.bytes(item.nameBytes);
    });

    var centralSize = writer.length - centralStart;

    // --- 中央目錄結束記錄 ---
    writer.u32(0x06054B50);
    writer.u16(0);
    writer.u16(0);
    writer.u16(central.length);
    writer.u16(central.length);
    writer.u32(centralSize);
    writer.u32(centralStart);
    writer.u16(0);

    return writer.blob('application/zip');
  }

  global.ZipWriter = { createZip: createZip, crc32: crc32 };
})(window);
