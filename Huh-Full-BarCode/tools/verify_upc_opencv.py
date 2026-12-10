#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
獨立驗證：用外部解碼器對 UPC-A / UPC-E / EAN-13 做「真實影像解碼」。

為什麼要另外做這一條：
`tools/verify_barcode1d.py` 是從 `bits`（模組序列）反解，屬於「序列層」的驗證。
這裡把 `bits` 畫成真正的灰階影像，再交給**與本專案無關的解碼器**，
可以抓到「模組序列正確但畫出來不對」那類問題（例如靜區不足、模組寬度不成比例）。

使用的解碼器（依格式而定，實測結果如下）：

| 格式 | 解碼器 | 說明 |
| --- | --- | --- |
| EAN-13 | OpenCV `cv2.barcode.BarcodeDetector` | 穩定 |
| UPC-A | OpenCV `cv2.barcode.BarcodeDetector` | 對算繪參數很挑，會依序嘗試多組 |
| UPC-E | **zxing-cpp** | 實測 OpenCV 4.13 的 BarcodeDetector **完全無法**從這些影像解出 UPC-E（7 組參數全失敗），但同一批影像 zxing-cpp 全部解得出來。因此 UPC-E 改用 zxing-cpp，並在輸出中標明。 |

已知的實作細節：
 - OpenCV 的偵測器對參數很挑（實測 scale=2、四周留白 40–80px 時最穩），
   因此會依序嘗試多組 (scale, padding, height)，取第一個成功的。
 - UPC-A 與「首位為 0 的 EAN-13」是同一個條碼，解碼器可能回報 12 碼或前置 0 的 13 碼；
   UPC-E 會被回報成展開後的 UPC-A（可能帶或不帶前置 0）。這些等價寫法都算通過。
 - **參數都試過仍解不出來的案例會如實列為 FAIL**，不會被當成通過。
 - 沒有 zxing-cpp 時，UPC-E 會標示為 SKIPPED 並讓整體不算通過。

用法：
    python tools/verify_upc_opencv.py [tools/out] [--limit N]
