/* 关卡生成：程序化方块模型 + 贴在表面上的互相重叠的胶带（无限关卡，按关卡号确定性生成） */
(function () {
  const root = typeof window !== 'undefined' ? window : globalThis;
  const THREE = root.THREE;
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  const AX = [V(1, 0, 0), V(0, 1, 0), V(0, 0, 1)];

  const COLORS = ["#ff2d3f", "#ff8a1f", "#ffe600", "#22c55e", "#35d0ff", "#2f5bff", "#9b4dff", "#ff8fd0"];

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function shuffle(arr, rng) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = (rng() * (i + 1)) | 0;
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

  /* ---------- 模型 ---------- */
  const box = (x, y, z, w, h, d) => ({ c: [x, y, z], s: [w, h, d] });
  const HAND = [
    () => [box(0, 1, 0, 2, 2, 2)],                                                   // 方块
    () => [box(0, 1, 0, 3, 2, 2.4), box(0, 2.35, 0, 3.3, 0.7, 2.7), box(0.9, 3.0, 0.4, 0.6, 0.9, 0.6)], // 小屋
    () => [box(0, 1.9, 0, 2, 2.2, 1.4), box(-0.5, 0.4, 0, 0.7, 0.8, 0.7), box(0.5, 0.4, 0, 0.7, 0.8, 0.7),
           box(0, 3.55, 0, 1.4, 1.1, 1.2), box(-1.3, 1.9, 0, 0.6, 1.8, 0.7), box(1.3, 1.9, 0, 0.6, 1.8, 0.7),
           box(0, 4.4, 0, 0.2, 0.6, 0.2)],                                           // 机器人
    () => [0, 1, 2, 3].map(i => box(i - 1.5, (i + 1) * 0.4, 0, 1, (i + 1) * 0.8, 2.4)), // 楼梯
    () => [box(0, 1.5, 0, 1.1, 3, 1.1), box(0, 2.2, 0, 3, 1, 1.1)],                   // 十字
    () => [box(0, 0.9, 0, 2.2, 1.8, 2.2), box(0, 2.4, 0, 1.6, 1.2, 1.6), box(0, 3.45, 0, 1.1, 0.9, 1.1)], // 雪人
    () => [box(0, 0.8, 0, 2.6, 1.6, 1.4), box(1.0, 2.2, 0, 1.3, 1.2, 1.3), box(0.7, 3.05, 0.4, 0.35, 0.5, 0.35),
           box(1.3, 3.05, 0.4, 0.35, 0.5, 0.35), box(0.7, 3.05, -0.4, 0.35, 0.5, 0.35), box(1.3, 3.05, -0.4, 0.35, 0.5, 0.35),
           box(-1.45, 1.5, 0, 0.3, 1.2, 0.3)],                                       // 猫
    () => [box(-0.8, 1.0, 0, 2.6, 2, 1.8), box(1.2, 0.8, 0, 1.4, 1.6, 1.8),
           box(-1.4, 0.3, 1.05, 0.8, 0.6, 0.3), box(-1.4, 0.3, -1.05, 0.8, 0.6, 0.3),
           box(0.8, 0.3, 1.05, 0.8, 0.6, 0.3), box(0.8, 0.3, -1.05, 0.8, 0.6, 0.3)], // 卡车
    () => [box(-1, 1, 0, 2, 2, 2), box(1, 0.5, 0, 2, 1, 2), box(-1, 2.5, 0, 1, 1, 1)], // L 形
    () => [box(0, 0.5, 0, 4, 1, 1.6), box(0, 1.8, 0, 1.4, 1.6, 1.6), box(0, 3, 0, 2.6, 0.8, 1.6)], // T / 工字
  ];

  function boxesOverlap(a, b) {
    for (let k = 0; k < 3; k++) if (Math.abs(a.c[k] - b.c[k]) >= (a.s[k] + b.s[k]) / 2 - 1e-3) return false;
    return true;
  }
  function randomModel(rng) {
    const r = (a, b) => a + rng() * (b - a);
    const b0 = box(0, 0, 0, r(2, 3.2), r(1.6, 2.8), r(2, 3.2));
    b0.c[1] = b0.s[1] / 2;
    const bs = [b0];
    const target = 4 + ((rng() * 4) | 0);
    for (let tries = 0; bs.length < target + 1 && tries < 200; tries++) {
      const p = bs[(rng() * bs.length) | 0];
      const k = rng() < 0.45 ? 1 : (rng() < 0.5 ? 0 : 2);
      const sign = k === 1 ? 1 : (rng() < 0.5 ? -1 : 1);
      const s = [r(0.8, 2.2), r(0.8, 2.4), r(0.8, 2.2)];
      const c = [0, 0, 0];
      for (let j = 0; j < 3; j++) {
        if (j === k) c[j] = p.c[j] + sign * (p.s[j] / 2 + s[j] / 2);
        else if (j === 1) c[j] = p.c[1] - p.s[1] / 2 + s[1] / 2 + rng() * Math.max(0, p.s[1] - s[1]);
        else c[j] = p.c[j] + (rng() * 2 - 1) * (p.s[j] / 2) * 0.8;
      }
      const nb = { c, s };
      if (bs.some(o => boxesOverlap(o, nb))) continue;
      bs.push(nb);
    }
    return bs;
  }
  function normalize(bs) {
    const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
    for (const b of bs) for (let k = 0; k < 3; k++) {
      mn[k] = Math.min(mn[k], b.c[k] - b.s[k] / 2);
      mx[k] = Math.max(mx[k], b.c[k] + b.s[k] / 2);
    }
    const dim = Math.max(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]);
    const sc = 4.2 / dim;
    for (const b of bs) for (let k = 0; k < 3; k++) {
      b.c[k] = (b.c[k] - (mn[k] + mx[k]) / 2) * sc;
      b.s[k] *= sc;
    }
    return bs;
  }

  /* ---------- 几何 ---------- */
  function buildFaces(bs) {
    const faces = [], map = {};
    bs.forEach((b, bi) => {
      for (let k = 0; k < 3; k++) for (const sign of [1, -1]) {
        if (k === 1 && sign < 0) continue;            // 底面不贴
        const n = AX[k].clone().multiplyScalar(sign);
        const [ku, kv] = [0, 1, 2].filter(x => x !== k);
        const center = V(b.c[0], b.c[1], b.c[2]).addScaledVector(n, b.s[k] / 2);
        const f = { bi, k, sign, n, ku, kv, u: AX[ku].clone(), v: AX[kv].clone(), hu: b.s[ku] / 2, hv: b.s[kv] / 2, center, area: b.s[ku] * b.s[kv] };
        faces.push(f);
        map[bi * 6 + k * 2 + (sign > 0 ? 1 : 0)] = f;
      }
    });
    return { faces, map };
  }
  function inAnyBox(p, bs) {
    for (const b of bs) {
      if (Math.abs(p.x - b.c[0]) < b.s[0] / 2 - 1e-4 && Math.abs(p.y - b.c[1]) < b.s[1] / 2 - 1e-4 && Math.abs(p.z - b.c[2]) < b.s[2] / 2 - 1e-4) return true;
    }
    return false;
  }
  // 补丁(patch)：c 中心，a 长轴，b 宽轴，n 法线，hl/hw 半长/半宽
  function patchCovered(p, bs) {
    const pt = V(0, 0, 0);
    for (const ti of [-1, -0.5, 0, 0.5, 1]) for (const si of [-1, 0, 1]) {
      pt.copy(p.c).addScaledVector(p.a, p.hl * ti).addScaledVector(p.b, p.hw * si).addScaledVector(p.n, 0.03);
      if (inAnyBox(pt, bs)) return true;
    }
    return false;
  }
  // 同平面两矩形的重叠量（>0 重叠，数值为最小穿透深度）；不同平面返回 -1
  function overlapAmount(P, Q) {
    if (P.n.dot(Q.n) < 0.99) return -1;
    const d = Q.c.clone().sub(P.c);
    if (Math.abs(P.n.dot(d)) > 0.01) return -1;
    let min = 1e9;
    for (const ax of [P.a, P.b, Q.a, Q.b]) {
      const dist = Math.abs(d.dot(ax));
      const rP = P.hl * Math.abs(P.a.dot(ax)) + P.hw * Math.abs(P.b.dot(ax));
      const rQ = Q.hl * Math.abs(Q.a.dot(ax)) + Q.hw * Math.abs(Q.b.dot(ax));
      min = Math.min(min, rP + rQ - dist);
    }
    return min;
  }
  function tapesOverlap(A, B) {
    for (const p of A.patches) for (const q of B.patches) if (overlapAmount(p, q) > 0.001) return true;
    return false;
  }

  /* ---------- 胶带候选 ---------- */
  function pickAngle(rng) {
    const r = rng();
    if (r < 0.34) return 0;
    if (r < 0.68) return Math.PI / 2;
    if (r < 0.80) return Math.PI / 4;
    if (r < 0.90) return -Math.PI / 4;
    return (rng() * 2 - 1) * Math.PI / 2;
  }
  function candidate(ctx, rng, only) {
    const { faces, map, tapes, cum, total, boxes } = ctx;
    let face, bu = null, bv = null;
    if (only >= 0) {
      const fb = ctx.byBox[only];
      if (!fb.list.length) return null;
      const r = rng() * fb.total;
      face = fb.list[fb.list.length - 1];
      for (let i = 0; i < fb.cum.length; i++) if (r <= fb.cum[i]) { face = fb.list[i]; break; }
    } else if (tapes.length && rng() < 0.6) {
      const t = tapes[(rng() * tapes.length) | 0];
      const p = t.patches[(rng() * t.patches.length) | 0];
      face = p.face;
      const d = p.c.clone().sub(face.center);
      bu = d.dot(face.u); bv = d.dot(face.v);
    } else {
      const r = rng() * total;
      face = faces[faces.length - 1];
      for (let i = 0; i < cum.length; i++) if (r <= cum[i]) { face = faces[i]; break; }
    }
    const jit = () => (rng() * 2 - 1) * 0.8;
    const pu = bu !== null ? bu + jit() : (rng() * 2 - 1) * face.hu;
    const pv = bv !== null ? bv + jit() : (rng() * 2 - 1) * face.hv;
    const hw = Math.min(0.14 + rng() * 0.06, Math.min(face.hu, face.hv) - 0.06);
    if (hw < 0.07) return null;

    if (rng() < 0.24) {                         // 绕过棱的胶带
      const useU = rng() < 0.5, sg = rng() < 0.5 ? 1 : -1;
      const d = (useU ? face.u : face.v).clone().multiplyScalar(sg);
      const m = useU ? face.v : face.u;
      if (d.y < -0.5) return null;
      const hd = useU ? face.hu : face.hv, hm = useU ? face.hv : face.hu;
      const lat = clamp(useU ? pv : pu, -(hm - hw - 0.05), hm - hw - 0.05);
      if (hm - hw - 0.05 < 0) return null;
      const L1 = 0.5 + rng() * 0.9;
      if (L1 > 2 * hd - 0.1) return null;
      let L2 = 0.5 + rng() * 0.9;
      const sizeN = boxes[face.bi].s[face.k];
      L2 = Math.min(L2, sizeN - 0.1);
      if (L2 < 0.3) return null;
      const dk = useU ? face.ku : face.kv;
      const face2 = map[face.bi * 6 + dk * 2 + (sg > 0 ? 1 : 0)];
      if (!face2) return null;
      const E = face.center.clone().addScaledVector(d, hd).addScaledVector(m, lat);
      const p1 = { c: E.clone().addScaledVector(d, -L1 / 2), a: d.clone(), b: m.clone(), n: face.n.clone(), hl: L1 / 2, hw, endDir: d.clone(), face };
      const p2 = { c: E.clone().addScaledVector(face.n, -L2 / 2), a: face.n.clone().negate(), b: m.clone(), n: d.clone(), hl: L2 / 2, hw, endDir: face.n.clone(), face: face2 };
      return { patches: [p1, p2], wrap: true };
    }

    const th = pickAngle(rng);
    let hl = 0.45 + rng() * 0.8;
    const c = Math.cos(th), s = Math.sin(th);
    let eu, ev;
    for (let k = 0; k < 10; k++) {
      eu = Math.abs(c) * hl + Math.abs(s) * hw + 0.05; ev = Math.abs(s) * hl + Math.abs(c) * hw + 0.05;
      if (face.hu - eu >= 0 && face.hv - ev >= 0) break;
      hl *= 0.85;
    }
    if (hl < 0.22 || face.hu - eu < 0 || face.hv - ev < 0) return null;
    const qu = clamp(pu, -(face.hu - eu), face.hu - eu), qv = clamp(pv, -(face.hv - ev), face.hv - ev);
    const a = face.u.clone().multiplyScalar(c).addScaledVector(face.v, s);
    const b = face.u.clone().multiplyScalar(-s).addScaledVector(face.v, c);
    const ctr = face.center.clone().addScaledVector(face.u, qu).addScaledVector(face.v, qv);
    return { patches: [{ c: ctr, a, b, n: face.n.clone(), hl, hw, endDir: null, face }], wrap: false };
  }

  /* ---------- 关卡配置 ---------- */
  function levelConfig(L) {
    const reels = clamp(2 + Math.ceil(L * 0.42), 3, 24);
    const colors = Math.min(COLORS.length - 1, 3 + Math.floor((L - 1) / 6), reels);
    return { reels, colors };
  }

  function generate(L) {
    const rng = mulberry32((Math.imul(L, 0x9E3779B1) ^ 0x85ebca6b) >>> 0);
    let bs;
    if (L <= HAND.length) bs = HAND[L - 1]();
    else bs = rng() < 0.4 ? HAND[(rng() * HAND.length) | 0]() : randomModel(rng);
    bs = normalize(bs.map(b => ({ c: b.c.slice(), s: b.s.slice() })));
    const cfg = levelConfig(L);
    const { faces, map } = buildFaces(bs);
    const usable = faces.filter(f => f.area > 0.2);
    const cum = []; let total = 0;
    for (const f of usable) { total += f.area * (f.k === 1 ? 1.4 : 1); cum.push(total); }
    const byBox = bs.map(() => ({ list: [], cum: [], total: 0 }));
    for (const f of usable) { const fb = byBox[f.bi]; fb.total += f.area * (f.k === 1 ? 1.4 : 1); fb.list.push(f); fb.cum.push(fb.total); }
    const ctx = { faces: usable, map, boxes: bs, tapes: [], cum, total, byBox };

    const tapes = ctx.tapes;
    const tryAdd = only => {
      const cand = candidate(ctx, rng, only);
      if (!cand) return false;
      if (cand.patches.some(p => patchCovered(p, bs))) return false;
      for (const t of tapes) {
        for (const p of cand.patches) for (const q of t.patches) {
          const amt = overlapAmount(p, q);
          if (amt > 0 && amt < 0.07) return false;
        }
      }
      tapes.push(cand);
      return true;
    };
    // 先保证每个块上至少有一条胶带，贴不下的块直接去掉
    const order = shuffle(bs.map((_, i) => i), rng);
    for (const bi of order) for (let att = 0; att < 300; att++) if (tryAdd(bi)) break;
    const want = Math.max(cfg.reels * 3, Math.ceil(tapes.length / 3) * 3);
    for (let att = 0; att < 6000 && (tapes.length < want || tapes.length % 3); att++) tryAdd(rng() < 0.5 ? (rng() * bs.length) | 0 : -1);
    tapes.length = Math.floor(tapes.length / 3) * 3;
    shuffle(tapes, rng);
    tapes.forEach((t, i) => { t.id = i; t.layer = i; t.alive = true; t.patches.forEach(p => { p.box = bs[p.face.bi]; }); });
    const used = new Set();
    tapes.forEach(t => t.patches.forEach(p => used.add(p.box)));
    const finalBoxes = bs.filter(b => used.has(b));
    const pal = shuffle([0xe9e4d8, 0xd9dde6, 0xe6dcdc, 0xdbe6df, 0xe2dcec, 0xf0ead0], rng);
    finalBoxes.forEach((b, i) => { b.color = pal[i % pal.length]; });

    // 叠放深度
    tapes.forEach((t, i) => {
      let d = 0;
      for (let j = 0; j < i; j++) if (tapesOverlap(t, tapes[j])) d = Math.max(d, tapes[j].depth + 1);
      t.depth = d;
    });

    // 颜色与胶带卷队列
    const nReels = tapes.length / 3;
    const k = Math.min(cfg.colors, nReels);
    const palette = shuffle(COLORS.map((_, i) => i), rng).slice(0, k);
    const reelColors = [];
    for (let r = 0; r < nReels; r++) reelColors.push(r < k ? palette[r] : palette[(rng() * k) | 0]);
    const tokens = [];
    reelColors.forEach(c => tokens.push(c, c, c));
    shuffle(tokens, rng);
    tapes.forEach((t, i) => { t.color = tokens[i]; });
    const queue = shuffle(reelColors.slice(), rng);

    return { level: L, boxes: finalBoxes, tapes, queue, cfg };
  }

  root.TapeGen = { generate, COLORS, tapesOverlap, overlapAmount, levelConfig, patchCovered };
})();
