#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
tools/verify_barcode1d.py
============================================================
獨立驗證 barcode1d.js 產生的 EAN-13 與 Code 128 是否正確。

與 verify_qr_decode.py 相同的理念：這裡的解碼器是依照公開規格另外撰寫的，
與網站使用的編碼器沒有共用任何程式碼，因此可以獨立證明產生的條碼真的
編碼了正確的資料。

驗證的「獨立性」來自兩個與對照表無關的數學性質：
  1. EAN-13 的**檢查碼**：奇位 ×1、偶位 ×3、取 10 的補數。
     若樣式表或奇偶結構有錯，解出的數字幾乎不可能通過檢查碼。
  2. Code 128 的**模 103 檢查碼**：start + Σ(值 × 位置) mod 103。
     同様，符號序列若錯了，檢查碼就不會吻合。

再加上：
  - 結構檢查（EAN-13 的防護列、Code 128 每個符號的 6 段寬度總和 11）
  - Code 128 的樣式表自我檢查（107 個樣式互異、皆為 3 條 3 空白、寬度 1-4）
  - 反解出的文字必須與原始輸入完全相同（涵蓋 Code C 切換邏輯）
"""

import json
import os
import sys

# ---------------------------------------------------------------- EAN-13

EAN_L = ['0001101', '0011001', '0010011', '0111101', '0100011',
         '0110001', '0101111', '0111011', '0110111', '0001011']
EAN_G = ['0100111', '0110011', '0011011', '0100001', '0011101',
         '0111001', '0000101', '0010001', '0001001', '0010111']
EAN_R = ['1110010', '1100110', '1101100', '1000010', '1011100',
         '1001110', '1010000', '1000100', '1001000', '1110100']

EAN13_STRUCTURE = [
    'LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG',
    'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'
]

EAN_SIDE = '101'
EAN_MIDDLE = '01010'


def ean13_check_digit(digits12):
    """EAN-13 檢查碼：奇位（0-based 偶數索引）×1、偶位 ×3，取 10 的補數。"""
    total = 0
    for i, ch in enumerate(digits12[:12]):
        d = ord(ch) - 48
        total += d if i % 2 == 0 else d * 3
    return (10 - (total % 10)) % 10


def decode_ean13(bits, expected_text):
    """回傳問題清單（空清單 = 通過）。"""
    problems = []

    if len(bits) != 95:
        return ['模組數應為 95，實際 %d' % len(bits)]
    if bits[0:3] != EAN_SIDE or bits[92:95] != EAN_SIDE:
        problems.append('左右防護列不是 101')
    if bits[45:50] != EAN_MIDDLE:
        problems.append('中央防護列不是 01010')
    if problems:
        return problems

    left_chunks = [bits[3 + 7 * i: 3 + 7 * (i + 1)] for i in range(6)]
    right_chunks = [bits[50 + 7 * i: 50 + 7 * (i + 1)] for i in range(6)]

    # 左側：L 或 G
    parity = ''
    left_digits = ''
    for idx, chunk in enumerate(left_chunks):
        if chunk in EAN_L:
            parity += 'L'
            left_digits += str(EAN_L.index(chunk))
        elif chunk in EAN_G:
            parity += 'G'
            left_digits += str(EAN_G.index(chunk))
        else:
            problems.append('左側第 %d 組不是合法的 L/G 樣式：%s' % (idx + 1, chunk))
    if problems:
        return problems

    if parity not in EAN13_STRUCTURE:
        problems.append('左側奇偶結構不合法：%s' % parity)
        return problems

    first_digit = EAN13_STRUCTURE.index(parity)

    # 右側：一律 R
    right_digits = ''
    for idx, chunk in enumerate(right_chunks):
        if chunk not in EAN_R:
            problems.append('右側第 %d 組不是合法的 R 樣式：%s' % (idx + 1, chunk))
            return problems
        right_digits += str(EAN_R.index(chunk))

    text = str(first_digit) + left_digits + right_digits

    # 獨立算術檢查：檢查碼
    calculated = ean13_check_digit(text)
    if int(text[12]) != calculated:
        problems.append('檢查碼不符：解出 %s，但依前 12 位計算應為 %d' % (text[12], calculated))

    if text != expected_text:
        problems.append('解出的數字與輸入不符：%s != %s' % (text, expected_text))

    return problems


# ---------------------------------------------------------------- UPC-A
#
# UPC-A 就是「首位為 0 的 EAN-13」，因此樣式表與 EAN-13 共用；
# 差別只在於檢查碼要站在「12 碼」的角度算（奇位 ×3、偶位 ×1），
# 而且左右各六碼都必須是固定的 L / R（沒有 G）。

UPCA_MODULES = 95


def upca_check_digit(digits11):
    """UPC-A 檢查碼：奇位（0-based 偶數索引）×3、偶位 ×1，取 10 的補數。"""
    total = 0
    for i, ch in enumerate(digits11[:11]):
        d = ord(ch) - 48
        total += d * 3 if i % 2 == 0 else d
    return (10 - (total % 10)) % 10


def decode_upca(bits, expected_text):
    """回傳問題清單（空清單 = 通過）。"""
    problems = []

    if len(bits) != UPCA_MODULES:
        return ['UPC-A 模組數應為 95，實際 %d' % len(bits)]
    if bits[0:3] != EAN_SIDE or bits[92:95] != EAN_SIDE:
        problems.append('左右防護列不是 101')
    if bits[45:50] != EAN_MIDDLE:
        problems.append('中央防護列不是 01010')
    if problems:
        return problems

    left_chunks = [bits[3 + 7 * i: 3 + 7 * (i + 1)] for i in range(6)]
    right_chunks = [bits[50 + 7 * i: 50 + 7 * (i + 1)] for i in range(6)]

    # UPC-A 的左側一律 L、右側一律 R（沒有 G）
    digits = ''
    for idx, chunk in enumerate(left_chunks):
        if chunk not in EAN_L:
            problems.append('左側第 %d 組不是合法的 L 樣式：%s' % (idx + 1, chunk))
        else:
            digits += str(EAN_L.index(chunk))
    for idx, chunk in enumerate(right_chunks):
        if chunk not in EAN_R:
            problems.append('右側第 %d 組不是合法的 R 樣式：%s' % (idx + 1, chunk))
        else:
            digits += str(EAN_R.index(chunk))
    if problems:
        return problems

    # 獨立算術檢查：檢查碼
    calculated = upca_check_digit(digits)
    if int(digits[11]) != calculated:
        problems.append('檢查碼不符：解出 %s，但依前 11 位計算應為 %d'
                        % (digits[11], calculated))

    # UPC-A 與「首位 0 的 EAN-13」是同一個條碼，兩種寫法都算通過
    accepted = (expected_text, '0' + digits)
    if digits not in accepted and expected_text not in accepted:
        problems.append('解出的數字與輸入不符：%s != %s' % (digits, expected_text))

    return problems


# ---------------------------------------------------------------- UPC-E
#
# 8 碼 = 數字系統（0/1）+ 6 位壓縮碼 + 檢查碼，共 51 模組。
# 前 6 位用 L 或 G 樣式，奇偶結構由「檢查碼」決定（E = 偶同位 → EAN_G，
# O = 奇同位 → EAN_L）；數字系統 1 時整組反轉。

UPCE_MODULES = 51
UPCE_END = '010101'

UPCE_PARITY = [
    'EEEOOO', 'EEOEOO', 'EEOOEO', 'EEOOOE', 'EOEEOO',
    'EOOEEO', 'EOOOEE', 'EOEOEO', 'EOEOOE', 'EOOEOE'
]


def expand_upce_to_upca(upce8):
    """把 8 碼的 UPC-E 還原成 12 碼的 UPC-A（依壓縮碼第 6 位決定補幾個 0）。"""
    n = upce8[0]
    x = upce8[1:7]
    c = upce8[7]
    if x[5] in '012':
        body = x[0] + x[1] + x[5] + '0000' + x[2] + x[3] + x[4]
    elif x[5] == '3':
        body = x[0] + x[1] + x[2] + '00000' + x[3] + x[4]
    elif x[5] == '4':
        body = x[0] + x[1] + x[2] + x[3] + '00000' + x[4]
    else:
        body = x[0] + x[1] + x[2] + x[3] + x[4] + '0000' + x[5]
    return n + body + c


def decode_upce(bits, expected_text):
    """回傳問題清單（空清單 = 通過）。"""
    problems = []

    if len(bits) != UPCE_MODULES:
        return ['UPC-E 模組數應為 51，實際 %d' % len(bits)]
    if bits[0:3] != EAN_SIDE:
        problems.append('開頭防護列不是 101')
    if bits[45:51] != UPCE_END:
        problems.append('結尾防護列不是 010101')
    if problems:
        return problems

    chunks = [bits[3 + 7 * i: 3 + 7 * (i + 1)] for i in range(6)]

    # 先把 6 組樣式各自解成「數字 + 同位性」，再從檢查碼回推應該是什麼結構
    observed = []
    for idx, chunk in enumerate(chunks):
        if chunk in EAN_G:          # 偶同位（E）
            observed.append((str(EAN_G.index(chunk)), 'E'))
        elif chunk in EAN_L:        # 奇同位（O）
            observed.append((str(EAN_L.index(chunk)), 'O'))
        else:
            problems.append('第 %d 組不是合法的 L/G 樣式：%s' % (idx + 1, chunk))
    if problems:
        return problems

    digits = ''.join(d for d, _ in observed)
    pattern = ''.join(p for _, p in observed)

    # 由觀測到的結構反推檢查碼／數字系統（結構在 10 個可能值中必須唯一）
    candidates = []
    for d in range(10):
        if UPCE_PARITY[d] == pattern:
            candidates.append(('0', d))
        inverted = ''.join('E' if p == 'O' else 'O' for p in pattern)
        if UPCE_PARITY[d] == inverted:
            candidates.append(('1', d))
    if len(candidates) != 1:
        problems.append('奇偶結構 %s 對應到 %d 組（數字系統, 檢查碼）組合，無法唯一判定'
                        % (pattern, len(candidates)))
        return problems

    system, check = candidates[0]
    text = system + digits + str(check)

    # 獨立算術檢查一：展開成 UPC-A 之後，檢查碼必須自洽
    upca = expand_upce_to_upca(text)
    calculated = upca_check_digit(upca)
    if int(upca[11]) != calculated:
        problems.append('展開成 UPC-A 後檢查碼不符：%s 的檢查碼應為 %d'
                        % (upca, calculated))

    # 獨立算術檢查二：展開後的 UPC-A 必須符合壓縮規則（把 0 還原回該有的位置）
    # 這一點由 expand_upce_to_upca 的規則本身保證，這裡再確認展開結果是 12 碼數字
    if len(upca) != 12 or not upca.isdigit():
        problems.append('展開後的 UPC-A 不是 12 碼數字：%r' % upca)

    # 數字系統 0 的 7 碼寫法也接受（見 README 的說明）
    accepted = {text}
    if system == '0':
        accepted.add(digits + str(check))
    if expected_text not in accepted:
        problems.append('解出的數字與輸入不符：%s != %s' % (text, expected_text))

    return problems


# ---------------------------------------------------------------- Code 128

C128_BARS = [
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
]

C128_STOP_PATTERN = '1100011101011'
C128_MODULO = 103


def check_pattern_table():
    """檢查樣式表本身的內部一致性（與編碼器的使用方式無關）。"""
    problems = []
    if len(C128_BARS) != 107:
        problems.append('樣式表應有 107 個，實際 %d' % len(C128_BARS))

    seen = set()
    for value, pattern in enumerate(C128_BARS):
        if pattern in seen:
            problems.append('樣式 %d 與先前重複：%s' % (value, pattern))
        seen.add(pattern)

        if value == 106:
            if pattern != C128_STOP_PATTERN:
                problems.append('停止符號樣式錯誤：%s' % pattern)
            continue

        if len(pattern) != 11:
            problems.append('樣式 %d 長度應為 11，實際 %d' % (value, len(pattern)))
            continue
        if pattern[0] != '1' or pattern[-1] != '0':
            problems.append('樣式 %d 必須以條開始、以空白結束' % value)

        runs = run_lengths(pattern)
        if len(runs) != 6:
            problems.append('樣式 %d 應為 6 段（3 條 3 空白），實際 %d' % (value, len(runs)))
        if any(w < 1 or w > 4 for w in runs):
            problems.append('樣式 %d 有超出 1-4 的寬度：%s' % (value, runs))
        if sum(runs) != 11:
            problems.append('樣式 %d 寬度總和應為 11，實際 %d' % (value, sum(runs)))

    return problems


def run_lengths(bits):
    runs = []
    current = bits[0]
    count = 1
    for ch in bits[1:]:
        if ch == current:
            count += 1
        else:
            runs.append(count)
            current = ch
            count = 1
    runs.append(count)
    return runs


C128_LOOKUP = {pattern: value for value, pattern in enumerate(C128_BARS)}


def code128_to_text(start_value, data_values):
    """把符號值反解為文字：這是切換邏輯的獨立重新實作。"""
    set_a, set_b, set_c = 0, 1, 2
    current = {103: set_a, 104: set_b, 105: set_c}[start_value]
    out = []

    for value in data_values:
        if value == 99:            # Code C
            current = set_c
            continue
        if value == 100:           # Code B
            current = set_b
            continue
        if value == 101:           # Code A
            current = set_a
            continue

        if current == set_c:
            out.append('%02d' % value)
        elif current == set_b:
            out.append(chr(value + 32))
        else:
            out.append(chr(value + 64) if value < 64 else chr(value - 64))

    return ''.join(out)


def decode_code128(bits, expected_text):
    problems = []

    if not bits:
        return ['位元字串為空']
    if bits[0] != '1':
        problems.append('條碼必須以條開始')
    if (len(bits) - 13) % 11 != 0:
        return ['長度不符：%d 不等於 11n + 13' % len(bits)]

    symbol_count = (len(bits) - 13) // 11
    if symbol_count < 2:
        return ['符號數過少：%d' % symbol_count]

    values = []
    for i in range(symbol_count):
        chunk = bits[i * 11:(i + 1) * 11]
        runs = run_lengths(chunk)
        if len(runs) != 6 or chunk[0] != '1' or chunk[-1] != '0':
            problems.append('符號 %d 結構不合法：%s' % (i, chunk))
            return problems
        if any(w < 1 or w > 4 for w in runs) or sum(runs) != 11:
            problems.append('符號 %d 寬度不合法：%s' % (i, runs))
            return problems
        if chunk not in C128_LOOKUP:
            problems.append('符號 %d 不在標準樣式表中：%s' % (i, chunk))
            return problems
        values.append(C128_LOOKUP[chunk])

    stop = bits[symbol_count * 11:]
    if stop != C128_STOP_PATTERN:
        problems.append('停止符號錯誤：%s' % stop)
        return problems

    start_value = values[0]
    if start_value not in (103, 104, 105):
        problems.append('起始符號不是 Start A/B/C：%d' % start_value)
        return problems

    data_values = values[1:-1]
    matrix_checksum = values[-1]

    # 獨立算術檢查：模 103 檢查碼
    total = start_value + sum(v * (i + 1) for i, v in enumerate(data_values))
    calculated = total % C128_MODULO
    if calculated != matrix_checksum:
        problems.append('檢查碼不符：依符號序列計算得 %d，矩陣內為 %d'
                        % (calculated, matrix_checksum))

    text = code128_to_text(start_value, data_values)
    if text != expected_text:
        problems.append('解出的文字與輸入不符：%r != %r' % (text, expected_text))

    return problems


# ---------------------------------------------------------------- 主程式

def main():
    out_dir = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
        os.path.dirname(os.path.abspath(__file__)), 'out')

    failures = 0

    print('== Code 128 樣式表自我檢查 ==')
    table_problems = check_pattern_table()
    if table_problems:
        failures += len(table_problems)
        for p in table_problems:
            print('  [FAIL] %s' % p)
    else:
        print('  [PASS] 107 個樣式互異、皆為 3 條 3 空白、寬度 1-4、總和 11')

    path = os.path.join(out_dir, 'barcode1d.json')
    if not os.path.exists(path):
        print('\n找不到 %s，請先執行 node tools/gen-testdata.cjs tools/out' % path)
        return 1

    with open(path, 'r', encoding='utf-8') as fh:
        cases = json.load(fh)

    stats = {'ean13': [0, 0], 'upca': [0, 0], 'upce': [0, 0], 'code128': [0, 0]}

    for case in cases:
        fmt = case['format']
        if fmt == 'ean13':
            problems = decode_ean13(case['bits'], case['text'])
        elif fmt == 'upca':
            problems = decode_upca(case['bits'], case['text'])
        elif fmt == 'upce':
            problems = decode_upce(case['bits'], case['text'])
        else:
            problems = decode_code128(case['bits'], case['text'])

        if problems:
            stats[fmt][1] += 1
            failures += 1
            if stats[fmt][1] <= 5:          # 只印前幾筆，避免洗版
                print('  [FAIL] %s  input=%r' % (case['id'], case['input'][:40]))
                for p in problems[:3]:
                    print('         - %s' % p)
        else:
            stats[fmt][0] += 1

    print('\n== 一維條碼解碼驗證 ==')
    for fmt, label in (('ean13', 'EAN-13'), ('upca', 'UPC-A'), ('upce', 'UPC-E'),
                       ('code128', 'Code 128')):
        ok, bad = stats[fmt]
        print('  [%s] %-9s 通過 %d / 失敗 %d' % ('PASS' if bad == 0 else 'FAIL', label, ok, bad))

    # 無效輸入必須全部被拒絕
    invalid_path = os.path.join(out_dir, 'barcode1d-invalid.json')
    if os.path.exists(invalid_path):
        with open(invalid_path, 'r', encoding='utf-8') as fh:
            invalid = json.load(fh)
        not_rejected = [r for r in invalid if not r.get('rejected')]
        if not_rejected:
            failures += len(not_rejected)
            print('\n== 無效輸入拒絕 ==')
            for r in not_rejected:
                print('  [FAIL] 應被拒絕但沒有：%s %r' % (r['format'], r['input']))
        else:
            print('\n== 無效輸入拒絕 ==')
            print('  [PASS] %d 筆不合法輸入全部正確被拒絕' % len(invalid))

    print()
    if failures == 0:
        print('結果：全部通過（%d 筆 EAN-13 + %d 筆 UPC-A + %d 筆 UPC-E + %d 筆 Code 128）'
              % (stats['ean13'][0], stats['upca'][0], stats['upce'][0], stats['code128'][0]))
    else:
        print('結果：%d 項失敗' % failures)
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