"""

import json
import os
import sys

import numpy as np

try:
    import cv2
except ImportError:                                       # pragma: no cover
    print('SKIPPED: 需要 opencv-python（pip install opencv-python-headless）')
    sys.exit(2)

# zxing-cpp 是 UPC-E 的唯一可用解碼器（見檔頭說明）；找不到時 UPC-E 標為 SKIPPED。
_HERE = os.path.dirname(os.path.abspath(__file__))
for _cand in (os.path.join(os.path.dirname(_HERE), '.pydeps'),
              os.path.join(os.path.dirname(os.path.dirname(_HERE)), '.pydeps')):
    if os.path.isdir(_cand):
        sys.path.insert(0, _cand)
try:
    import zxingcpp
except Exception:                                         # noqa: BLE001
    zxingcpp = None

# 依序嘗試的算繪參數：(每模組像素, 四周留白像素, 條碼高度像素)
RENDER_CONFIGS = [
    (2, 60, 100),
    (2, 40, 140),
    (2, 80, 100),
    (2, 40, 100),
    (2, 50, 120),
    (2, 70, 90),
    (3, 60, 120),
    (2, 100, 110),
    (2, 60, 160),
    (1, 40, 80),
    (4, 60, 120),
]

DEFAULT_QUIET = {'ean13': (11, 7), 'upca': (9, 9), 'upce': (9, 7)}


def expand_upce_to_upca(upce8):
    """把 8 碼 UPC-E 還原成 12 碼 UPC-A（與編碼器、verify_barcode1d.py 的規則一致）。"""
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


def accepted_values(fmt, text):
    """
    解碼器可能回報的等價寫法。

    UPC-A 與「首位為 0 的 EAN-13」是同一個條碼，因此 **兩個方向都要接受**：
    偵測器可能把 UPC-A 報成前置 0 的 13 碼，也可能把首位為 0 的 EAN-13
    報成去掉前置 0 的 12 碼（實測兩種都會發生）。
    UPC-E 則會被報成展開後的 UPC-A，同樣可能帶或不帶前置 0。
    """
    values = {text}
    if fmt == 'ean13':
        if text.startswith('0'):
            values.add(text[1:])
    elif fmt == 'upca':
        values.add('0' + text)
        if text.startswith('0'):
            values.add(text[1:])
    elif fmt == 'upce':
        expanded = expand_upce_to_upca(text)
        values.add(expanded)
        values.add('0' + expanded)
        if expanded.startswith('0'):
            values.add(expanded[1:])
    return values


def render(bits, fmt, scale, pad, height):
    """把模組序列畫成灰階影像（含規範要求的左右靜區與四周白邊）。"""
    left, right = DEFAULT_QUIET.get(fmt, (10, 10))
    width_modules = left + len(bits) + right
    w = width_modules * scale + 2 * pad
    h = height + 2 * pad
    img = np.full((h, w), 255, dtype=np.uint8)
    for i, ch in enumerate(bits):
        if ch == '1':
            x0 = pad + (left + i) * scale
            img[pad:pad + height, x0:x0 + scale] = 0
    return img


def decode_with_opencv(bits, fmt, want):
    """
    依序嘗試各組算繪參數，回傳 (是否命中 want, 所有解出的文字, 命中的參數)。

    注意：**不能在第一個「非空」結果就停下來** —— OpenCV 的偵測器在不利的參數下
    會回傳長度錯誤的亂碼（實測某幾筆在 (2,60,100) 會解成 8 碼的垃圾，但換一組
    參數就完全正確）。因此這裡會把所有參數都試過，只要有任何一組解出
    可接受的答案就算命中。這也是真實掃描器會遇到的情況：換個距離或角度就讀得到。
    """
    detector = cv2.barcode.BarcodeDetector()
    found = []
    for scale, pad, height in RENDER_CONFIGS:
        img = render(bits, fmt, scale, pad, height)
        try:
            ok, info, types, points = detector.detectAndDecodeWithType(img)  # noqa: F841
        except Exception:                                  # noqa: BLE001
            continue
        # OpenCV 對「找不到」有兩種回報方式：ok=False 或 ok=True 但文字為空
        texts = []
        if ok:
            if isinstance(info, str):
                texts = [info] if info else []
            elif info:
                texts = [t for t in info if t]
        if not texts:
            continue
        found.extend((t, (scale, pad, height)) for t in texts)
        if any(t in want for t in texts):
            return True, [t for t, _ in found], (scale, pad, height)
    return False, [t for t, _ in found], None


def decode_with_zxing(bits, fmt, want):
    """用 zxing-cpp 解同樣的算繪（UPC-E 用）。"""
    if zxingcpp is None:
        return False, [], None
    found = []
    for scale, pad, height in RENDER_CONFIGS:
        img = render(bits, fmt, scale, pad, height)
        try:
            texts = [r.text for r in zxingcpp.read_barcodes(img)]
        except Exception:                                  # noqa: BLE001
            continue
        if not texts:
            continue
        found.extend((t, (scale, pad, height)) for t in texts)
        if any(t in want for t in texts):
            return True, [t for t, _ in found], (scale, pad, height)
    return False, [t for t, _ in found], None


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    out_dir = args[0] if args else os.path.join(
        os.path.dirname(os.path.abspath(__file__)), 'out')

    limit = None
    if '--limit' in sys.argv:
        limit = int(sys.argv[sys.argv.index('--limit') + 1])

    path = os.path.join(out_dir, 'barcode1d.json')
    if not os.path.exists(path):
        print('找不到 %s，請先執行 node tools/gen-testdata.cjs tools/out' % path)
        return 1

    with open(path, 'r', encoding='utf-8') as fh:
        cases = json.load(fh)

    cases = [c for c in cases if c['format'] in ('ean13', 'upca', 'upce')]
    if limit:
        cases = cases[:limit]

    print('== 真實影像解碼驗證（OpenCV cv2 %s%s）=='
          % (cv2.__version__, '，zxing-cpp 可用' if zxingcpp else '，zxing-cpp 不可用'))
    print('   共 %d 筆（EAN-13 / UPC-A 用 OpenCV；UPC-E 用 zxing-cpp，原因見檔頭）'
          % len(cases))
    print('   每筆最多嘗試 %d 組算繪參數' % len(RENDER_CONFIGS))
    print('')

    stats = {}
    skipped = {}
    failures = []
    fallback = 0
    for case in cases:
        fmt = case['format']
        stats.setdefault(fmt, [0, 0])
        want = accepted_values(fmt, case['text'])

        if fmt == 'upce':
            if zxingcpp is None:
                skipped[fmt] = skipped.get(fmt, 0) + 1
                continue
            hit, texts, used = decode_with_zxing(case['bits'], fmt, want)
        else:
            hit, texts, used = decode_with_opencv(case['bits'], fmt, want)

        if hit:
            stats[fmt][0] += 1
            # 記錄「需要換算繪參數才讀得到」的筆數（OpenCV 的偵測器對參數敏感）
            if used != RENDER_CONFIGS[0]:
                fallback += 1
        else:
            stats[fmt][1] += 1
            failures.append((case['id'], case['text'], texts))

    total_ok = 0
    total_bad = 0
    for fmt, label in (('ean13', 'EAN-13'), ('upca', 'UPC-A'), ('upce', 'UPC-E')):
        if fmt not in stats:
            continue
        ok, bad = stats[fmt]
        note = ''
        if fmt == 'upce' and zxingcpp is not None:
            note = '（用 zxing-cpp；OpenCV 無法解 UPC-E）'
        if fmt in skipped:
            note = '（SKIPPED：需要 zxing-cpp）'
        print('  [%s] %-8s 通過 %d / 失敗 %d %s'
              % ('PASS' if bad == 0 and fmt not in skipped else 'FAIL', label, ok, bad, note))
        total_ok += ok
        total_bad += bad + skipped.get(fmt, 0)

    if failures:
        print('')
        print('  失敗案例（前 10 筆）：')
        for cid, expect, got in failures[:10]:
            print('    %-12s 期望 %r，解出 %r' % (cid, expect, got))

    print('')
    print('  （其中 %d 筆需要換算繪參數才讀得到 —— OpenCV 的偵測器對參數很敏感）' % fallback)
    print('SUMMARY %d/%d passed%s'
          % (total_ok, total_ok + total_bad,
             '（含 SKIPPED）' if skipped else ''))
    return 1 if total_bad else 0


if __name__ == '__main__':
    sys.exit(main())
