#!/usr/bin/env node
/* ============================================================
   tools/check-scope.cjs — IIFE 作用域重複宣告檢查
   ------------------------------------------------------------
   為什麼需要這個：
   本專案所有前端程式碼都包在單一 IIFE 內（為了 file:// 相容，
   不使用 ES 模組）。在這種結構下，同一個 IIFE 內重複 `var` 同名
   變數不會報錯，後者會直接覆蓋前者——曾經因此讓
   `FORMATS`（左欄格式目錄）被 `FORMATS`（下載格式表）覆蓋，
   導致 init() 拋出 TypeError、整個介面只渲染一半。

   `node --check` 抓不到這種問題，所以這裡用縮排層級做靜態掃描：
   IIFE 主體的直接宣告縮排固定為 2 個空白，巢狀函式內的宣告縮排更深。
   這是啟發式檢查（不是完整 AST 解析），但足以攔住這個錯誤類型。

   用法： node tools/check-scope.cjs [檔案...]
         未給參數時檢查 assets/js 下所有自家 JS（不含 vendor）
   ============================================================ */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function defaultTargets() {
  const dir = path.join(ROOT, 'assets', 'js');
  return fs.readdirSync(dir)
    .filter((name) => name.endsWith('.js'))
    .map((name) => path.join(dir, name));
}

/** 取出某個縮排層級的所有頂層宣告名稱。 */
function collectDeclarations(source, indent) {
  const prefix = ' '.repeat(indent);
  const names = new Map();          // name -> 第一次出現的行號
  const duplicates = [];
  const lines = source.split(/\r\n|\n|\r/);

  const varRe = new RegExp('^' + prefix + '(var|let|const)\\s+(.+)$');
  const fnRe = new RegExp('^' + prefix + 'function\\s+([A-Za-z_$][\\w$]*)');

  lines.forEach((line, index) => {
    const lineNo = index + 1;
    let declared = [];

    const fnMatch = fnRe.exec(line);
    if (fnMatch) {
      declared = [fnMatch[1]];
    } else {
      const varMatch = varRe.exec(line);
      if (varMatch) {
        // 只取逗號前的第一個識別字（本專案每個宣告只宣告一個名稱）
        const first = varMatch[2].split('=')[0].split(',')[0].trim();
        const nameMatch = /^([A-Za-z_$][\w$]*)/.exec(first);
        if (nameMatch) declared = [nameMatch[1]];
      }
    }

    declared.forEach((name) => {
      if (names.has(name)) {
        duplicates.push({ name, first: names.get(name), again: lineNo });
      } else {
        names.set(name, lineNo);
      }
    });
  });

  return { total: names.size, duplicates };
}

function main() {
  const args = process.argv.slice(2);
  const files = args.length ? args.map((a) => path.resolve(a)) : defaultTargets();

  let problems = 0;

  files.forEach((file) => {
    const rel = path.relative(ROOT, file);
    const source = fs.readFileSync(file, 'utf8');
    const { total, duplicates } = collectDeclarations(source, 2);

    if (duplicates.length) {
      problems += duplicates.length;
      console.log('  [FAIL] ' + rel);
      duplicates.forEach((d) => {
        console.log('         ' + d.name + '：第 ' + d.first + ' 行已宣告，第 ' + d.again + ' 行再次宣告（後者會覆蓋前者）');
      });
    } else {
      console.log('  [PASS] ' + rel + '（' + total + ' 個頂層宣告，無重複）');
    }
  });

  console.log('');
  if (problems) {
    console.log('結果：發現 ' + problems + ' 個重複宣告');
    return 1;
  }
  console.log('結果：全部通過');
  return 0;
}

process.exit(main());
