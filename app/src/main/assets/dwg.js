/* PDF-Линейка: чтение DWG/DXF (LibreDWG, WebAssembly) и векторная отрисовка.
   Координаты чертежа переводятся в «точки листа» (как у PDF), чтобы измерения работали одинаково. */
window.DWG = (() => {
  const TAU = Math.PI * 2;
  let libP = null;

  function loadScript(src) {
    return new Promise((ok, no) => {
      const s = document.createElement('script');
      s.src = src; s.onload = ok; s.onerror = () => no(new Error('script ' + src));
      document.head.appendChild(s);
    });
  }
  function lib() {
    if (!libP) libP = (async () => {
      const base = new URL('libredwg/', location.href).href;
      const m = await import(base + 'libredwg-web.js');
      window.createModule = m.default;
      await loadScript(base + 'libredwg-wrap.js');
      const W = window['libredwg-web'];
      const inst = await m.default({ locateFile: f => base + f });
      return { W, L: W.LibreDwg.createByWasmInstance(inst) };
    })().catch(e => { libP = null; throw e; });
    return libP;
  }

  /* ---------- цвета AutoCAD (ACI) ---------- */
  function hsv(h, s, v) {
    const c = v * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = v - c;
    const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
  }
  const ACI = (() => {
    const a = [[0, 0, 0], [255, 0, 0], [255, 255, 0], [0, 255, 0], [0, 255, 255], [0, 0, 255], [255, 0, 255], [0, 0, 0], [128, 128, 128], [192, 192, 192]];
    for (let i = 10; i < 250; i++) { const k = (i - 10) % 10; a[i] = hsv(Math.floor((i - 10) / 10) * 15, k & 1 ? .5 : 1, [1, .8, .6, .5, .3][k >> 1]); }
    for (let i = 250; i < 256; i++) { const g = 51 + (i - 250) * 34; a[i] = [g, g, g]; }
    // на белом листе светлые цвета (жёлтый, голубой, белый) делаем темнее, чтобы их было видно
    return a.map(([r, g, b]) => {
      const l = .299 * r + .587 * g + .114 * b, f = l > 140 ? 140 / l : 1;
      return `rgb(${Math.round(r * f)},${Math.round(g * f)},${Math.round(b * f)})`;
    });
  })();

  /* ---------- текст ---------- */
  const sym = s => String(s || '').replace(/%%[cC]/g, 'Ø').replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±').replace(/%%%/g, '%').replace(/%%[uUoO]/g, '');
  function mtext(s) {
    return sym(String(s || '')
      .replace(/\\P/g, '\n').replace(/\\~/g, ' ')
      .replace(/\\S([^;]*?)[\^#\/]([^;]*?);/g, '$1/$2')
      .replace(/\\[ACcFfHhQqTtWwp][^;\\]*;/g, '')
      .replace(/\\[LlOoKkNX]/g, '')
      .replace(/\\([\\{}])/g, '\u0001$1').replace(/[{}]/g, '').replace(/\u0001/g, ''));
  }

  /* ---------- геометрия ---------- */
  const mul = (A, B) => [A[0] * B[0] + A[2] * B[1], A[1] * B[0] + A[3] * B[1], A[0] * B[2] + A[2] * B[3], A[1] * B[2] + A[3] * B[3], A[0] * B[4] + A[2] * B[5] + A[4], A[1] * B[4] + A[3] * B[5] + A[5]];
  const I = [1, 0, 0, 1, 0, 0];
  const T = (x, y) => [1, 0, 0, 1, x, y];
  const R = a => [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0];
  const Sc = (x, y) => [x, 0, 0, y, 0, 0];
  const ocs = e => (e.extrusionDirection && e.extrusionDirection.z < 0) ? [-1, 0, 0, 1, 0, 0] : I;

  function arcPts(out, cx, cy, r, a0, a1) {
    const n = Math.max(4, Math.ceil(Math.abs(a1 - a0) / TAU * 96));
    for (let i = 0; i <= n; i++) { const a = a0 + (a1 - a0) * i / n; out.push(cx + r * Math.cos(a), cy + r * Math.sin(a)); }
  }
  function bulgePts(vs, closed) {
    const o = [], n = vs.length;
    for (let i = 0; i < n; i++) {
      const p = vs[i], q = vs[(i + 1) % n], b = p.bulge || 0;
      if (i === n - 1 && !closed) { o.push(p.x, p.y); break; }
      if (!b) { o.push(p.x, p.y); continue; }
      const th = 4 * Math.atan(b), d = Math.hypot(q.x - p.x, q.y - p.y), r = d / (2 * Math.sin(th / 2));
      const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2, h = r * Math.cos(th / 2);
      const ux = (q.x - p.x) / d, uy = (q.y - p.y) / d;
      const cx = mx - uy * h, cy = my + ux * h;
      const a0 = Math.atan2(p.y - cy, p.x - cx);
      arcPts(o, cx, cy, Math.abs(r), a0, a0 + th);
      o.length -= 2; // конечная точка дуги совпадает с началом следующего сегмента
    }
    if (closed && n) o.push(vs[0].x, vs[0].y);
    return o;
  }
  function catmull(ps) {
    if (ps.length < 3) return ps.flatMap(p => [p.x, p.y]);
    const o = [];
    for (let i = 0; i < ps.length - 1; i++) {
      const p0 = ps[Math.max(0, i - 1)], p1 = ps[i], p2 = ps[i + 1], p3 = ps[Math.min(ps.length - 1, i + 2)];
      for (let j = 0; j < 12; j++) {
        const t = j / 12, t2 = t * t, t3 = t2 * t;
        const f = (a, b, c, d) => .5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
        o.push(f(p0.x, p1.x, p2.x, p3.x), f(p0.y, p1.y, p2.y, p3.y));
      }
    }
    const l = ps[ps.length - 1]; o.push(l.x, l.y);
    return o;
  }
  function deBoor(cp, knots, deg) {
    const n = cp.length, o = [];
    if (!knots || knots.length !== n + deg + 1) return cp.flatMap(p => [p.x, p.y]);
    const t0 = knots[deg], t1 = knots[n], N = Math.max(16, n * 10);
    for (let s = 0; s <= N; s++) {
      const t = Math.min(t0 + (t1 - t0) * s / N, t1 - 1e-12);
      let k = deg; while (k < n - 1 && t >= knots[k + 1]) k++;
      const d = []; for (let j = 0; j <= deg; j++) { const p = cp[k - deg + j]; d.push([p.x, p.y]); }
      for (let r = 1; r <= deg; r++) for (let j = deg; j >= r; j--) {
        const i = k - deg + j, den = knots[i + deg - r + 1] - knots[i], a = den ? (t - knots[i]) / den : 0;
        d[j] = [(1 - a) * d[j - 1][0] + a * d[j][0], (1 - a) * d[j - 1][1] + a * d[j][1]];
      }
      o.push(d[deg][0], d[deg][1]);
    }
    return o;
  }

  /* ---------- разбор чертежа ---------- */
  const UNIT_MM = { 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000, 8: 2.54e-5, 9: 0.0254, 10: 914.4, 14: 100, 15: 10000 };
  const UNIT_NAME = { 1: 1, 2: 1, 4: 1, 5: 1, 6: 1, 14: 1 }; // единицы, для которых есть подпись в интерфейсе

  function build(db) {
    const layers = {}; ((db.tables.LAYER || {}).entries || []).forEach(l => layers[l.name] = l);
    const blocks = {}; let model = null;
    ((db.tables.BLOCK_RECORD || {}).entries || []).forEach(b => { blocks[b.name] = b; if (/^\*model_space$/i.test(b.name)) model = b; });
    const lines = [], fills = [], texts = [], snaps = [];
    let count = 0;

    const color = (e, inh) => {
      let c = e.colorIndex;
      if (c === 256 || c == null) { const L = layers[e.layer]; c = L ? Math.abs(L.colorIndex) : 7; }
      else if (c === 0) return inh || ACI[7];
      return ACI[c] || ACI[7];
    };
    const hidden = e => { if (e.isVisible === false) return true; const L = layers[e.layer]; return !!(L && (L.off || L.frozen || L.colorIndex < 0)); };
    const tp = (M, x, y) => [M[0] * x + M[2] * y + M[4], M[1] * x + M[3] * y + M[5]];
    function line(M, pts, c, closed) {
      if (pts.length < 4) return;
      const o = new Array(pts.length);
      for (let i = 0; i < pts.length; i += 2) { const p = tp(M, pts[i], pts[i + 1]); o[i] = p[0]; o[i + 1] = p[1]; }
      if (closed) o.push(o[0], o[1]);
      lines.push({ p: o, c }); count++;
    }
    function snap(M, x, y) { if (snaps.length < 600000) { const p = tp(M, x, y); snaps.push(p[0], p[1]); } }
    function text(M, s, x, y, h, rot, c, ha, va, wf) {
      s = String(s || '').trim(); if (!s || !(h > 0)) return;
      const p = tp(M, x, y), sy = Math.hypot(M[2], M[3]) || 1;
      texts.push({ x: p[0], y: p[1], h: h * sy, r: rot + Math.atan2(M[1], M[0]), s, c, ha, va, wf: wf || 1 });
    }
    function textEnt(e, t, M, c) {
      const al = (t.halign || t.valign) && t.endPoint && (t.endPoint.x || t.endPoint.y);
      const p = al ? t.endPoint : (t.startPoint || t.insertionPoint || { x: 0, y: 0 });
      const ha = ({ 1: 'center', 2: 'right', 4: 'center' })[t.halign] || 'left';
      const va = ({ 1: 'bottom', 2: 'middle', 3: 'top' })[t.valign] || 'alphabetic';
      text(M, sym(t.text), p.x, p.y, t.textHeight, t.rotation || 0, c, ha, t.halign === 4 ? 'middle' : va, t.xScale);
    }

    function ent(e, M, inh, depth) {
      if (!e || hidden(e)) return;
      const c = color(e, inh);
      try {
        switch (e.type) {
          case 'LINE':
            line(M, [e.startPoint.x, e.startPoint.y, e.endPoint.x, e.endPoint.y], c);
            snap(M, e.startPoint.x, e.startPoint.y); snap(M, e.endPoint.x, e.endPoint.y);
            snap(M, (e.startPoint.x + e.endPoint.x) / 2, (e.startPoint.y + e.endPoint.y) / 2);
            break;
          case 'POLYLINE_PFACE': case 'POLYLINE_MESH': break;
          case 'LWPOLYLINE': case 'POLYLINE2D': case 'POLYLINE3D': {
            if (e.type !== 'LWPOLYLINE' && (e.flag & (16 | 64))) break; // 3D-сетки на плане не рисуем
            const M2 = mul(M, ocs(e)), vs = (e.vertices || []).filter(v => !(v.flag & 16));
            const closed = !!(e.flag & 1);
            line(M2, bulgePts(vs, closed), c);
            vs.forEach(v => snap(M2, v.x, v.y));
            break;
          }
          case 'CIRCLE': {
            const M2 = mul(M, ocs(e)), o = [];
            arcPts(o, e.center.x, e.center.y, e.radius, 0, TAU); line(M2, o, c);
            snap(M2, e.center.x, e.center.y);
            [0, 1, 2, 3].forEach(i => snap(M2, e.center.x + e.radius * Math.cos(i * Math.PI / 2), e.center.y + e.radius * Math.sin(i * Math.PI / 2)));
            break;
          }
          case 'ARC': {
            const M2 = mul(M, ocs(e)), o = []; let a0 = e.startAngle, a1 = e.endAngle;
            while (a1 <= a0) a1 += TAU;
            arcPts(o, e.center.x, e.center.y, e.radius, a0, a1); line(M2, o, c);
            snap(M2, e.center.x, e.center.y); snap(M2, o[0], o[1]); snap(M2, o[o.length - 2], o[o.length - 1]);
            break;
          }
          case 'ELLIPSE': {
            const C = e.center, A = e.majorAxisEndPoint, r = e.axisRatio, o = [];
            let t0 = e.startAngle || 0, t1 = e.endAngle == null ? TAU : e.endAngle; while (t1 <= t0) t1 += TAU;
            const n = Math.max(8, Math.ceil((t1 - t0) / TAU * 96));
            for (let i = 0; i <= n; i++) { const t = t0 + (t1 - t0) * i / n; o.push(C.x + A.x * Math.cos(t) - A.y * r * Math.sin(t), C.y + A.y * Math.cos(t) + A.x * r * Math.sin(t)); }
            line(M, o, c); snap(M, C.x, C.y);
            break;
          }
          case 'SPLINE': {
            const cp = e.controlPoints || [], fp = e.fitPoints || [];
            const o = cp.length > 1 ? deBoor(cp, e.knots, e.degree || 3) : catmull(fp);
            line(M, o, c, !!(e.flag & 1) && fp.length > 2 && !cp.length);
            if (o.length > 1) { snap(M, o[0], o[1]); snap(M, o[o.length - 2], o[o.length - 1]); }
            break;
          }
          case 'SOLID': case 'TRACE': case '3DFACE': {
            const k = e.type === '3DFACE' ? [e.corner1, e.corner2, e.corner3, e.corner4] : [e.corner1, e.corner2, e.corner4, e.corner3];
            const pts = k.filter(Boolean).flatMap(p => [p.x, p.y]);
            if (e.type === '3DFACE') line(M, pts, c, true);
            else { const o = []; for (let i = 0; i < pts.length; i += 2) o.push(...tp(M, pts[i], pts[i + 1])); fills.push({ subs: [o], c, a: 1 }); }
            break;
          }
          case 'HATCH': {
            const subs = [];
            (e.boundaryPaths || []).forEach(bp => {
              let o = [];
              if (bp.vertices) o = bulgePts(bp.vertices, true);
              else (bp.edges || []).forEach(ed => {
                if (ed.type === 1 && ed.start) o.push(ed.start.x, ed.start.y, ed.end.x, ed.end.y);
                else if (ed.type === 2 && ed.center) {
                  let a0 = ed.startAngle, a1 = ed.endAngle;
                  if (ed.isCCW === false || ed.isCCW === 0) { a0 = -a0; a1 = -a1; }
                  while (a1 <= a0) a1 += TAU;
                  arcPts(o, ed.center.x, ed.center.y, ed.radius, a0, a1);
                }
              });
              if (o.length >= 6) { const t = []; for (let i = 0; i < o.length; i += 2) t.push(...tp(M, o[i], o[i + 1])); subs.push(t); }
            });
            if (subs.length) fills.push({ subs, c, a: e.solidFill ? 1 : .14 });
            break;
          }
          case 'TEXT':
            textEnt(e, e, M, c); break;
          case 'ATTRIB':
            if (!(e.flags & 1)) textEnt(e, e.text || e, M, c); break;
          case 'MTEXT': {
            const h = e.textHeight, ap = e.attachmentPoint || 1, ls = 1.66 * h * (e.lineSpacing || 1);
            const rows = mtext(e.text).split('\n');
            const rot = e.direction && (e.direction.x || e.direction.y) ? Math.atan2(e.direction.y, e.direction.x) : (e.rotation || 0);
            const ha = ['right', 'left', 'center'][ap % 3], vrow = Math.ceil(ap / 3);
            const n = rows.length, total = h + (n - 1) * ls;
            const P = e.insertionPoint, cs = Math.cos(rot), sn = Math.sin(rot);
            rows.forEach((s, i) => {
              // положение базовой линии строки относительно точки вставки (вверх — плюс)
              const dy = vrow === 1 ? -h - i * ls : vrow === 2 ? total / 2 - h - i * ls : (n - 1 - i) * ls;
              text(M, s, P.x - sn * dy, P.y + cs * dy, h, rot, c, ha, 'alphabetic');
            });
            break;
          }
          case 'INSERT': {
            const b = blocks[e.name]; if (!b || depth > 10) break;
            const bp = b.basePoint || { x: 0, y: 0 };
            const cols = Math.max(1, e.columnCount || 1), rws = Math.max(1, e.rowCount || 1);
            for (let i = 0; i < rws; i++) for (let j = 0; j < cols; j++) {
              const M2 = mul(mul(mul(mul(mul(M, ocs(e)), T(e.insertionPoint.x, e.insertionPoint.y)), R(e.rotation || 0)), T(j * (e.columnSpacing || 0), i * (e.rowSpacing || 0))), mul(Sc(e.xScale || 1, e.yScale || 1), T(-bp.x, -bp.y)));
              (b.entities || []).forEach(be => be.type !== 'ATTDEF' && ent(be, M2, c, depth + 1));
            }
            snap(M, e.insertionPoint.x, e.insertionPoint.y);
            (e.attribs || []).forEach(a => ent(a, M, c, depth + 1));
            break;
          }
          case 'DIMENSION': {
            const b = blocks[e.name];
            if (b && depth <= 10) (b.entities || []).forEach(be => ent(be, M, c, depth + 1));
            else if (e.textPoint && e.measurement != null) text(M, e.text || String(Math.round(e.measurement * 100) / 100), e.textPoint.x, e.textPoint.y, 2.5, 0, c, 'center', 'middle');
            break;
          }
          case 'LEADER':
            line(M, (e.vertices || []).flatMap(v => [v.x, v.y]), c); break;
        }
      } catch (err) { /* повреждённый объект пропускаем */ }
    }

    const src = model ? (model.entities || []) : (db.entities || []).filter(e => !e.ownerBlockRecordSoftId || e.ownerBlockRecordSoftId === (model && model.handle));
    src.forEach(e => e.type !== 'ATTDEF' && ent(e, I, null, 0));
    if (!lines.length && !fills.length && !texts.length) throw new Error('empty');

    // границы по рамкам объектов; объекты, улетевшие далеко от основной массы (частая беда DWG), не учитываем
    const boxes = [];
    const addBox = (p, n) => { let a = 1e30, b = 1e30, c = -1e30, d = -1e30; for (let i = 0; i < n; i += 2) { if (p[i] < a) a = p[i]; if (p[i] > c) c = p[i]; if (p[i + 1] < b) b = p[i + 1]; if (p[i + 1] > d) d = p[i + 1]; } if (a <= c) boxes.push([a, b, c, d]); };
    lines.forEach(l => addBox(l.p, l.p.length));
    fills.forEach(f => f.subs.forEach(s => addBox(s, s.length)));
    texts.forEach(t => boxes.push([t.x, t.y, t.x + t.h * t.s.length * .6, t.y + t.h]));
    const q = (a, f) => a[Math.min(a.length - 1, Math.max(0, Math.round((a.length - 1) * f)))];
    const cxs = boxes.map(b => (b[0] + b[2]) / 2).sort((a, b) => a - b), cys = boxes.map(b => (b[1] + b[3]) / 2).sort((a, b) => a - b);
    const span = Math.max(q(cxs, .75) - q(cxs, .25), q(cys, .75) - q(cys, .25), 1e-9) * 25;
    const lx = q(cxs, .25) - span, hx = q(cxs, .75) + span, ly = q(cys, .25) - span, hy = q(cys, .75) + span;
    let x0 = 1e30, y0 = 1e30, x1 = -1e30, y1 = -1e30;
    for (const b of boxes) {
      const cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2;
      if (boxes.length >= 8 && (cx < lx || cx > hx || cy < ly || cy > hy)) continue;
      if (b[0] < x0) x0 = b[0]; if (b[1] < y0) y0 = b[1]; if (b[2] > x1) x1 = b[2]; if (b[3] > y1) y1 = b[3];
    }
    const pad = Math.max(x1 - x0, y1 - y0) * .03 || 1; x0 -= pad; x1 += pad; y0 -= pad; y1 += pad;
    const S = 1600 / Math.max(x1 - x0, y1 - y0);
    const W = (x1 - x0) * S, H = (y1 - y0) * S;
    const X = x => (x - x0) * S, Y = y => (y1 - y) * S;

    // переводим всё в точки листа, считаем рамки для быстрого отсечения
    const L = lines.map(l => {
      const p = new Float32Array(l.p.length); let a = 1e30, b = 1e30, cc = -1e30, d = -1e30;
      for (let i = 0; i < p.length; i += 2) { const u = X(l.p[i]), v = Y(l.p[i + 1]); p[i] = u; p[i + 1] = v; if (u < a) a = u; if (u > cc) cc = u; if (v < b) b = v; if (v > d) d = v; }
      return { p, c: l.c, bb: [a, b, cc, d] };
    }).sort((m, n) => m.c < n.c ? -1 : m.c > n.c ? 1 : 0);
    const F = fills.map(f => ({ c: f.c, a: f.a, subs: f.subs.map(s => { const o = new Float32Array(s.length); for (let i = 0; i < s.length; i += 2) { o[i] = X(s[i]); o[i + 1] = Y(s[i + 1]); } return o; }) }));
    const TX = texts.map(t => ({ ...t, x: X(t.x), y: Y(t.y), h: t.h * S }));

    // сетка точек привязки
    const cell = 6, grid = new Map();
    for (let i = 0; i < snaps.length; i += 2) {
      const u = X(snaps[i]), v = Y(snaps[i + 1]); if (u < -50 || v < -50 || u > W + 50 || v > H + 50) continue;
      const k = Math.floor(u / cell) + ',' + Math.floor(v / cell);
      let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(u, v);
    }

    const ins = db.header && db.header.INSUNITS;
    const mmPerUnit = UNIT_MM[ins] || 1;
    return {
      W, H, lines: L, fills: F, texts: TX, grid, cell, count,
      unitsCode: UNIT_NAME[ins] ? ins : null, // null — единицы в файле не указаны, считаем миллиметры
      mmpp: mmPerUnit / S
    };
  }

  async function parse(bytes, isDxf) {
    const { W, L } = await lib();
    const T = W.Dwg_File_Type;
    let dwg = null;
    try {
      dwg = L.dwg_read_data(bytes, isDxf ? T.DXF : T.DWG);
      if (!dwg) throw new Error('read');
      return build(L.convert(dwg));
    } finally { try { dwg && L.dwg_free(dwg); } catch (e) {} }
  }

  /* ---------- отрисовка участка листа ---------- */
  function draw(ctx, d, sc, ox, oy, x1, y1, lwDev) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.setTransform(sc, 0, 0, sc, -ox * sc, -oy * sc);
    const vis = bb => !(bb[2] < ox || bb[0] > x1 || bb[3] < oy || bb[1] > y1);
    for (const f of d.fills) {
      ctx.globalAlpha = f.a; ctx.fillStyle = f.c; ctx.beginPath();
      for (const s of f.subs) { ctx.moveTo(s[0], s[1]); for (let i = 2; i < s.length; i += 2) ctx.lineTo(s[i], s[i + 1]); ctx.closePath(); }
      ctx.fill('evenodd');
    }
    ctx.globalAlpha = 1; ctx.lineWidth = lwDev / sc; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    let cur = null;
    ctx.beginPath();
    for (const l of d.lines) {
      if (!vis(l.bb)) continue;
      if (l.c !== cur) { if (cur) ctx.stroke(); ctx.beginPath(); ctx.strokeStyle = cur = l.c; }
      const p = l.p; ctx.moveTo(p[0], p[1]); for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
    }
    if (cur) ctx.stroke();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    for (const t of d.texts) {
      const px = t.h * sc; if (px < 3 || t.x < ox - t.h * t.s.length || t.x > x1 + t.h * t.s.length || t.y < oy - t.h * 4 || t.y > y1 + t.h * 4) continue;
      ctx.save(); ctx.translate((t.x - ox) * sc, (t.y - oy) * sc); ctx.rotate(-t.r); if (t.wf !== 1) ctx.scale(t.wf, 1);
      ctx.font = px.toFixed(1) + 'px Arial, sans-serif'; ctx.fillStyle = t.c; ctx.textAlign = t.ha; ctx.textBaseline = t.va;
      ctx.fillText(t.s, 0, 0); ctx.restore();
    }
  }

  /* ---------- привязка к ближайшей точке ---------- */
  function snapTo(d, p, R) {
    const c = d.cell, r = Math.ceil(R / c); let best = null, bd = R;
    const cx = Math.floor(p.x / c), cy = Math.floor(p.y / c);
    for (let i = cx - r; i <= cx + r; i++) for (let j = cy - r; j <= cy + r; j++) {
      const a = d.grid.get(i + ',' + j); if (!a) continue;
      for (let k = 0; k < a.length; k += 2) { const dd = Math.hypot(a[k] - p.x, a[k + 1] - p.y); if (dd < bd) { bd = dd; best = { x: a[k], y: a[k + 1] }; } }
    }
    return best;
  }

  return { parse, draw, snapTo, preload: () => lib().catch(() => {}) };
})();
