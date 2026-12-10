#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
tools/verify_qr_decode.py
============================================================
獨立驗證 qr-code-studio 的輸出是否正確。

這裡的解碼器是依照 ISO/IEC 18004 的規則另外撰寫的，
與網站使用的 qrcode-generator 沒有共用任何程式碼，
因此可以獨立證明「產生的模組矩陣真的編碼了正確的資料」。

驗證項目：
  1. 定位圖案、時序圖案、暗模組是否符合規格
  2. 格式資訊（容錯等級 + 遮罩）的 BCH 檢查與兩份副本一致性
  3. 資料模組數量是否等於該版本的碼字總數
  4. 反遮罩後讀出的位元組是否等於原始輸入（含 UTF-8 中文與 Emoji）
  5. ZIP 檔是否為合法壓縮檔，且內容與 CRC32 正確
"""

import hashlib
import json
import os
import sys
import zipfile

# ---------------------------------------------------------------- 常數

EC_LEVEL_BITS = {'L': 0b01, 'M': 0b00, 'Q': 0b11, 'H': 0b10}
EC_LEVEL_FROM_BITS = {v: k for k, v in EC_LEVEL_BITS.items()}

# 各版本的碼字總數（versions 1-4）
TOTAL_CODEWORDS = {1: 26, 2: 44, 3: 70, 4: 100}

# 各版本的對齊圖案中心座標（versions 1-4）
ALIGNMENT_CENTERS = {1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26]}

FORMAT_MASK = 0x5412


# ---------------------------------------------------------------- 工具

def alignment_centers(version):
    return ALIGNMENT_CENTERS[version]


def format_positions_first(n):
    """
    第一份格式資訊：位於第 8 行（column 8）的 15 個模組。
    索引 = 位元編號（0 為最低位）。
      位元 0-5  → (0,8)…(5,8)
      位元 6    → (7,8)
      位元 7    → (8,8)
      位元 8-14 → (n-7,8)…(n-1,8)
    """
    pos = [(i, 8) for i in range(6)]
    pos.append((7, 8))
    pos.append((8, 8))
    pos.extend((n - 15 + i, 8) for i in range(8, 15))
    return pos


def format_positions_second(n):
    """
    第二份格式資訊：位於第 8 列（row 8）的 15 個模組。
      位元 0-7  → (8,n-1)…(8,n-8)
      位元 8    → (8,7)
      位元 9-14 → (8,5)…(8,0)
    """
    pos = [(8, n - 1 - i) for i in range(8)]
    pos.append((8, 7))
    pos.extend((8, 14 - i) for i in range(9, 15))
    return pos


def build_function_map(n, version):
    """標記所有功能模組（不可用於資料）。"""
    fn = [[False] * n for _ in range(n)]

    def mark(r0, c0, h, w):
        for r in range(max(0, r0), min(n, r0 + h)):
            for c in range(max(0, c0), min(n, c0 + w)):
                fn[r][c] = True

    # 定位圖案 + 分隔符：三個 8x8 角落
    mark(0, 0, 8, 8)
    mark(0, n - 8, 8, 8)
    mark(n - 8, 0, 8, 8)

    # 時序圖案
    for i in range(n):
        fn[6][i] = True
        fn[i][6] = True

    # 格式資訊（兩份）與暗模組
    for (r, c) in format_positions_first(n) + format_positions_second(n):
        fn[r][c] = True
    fn[n - 8][8] = True   # 暗模組固定為深色，位置 (4V+9, 8)

    # 對齊圖案
    centers = alignment_centers(version)
    for r in centers:
        for c in centers:
            if (r <= 8 and c <= 8) or (r <= 8 and c >= n - 9) or (r >= n - 9 and c <= 8):
                continue  # 與定位圖案重疊者不存在
            mark(r - 2, c - 2, 5, 5)

    return fn


def mask_bit(mask_id, row, col):
    """資料遮罩：回傳 True 代表該模組需要反相。"""
    if mask_id == 0:
        return (row + col) % 2 == 0
    if mask_id == 1:
        return row % 2 == 0
    if mask_id == 2:
        return col % 3 == 0
    if mask_id == 3:
        return (row + col) % 3 == 0
    if mask_id == 4:
        return (row // 2 + col // 3) % 2 == 0
    if mask_id == 5:
        return (row * col) % 2 + (row * col) % 3 == 0
    if mask_id == 6:
        return ((row * col) % 2 + (row * col) % 3) % 2 == 0
    if mask_id == 7:
        return ((row + col) % 2 + (row * col) % 3) % 2 == 0
    raise ValueError('invalid mask %r' % mask_id)


def bch15_5(data):
    """格式資訊的 BCH(15,5) 編碼。"""
    generator = 0x537
    value = data << 10
    for i in range(14, 9, -1):
        if (value >> i) & 1:
            value ^= generator << (i - 10)
    return value & 0x3FF


def read_format(matrix, n, positions):
    bits = 0
    for i, (r, c) in enumerate(positions):
        if matrix[r][c]:
            bits |= (1 << i)
    return bits ^ FORMAT_MASK


# ---------------------------------------------------------------- 驗證

def check_function_patterns(matrix, n, version, problems):
    """檢查定位圖案、時序圖案與暗模組。"""
    for (r0, c0) in [(0, 0), (0, n - 7), (n - 7, 0)]:
        for r in range(7):
            for c in range(7):
                expected = (
                    r in (0, 6) or c in (0, 6) or
                    (2 <= r <= 4 and 2 <= c <= 4)
                )
                if bool(matrix[r0 + r][c0 + c]) != expected:
                    problems.append('定位圖案錯誤 @(%d,%d)' % (r0 + r, c0 + c))
                    return

    for i in range(8, n - 8):
        if bool(matrix[6][i]) != (i % 2 == 0):
            problems.append('水平時序圖案錯誤 @(6,%d)' % i)
            return
        if bool(matrix[i][6]) != (i % 2 == 0):
            problems.append('垂直時序圖案錯誤 @(%d,6)' % i)
            return

    if not matrix[n - 8][8]:
        problems.append('暗模組 (%d,8) 應為深色' % (n - 8))


def read_codewords(matrix, function_map, n, mask_id):
    """依規格的鋸齒順序讀出資料模組並反遮罩。"""
    bits = []
    right = n - 1
    while right >= 1:
        if right == 6:
            right = 5
        upward = ((right + 1) & 2) == 0
        for vert in range(n):
            row = (n - 1 - vert) if upward else vert
            for k in range(2):
                col = right - k
                if function_map[row][col]:
                    continue
                bit = matrix[row][col]
                if mask_bit(mask_id, row, col):
                    bit ^= 1
                bits.append(bit)
        right -= 2
    return bits


def decode_case(case):
    """
    回傳 (狀態, 訊息, 解出的位元組)，狀態為 'PASS' / 'FAIL' / 'UNSUPPORTED'。

    UNSUPPORTED 是刻意獨立出來的第三種狀態：
    本驗證器目前只涵蓋版本 1–4，若收到其他版本，以前會回報 PASS（實為略過），
    那會讓「驗證通過」變成假象。現在它會被明確標示且讓整體驗證失敗，
    逼迫開發者擴充驗證器或修正測試資料。
    """
    problems = []
    n = case['moduleCount']
    version = case['version']
    matrix = case['matrix']
    expected_bytes = case['text'].encode('utf-8')

    if version not in TOTAL_CODEWORDS:
        return 'UNSUPPORTED', (
            '版本 %d 超出驗證器支援範圍（目前僅 1–4）—— 這不算通過，'
            '請擴充 TOTAL_CODEWORDS / ALIGNMENT_CENTERS 與區塊表後重跑' % version
        ), None

    check_function_patterns(matrix, n, version, problems)

    # --- 格式資訊：兩份副本都必須是合法 BCH 碼且一致 ---
    decoded = []
    for positions in (format_positions_first(n), format_positions_second(n)):
        value = read_format(matrix, n, positions)
        data5 = value >> 10
        if bch15_5(data5) != (value & 0x3FF):
            problems.append('格式資訊 BCH 檢查失敗（值=0x%04X）' % value)
            decoded.append(None)
            continue
        ec_bits = (value >> 13) & 0b11
        mask_id = (value >> 10) & 0b111
        decoded.append((EC_LEVEL_FROM_BITS[ec_bits], mask_id))

    if None in decoded or len(set(decoded)) != 1:
        problems.append('兩份格式資訊不一致：%r' % (decoded,))
        return 'FAIL', '；'.join(problems), None

    ec_level, mask_id = decoded[0]
    if ec_level != case['ec']:
        problems.append('容錯等級不符：矩陣=%s 期望=%s' % (ec_level, case['ec']))

    # --- 資料模組數量 ---
    function_map = build_function_map(n, version)
    bits = read_codewords(matrix, function_map, n, mask_id)
    codewords = len(bits) // 8
    if codewords != TOTAL_CODEWORDS[version]:
        problems.append('碼字總數不符：%d != %d' % (codewords, TOTAL_CODEWORDS[version]))
        return 'FAIL', '；'.join(problems), None

    # --- 解析位元流（版本 1-4 對這些容錯等級皆為單一區塊） ---
    bitstr = ''.join(format(b, '08b') for b in
                     [int(''.join(str(x) for x in bits[i:i + 8]), 2) for i in range(0, codewords * 8, 8)])

    mode = int(bitstr[0:4], 2)
    if mode != 0b0100:
        problems.append('模式不是位元組模式（mode=%s）' % format(mode, '04b'))
        return 'FAIL', '；'.join(problems), None

    length = int(bitstr[4:12], 2)
    payload_bits = bitstr[12:12 + length * 8]
    if len(payload_bits) < length * 8:
        problems.append('資料長度不足')
        return 'FAIL', '；'.join(problems), None

    data = bytes(int(payload_bits[i:i + 8], 2) for i in range(0, length * 8, 8))

    if data != expected_bytes:
        problems.append('解出的資料與輸入不符：%r != %r' % (data, expected_bytes))
        return 'FAIL', '；'.join(problems), data

    if problems:
        return 'FAIL', '；'.join(problems), data
    return 'PASS', 'OK（版本 %d / %s / 遮罩 %d / %d bytes）' % (
        version, ec_level, mask_id, len(data)), data


# ---------------------------------------------------------------- ZIP

def verify_zip(zip_path, expected_path):
    with open(expected_path, 'r', encoding='utf-8') as fh:
        expected = json.load(fh)

    problems = []
    with zipfile.ZipFile(zip_path) as zf:
        bad = zf.testzip()          # 檢查每個成員的 CRC32
        if bad is not None:
            problems.append('CRC 檢查失敗：%s' % bad)

        names = zf.namelist()
        if names != [e['name'] for e in expected]:
            problems.append('檔名清單不符：%r' % (names,))

        for entry in expected:
            try:
                raw = zf.read(entry['name'])
            except KeyError:
                problems.append('缺少檔案 %s' % entry['name'])
                continue
            if len(raw) != entry['size']:
                problems.append('%s 大小不符：%d != %d' % (entry['name'], len(raw), entry['size']))
            digest = hashlib.sha256(raw).hexdigest()
            if digest != entry['sha256']:
                problems.append('%s 內容 SHA-256 不符' % entry['name'])

        # 確認使用 STORE（不壓縮）且檔名為 UTF-8
        for info in zf.infolist():
            if info.compress_type != zipfile.ZIP_STORED:
                problems.append('%s 不是 STORE 模式' % info.filename)
            if not (info.flag_bits & 0x800):
                problems.append('%s 未設定 UTF-8 檔名旗標' % info.filename)

    return problems, len(expected)


# ---------------------------------------------------------------- 主程式

def main():
    out_dir = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
        os.path.dirname(os.path.abspath(__file__)), 'out')

    failures = 0
    passed = 0
    unsupported = []

    # ---- QR 矩陣 ----
    with open(os.path.join(out_dir, 'qr-matrices.json'), 'r', encoding='utf-8') as fh:
        cases = json.load(fh)

    print('== QR Code 解碼驗證（%d 個案例）==' % len(cases))
    for case in cases:
        status, message, _ = decode_case(case)
        label = repr(case['text'])[:38]
        print('  [%-11s] %-40s v%-2d %-2s  %s' % (
            status, label, case['version'], case['ec'], message))
        if status == 'PASS':
            passed += 1
        elif status == 'FAIL':
            failures += 1
        else:
            unsupported.append(case)

    if unsupported:
        # 未被真正驗證的案例必須讓整體失敗，否則「全部通過」是假象
        failures += len(unsupported)
        print('  ⚠ 有 %d 個案例超出驗證器能力範圍，並未被真正驗證：%s' % (
            len(unsupported), ', '.join('v%d' % c['version'] for c in unsupported)))

    print('  小計：%d 通過 / %d 失敗 / %d 未支援' % (passed, len(cases) - passed - len(unsupported), len(unsupported)))

    # ---- ZIP ----
    zip_path = os.path.join(out_dir, 'sample.zip')
    expected_path = os.path.join(out_dir, 'zip-expected.json')
    if os.path.exists(zip_path):
        print('== ZIP 驗證 ==')
        problems, count = verify_zip(zip_path, expected_path)
        if problems:
            failures += 1
            print('  [FAIL] %d 個成員' % count)
            for p in problems:
                print('         - %s' % p)
        else:
            print('  [PASS] %d 個成員，CRC32、大小、SHA-256、STORE 模式與 UTF-8 檔名皆正確' % count)

    print()
    if failures == 0:
        print('結果：全部通過（%d 個 QR 案例 + ZIP）' % passed)
    else:
        print('結果：%d 項失敗' % failures)
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
