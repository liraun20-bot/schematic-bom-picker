/* 核心算法：从原理图文本项和物料清单，生成按"上到下、左到右"排序的器件表
 * 纯函数，浏览器与 Node 均可运行
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Core = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const REF_RE = /^[A-Za-z][A-Za-z0-9]*\d+$/;

  /**
   * 识别位号白名单：从物料清单的"位号"列收集所有位号
   */
  function collectRefs(rows, refColName) {
    const refs = new Set();
    for (const row of rows) {
      let v = row[refColName];
      if (v == null) continue;
      String(v).split(/[,，;；\s]+/).forEach(tok => {
        tok = tok.trim();
        if (REF_RE.test(tok)) refs.add(tok.toUpperCase());
      });
    }
    return refs;
  }

  /**
   * 从 pdf.js textContent.items 提取位号坐标。
   * 返回 { ref: {x, y, h} }，x/y 为页面左上坐标系（pt）。
   * @param items  pdf.js getTextContent().items
   * @param pageHeight 页面高度 pt
   * @param refs 位号白名单 Set
   */
  function extractRefPositions(items, pageHeight, refs) {
    const found = {};
    for (const it of items) {
      if (!it.str) continue;
      const raw = it.str;
      const x0 = it.transform[4];
      const yBottom = it.transform[5];
      const h = it.height || 5;
      const yTop = pageHeight - yBottom - h;
      const width = it.width || (raw.length * h * 0.6);

      // 按空白/tab 切成 token，逐 token 按字符占比估算 x
      const toks = raw.split(/[\s\t]+/).filter(Boolean);
      if (toks.length === 1) {
        const t = toks[0].toUpperCase();
        if (refs.has(t) && !found[t]) found[t] = { x: x0, y: yTop, h };
      } else {
        const totalChars = toks.reduce((s, t) => s + t.length, 0) || 1;
        let pos = 0;
        for (const tok of toks) {
          const t = tok.toUpperCase();
          if (refs.has(t) && !found[t]) {
            found[t] = { x: x0 + width * (pos / totalChars), y: yTop, h };
          }
          pos += tok.length + 1;
        }
      }
    }
    return found;
  }

  /**
   * 行分组 + 排序：先按 y 从上到下分行（容差容差内视为同一行），
   * 每行内按 x 从左到右。返回位号顺序数组。
   * @param positions {ref:{x,y,h}}
   * @param refs 全部位号（未在原理图出现的排在最后，按自然序）
   * @param rowTol 行高容差 pt
   */
  function sortRefs(positions, refs, rowTol) {
    rowTol = rowTol || 8;
    const arr = Object.keys(positions).map(r => ({
      ref: r, x: positions[r].x, y: positions[r].y
    }));
    arr.sort((a, b) => a.y - b.y);

    const rows = [];
    for (const it of arr) {
      let row = null;
      for (const r of rows) {
        if (Math.abs(r.y - it.y) <= rowTol) { row = r; break; }
      }
      if (!row) { row = { y: it.y, items: [] }; rows.push(row); }
      row.items.push(it);
      // 用首个元素的 y 作为行基准，避免漂移
    }
    rows.sort((a, b) => a.y - b.y);

    const ordered = [];
    for (const r of rows) {
      r.items.sort((a, b) => a.x - b.x);
      r.items.forEach(i => ordered.push(i.ref));
    }
    // 未匹配的位号排在最后，按自然序（字母+数字）
    const matched = new Set(ordered);
    const unmatched = Array.from(refs).filter(r => !matched.has(r));
    unmatched.sort(natCompare);
    return { ordered: ordered.concat(unmatched), matchedCount: ordered.length, unmatched };
  }

  /** 自然排序：R2 < R10 */
  function natCompare(a, b) {
    const ra = /^([A-Za-z]+)(\d+)$/.exec(a), rb = /^([A-Za-z]+)(\d+)$/.exec(b);
    if (ra && rb) {
      if (ra[1] !== rb[1]) return ra[1].localeCompare(rb[1]);
      return parseInt(ra[2]) - parseInt(rb[2]);
    }
    return a.localeCompare(b);
  }

  /**
   * 物料清单行 → 展开为「每个位号一行」的器件明细
   * @param rows 原始行数组（对象）
   * @param refCol 位号列名
   */
  function expandBom(rows, refCol) {
    const out = [];
    for (const row of rows) {
      let v = row[refCol];
      if (v == null) continue;
      const refs = String(v).split(/[,，;；]+/).map(s => s.trim()).filter(Boolean);
      for (const ref of refs) {
        out.push(Object.assign({}, row, { _ref: ref.toUpperCase() }));
      }
    }
    return out;
  }

  /**
   * 生成最终排序表格数据
   * @returns { header: string[], rows: object[] }
   */
  function buildTable(bomRows, refCol, refPositions, headerOrder, rowTol) {
    const refs = collectRefs(bomRows, refCol);
    const { ordered, unmatched } = sortRefs(refPositions, refs, rowTol);
    const expanded = expandBom(bomRows, refCol);
    const byRef = {};
    expanded.forEach(e => { byRef[e._ref] = e; });

    const rows = ordered.map((ref, idx) => {
      const src = byRef[ref] || {};
      const row = { _seq: idx + 1, _ref: ref, _matched: !!refPositions[ref] };
      for (const k of Object.keys(src)) row[k] = src[k];
      return row;
    });

    // 表头：排序、商品编号(第二位,可点击复制)、位号、其余按原表头顺序
    const codeCol = '商品编号';
    const header = ['排序', codeCol];
    if (refCol !== codeCol) header.push(refCol);
    for (const h of headerOrder || Object.keys(bomRows[0] || {})) {
      if (h === refCol || h === '排序' || h === codeCol) continue;
      header.push(h);
    }
    return { header, rows, unmatched };
  }

  return { collectRefs, extractRefPositions, sortRefs, expandBom, buildTable, natCompare, REF_RE };
});
