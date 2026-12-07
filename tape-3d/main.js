(function () {
  'use strict';
  const { generate, COLORS, tapesOverlap } = TapeGen;
  const TH = 0.02, BASE = 0.004;
  const $ = id => document.getElementById(id);
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

  /* ---------- three 场景 ---------- */
  const canvas = $('c');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8a98b0, 0.95));
  const dl = new THREE.DirectionalLight(0xffffff, 0.75);
  dl.position.set(3, 6, 5);
  scene.add(dl);
  const pitchG = new THREE.Group(), yawG = new THREE.Group();
  scene.add(pitchG); pitchG.add(yawG);

  let G = null, pickables = [], anims = [];
  let yaw = 0.7, pitch = 0.6, zoom = 1, modelR = 3, hint = false;
  let step = 0.016;

  function fitCamera() {
    const w = window.innerWidth, h = window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    const t = Math.tan(camera.fov * Math.PI / 360);
    const dV = modelR * 1.15 / (t * 0.5);
    const dH = modelR * 1.15 / (t * camera.aspect * 0.95);
    camera.position.set(0, 0.0, Math.max(dV, dH) / zoom);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
  }
  window.addEventListener('resize', fitCamera);
  canvas.addEventListener('wheel', e => { e.preventDefault(); zoom = clamp(zoom * (e.deltaY < 0 ? 1.08 : 0.926), 0.6, 2); fitCamera(); }, { passive: false });

  /* ---------- 构建关卡场景 ---------- */
  function patchQuat(p) {
    const b = p.b.clone();
    const m = new THREE.Matrix4().makeBasis(p.a, p.n, b);
    if (m.determinant() < 0) { b.negate(); m.makeBasis(p.a, p.n, b); }
    return new THREE.Quaternion().setFromRotationMatrix(m);
  }

  function buildScene(data) {
    while (yawG.children.length) yawG.remove(yawG.children[0]);
    pickables = [];
    let maxD = 0; data.tapes.forEach(t => { maxD = Math.max(maxD, t.depth); });
    step = clamp(0.2 / Math.max(1, maxD), 0.004, 0.016);

    let R = 0, minY = 1e9;
    for (const b of data.boxes) {
      const g = new THREE.BoxGeometry(b.s[0], b.s[1], b.s[2]);
      const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: b.color }));
      m.position.set(b.c[0], b.c[1], b.c[2]);
      m.userData.part = true;
      b.mesh = m;
      const ln = new THREE.LineSegments(new THREE.EdgesGeometry(g), new THREE.LineBasicMaterial({ color: 0x8c97ab }));
      m.add(ln);
      yawG.add(m); pickables.push(m);
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1])
        R = Math.max(R, Math.hypot(b.c[0] + sx * b.s[0] / 2, b.c[1] + sy * b.s[1] / 2, b.c[2] + sz * b.s[2] / 2));
      minY = Math.min(minY, b.c[1] - b.s[1] / 2);
    }
    modelR = R;
    const ped = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.95, R * 1.0, 0.14, 48), new THREE.MeshLambertMaterial({ color: 0x59678f }));
    ped.position.y = minY - 0.07;
    yawG.add(ped);

    for (const t of data.tapes) {
      const grp = new THREE.Group();
      const mat = new THREE.MeshBasicMaterial({ color: COLORS[t.color] });
      t.halos = [];
      const lift = BASE + t.depth * step;
      t.mat = mat; t.group = grp;
      for (const p of t.patches) {
        const ext = p.endDir ? lift + TH : 0;
        const geo = new THREE.BoxGeometry(2 * p.hl + ext, TH, 2 * p.hw);
        const mesh = new THREE.Mesh(geo, mat);
        const ctr = p.c.clone().addScaledVector(p.n, lift + TH / 2);
        if (p.endDir) ctr.addScaledVector(p.endDir, ext / 2);
        mesh.position.copy(ctr);
        mesh.quaternion.copy(patchQuat(p));
        mesh.userData.tape = t;
        mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.3 })));
        grp.add(mesh); pickables.push(mesh);
        const halo = new THREE.Mesh(new THREE.BoxGeometry(2 * p.hl + ext + 0.09, TH * 0.6, 2 * p.hw + 0.09), new THREE.MeshBasicMaterial({ color: 0xffffff }));
        halo.position.copy(ctr); halo.quaternion.copy(mesh.quaternion); halo.visible = false;
        grp.add(halo); t.halos.push(halo);
      }
      yawG.add(grp);
    }
  }

  /* ---------- 动画 ---------- */
  function addAnim(dur, update, end) { anims.push({ t0: performance.now(), dur, update, end }); }
  function tick(now) {
    for (let i = anims.length - 1; i >= 0; i--) {
      const a = anims[i];
      const p = Math.min(1, (now - a.t0) / a.dur);
      a.update(p);
      if (p >= 1) { anims.splice(i, 1); a.end && a.end(); }
    }
    yawG.rotation.y = yaw;
    pitchG.rotation.x = pitch;
    renderer.render(scene, camera);
    requestAnimationFrame(tick);
  }
  function shake(t) {
    const dir = t.patches[0].a;
    addAnim(300, p => { t.group.position.copy(dir).multiplyScalar(Math.sin(p * 28) * 0.06 * (1 - p)); }, () => t.group.position.set(0, 0, 0));
  }
  function flash(t) {
    addAnim(450, p => { if (t.alive) tint(t, 0.7 * (1 - p)); }, () => { if (t.alive) tint(t, 0); });
  }
  function peelAnim(t) {
    t.mat.transparent = true;
    const n = t.patches[0].n.clone();
    const a = t.patches[0].a.clone();
    addAnim(340, p => {
      const e = 1 - Math.pow(1 - p, 3);
      t.group.position.copy(n).multiplyScalar(0.9 * e).addScaledVector(a, 0.5 * e);
      t.mat.opacity = 1 - p;
    }, () => {
      yawG.remove(t.group);
      pickables = pickables.filter(m => m.userData.tape !== t);
      t.group.traverse(o => { if (o.geometry) o.geometry.dispose(); });
    });
  }

  /* ---------- 游戏规则 ---------- */
  function freeState(t) {
    const blockers = G.tapes.filter(o => o.alive && o.layer > t.layer && tapesOverlap(t, o));
    return { free: blockers.length === 0, blockers };
  }
  function tint(t, k) { t.mat.color.set(COLORS[t.color]).lerp(WHITE, k); }
  const WHITE = new THREE.Color(0xffffff);
  function applyHint() {
    if (!G) return;
    for (const t of G.tapes) {
      if (!t.alive) continue;
      const on = hint && freeState(t).free;
      t.halos.forEach(h => { h.visible = on; });
    }
  }

  function newReel(color) { return { id: G.reelSeq++, color, count: 0 }; }
  function settle() {
    let changed = true;
    while (changed) {
      changed = false;
      for (let i = G.reels.length - 1; i >= 0; i--) {
        if (G.reels[i].count >= 3) { G.reels.splice(i, 1); changed = true; sfx('done'); }
      }
      while (G.reels.length < G.reelCap && G.queue.length) { G.reels.push(newReel(G.queue.shift())); changed = true; }
      for (const r of G.reels) {
        for (let i = 0; i < G.slots.length && r.count < 3; i++) {
          if (G.slots[i] === r.color) { G.slots[i] = null; r.count++; changed = true; }
        }
      }
    }
  }

  function onTap(tape, x, y) {
    if (!G || G.over || !tape.alive) return;
    const st = freeState(tape);
    if (!st.free) { sfx('no'); shake(tape); st.blockers.forEach(flash); return; }
    tape.alive = false;
    peelAnim(tape);
    pruneBlocks(tape);
    sfx('peel');
    let targetEl = null;
    const reel = G.reels.find(r => r.color === tape.color && r.count < 3);
    if (reel) {
      targetEl = document.querySelector(`[data-rid="${reel.id}"]`);
      reel.count++;
    } else {
      const i = G.slots.indexOf(null);
      if (i >= 0) { G.slots[i] = tape.color; targetEl = document.querySelector(`[data-si="${i}"]`); }
    }
    flyChip(x, y, COLORS[tape.color], targetEl);
    settle();
    applyHint();
    updateTop();
    checkEnd();
  }

  // 一个块上的胶带全部撕光后，这个块就被拿掉
  function pruneBlocks(tape) {
    const boxes = new Set(tape.patches.map(p => p.box));
    for (const b of boxes) {
      if (b.removed) continue;
      if (G.tapes.some(t => t.alive && t.patches.some(p => p.box === b))) continue;
      b.removed = true;
      const m = b.mesh;
      m.material.transparent = true;
      m.children.forEach(c => { c.material.transparent = true; });
      addAnim(420, p => {
        const e = p * p;
        m.scale.setScalar(1 - 0.5 * e);
        m.position.y = b.c[1] - e * 1.2;
        m.material.opacity = 1 - e;
        m.children.forEach(c => { c.material.opacity = 1 - e; });
      }, () => { yawG.remove(m); pickables = pickables.filter(o => o !== m); });
      setTimeout(() => { pickables = pickables.filter(o => o !== m); }, 0);
    }
  }

  function checkEnd() {
    const alive = G.tapes.filter(t => t.alive).length;
    if (alive === 0 && G.slots.every(s => s === null)) {
      G.over = true;
      saveProgress(G.level);
      sfx('win');
      setTimeout(() => showModal(`<h2>🎉 通关！</h2><p>第 ${G.level} 关完成</p>
        <div class="row"><button class="big" data-act="next">下一关</button><button data-act="restart">重玩本关</button></div>`), 650);
    } else if (!G.slots.includes(null)) {
      G.over = true;
      sfx('lose');
      setTimeout(() => showModal(`<h2>😵 收纳位已满</h2><p>临时收纳位全部被占满，游戏结束</p>
        <div class="row"><button class="big" data-act="restart">重新开始</button><button data-act="slotContinue">免费加 1 个收纳位继续</button></div>`), 450);
    }
  }

  /* ---------- 进度 ---------- */
  function loadProgress() { try { return JSON.parse(localStorage.getItem('tapegame') || '{}'); } catch (e) { return {}; } }
  function saveProgress(level) {
    const p = loadProgress(); p.done = p.done || {}; p.done[level] = 1; p.last = level + 1;
    try { localStorage.setItem('tapegame', JSON.stringify(p)); } catch (e) { /* ignore */ }
  }

  /* ---------- HUD ---------- */
  function updateTop() {
    const alive = G.tapes.filter(t => t.alive).length;
    $('lv').textContent = `第 ${G.level} 关`;
    $('left').textContent = `剩余胶带 ${alive}`;
  }
  function render() {
    if (!G) return;
    $('reels').innerHTML = G.reels.map(r =>
      `<div class="reel" data-rid="${r.id}" style="--c:${COLORS[r.color]}"><div class="hole">${[0, 1, 2].map(i => `<i class="pip${i < r.count ? ' on' : ''}"></i>`).join('')}</div></div>`).join('') ||
      '<div class="reel empty"></div>';
    const q = G.queue.slice(0, 7);
    $('queue').innerHTML = G.queue.length ? '后续胶带卷 ' + q.map(c => `<b style="background:${COLORS[c]}"></b>`).join('') + (G.queue.length > 7 ? `+${G.queue.length - 7}` : '') : '没有更多胶带卷了';
    $('slots').innerHTML = G.slots.map((c, i) =>
      `<div class="slot${c !== null ? ' full' : ''}" data-si="${i}" ${c !== null ? `style="--c:${COLORS[c]}"` : ''}></div>`).join('');
    updateTop();
  }
  function flyChip(x, y, color, el) {
    const chip = document.createElement('div');
    chip.className = 'chip';
    chip.style.background = color;
    chip.style.left = x + 'px'; chip.style.top = y + 'px';
    document.body.appendChild(chip);
    let tx = window.innerWidth / 2, ty = 90;
    if (el) { const r = el.getBoundingClientRect(); tx = r.left + r.width / 2; ty = r.top + r.height / 2; }
    requestAnimationFrame(() => { chip.style.transform = `translate(${tx - x}px,${ty - y}px) scale(.7) rotate(${Math.random() * 40 - 20}deg)`; });
    setTimeout(() => { chip.remove(); render(); }, 320);
  }
  let toastT = 0;
  function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 1600);
  }
  function showModal(html) { const m = $('modal'); $('modalBox').innerHTML = html; m.classList.remove('hidden'); }
  function closeModal() { $('modal').classList.add('hidden'); }

  function levelGrid() {
    const p = loadProgress(); const done = p.done || {};
    let h = `<h2>选择关卡</h2><p>关卡无限生成，任意关卡都可直接进入</p>
      <div class="row"><input id="lvInput" type="number" min="1" value="${G.level}"><button data-act="go">进入</button></div><div class="grid">`;
    for (let i = 1; i <= 100; i++) h += `<button class="lvb${done[i] ? ' done' : ''}${i === G.level ? ' cur' : ''}" data-lv="${i}">${i}</button>`;
    h += '</div><div class="row"><button data-act="close">关闭</button></div>';
    showModal(h);
  }

  $('modal').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.lv) { loadLevel(+b.dataset.lv); return; }
    const act = b.dataset.act;
    if (act === 'next') loadLevel(G.level + 1);
    else if (act === 'restart') loadLevel(G.level);
    else if (act === 'close') closeModal();
    else if (act === 'go') loadLevel(+$('lvInput').value || 1);
    else if (act === 'slotContinue') { addSlot(true); }
    else if (act === 'help') closeModal();
  });
  function addSlot(fromLose) {
    if (G.slotCap >= 10) { toast('收纳位已达上限（10 个）'); return; }
    G.slotCap++; G.slots.push(null);
    if (fromLose) { G.over = false; closeModal(); }
    render(); toast('已增加 1 个收纳位');
  }
  function addReel() {
    if (G.over) return;
    if (!G.queue.length) { toast('没有更多胶带卷了'); return; }
    if (G.reelCap >= 8) { toast('场上胶带卷已达上限（8 个）'); return; }
    G.reelCap++; settle(); render(); checkEnd(); toast('已解锁一个新胶带卷');
  }
  $('btnReel').onclick = addReel;
  $('btnSlot').onclick = () => { if (G.over) return; addSlot(false); };
  $('btnRestart').onclick = () => loadLevel(G.level);
  $('btnLevels').onclick = levelGrid;
  $('btnHint').onclick = () => { hint = !hint; $('btnHint').classList.toggle('on', hint); applyHint(); };
  $('btnSnd').onclick = () => { muted = !muted; $('btnSnd').textContent = muted ? '🔇' : '🔊'; };

  /* ---------- 音效 ---------- */
  let actx = null, muted = false;
  function tone(f, dur, type, vol, when, f2) {
    const t0 = actx.currentTime + (when || 0);
    const o = actx.createOscillator(), g = actx.createGain();
    o.type = type; o.frequency.setValueAtTime(f, t0);
    if (f2) o.frequency.exponentialRampToValueAtTime(f2, t0 + dur);
    g.gain.setValueAtTime(vol, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g); g.connect(actx.destination); o.start(t0); o.stop(t0 + dur + 0.02);
  }
  function sfx(kind) {
    if (muted) return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      if (kind === 'peel') {
        const len = 0.18, buf = actx.createBuffer(1, actx.sampleRate * len, actx.sampleRate), d = buf.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
        const s = actx.createBufferSource(), f = actx.createBiquadFilter(), g = actx.createGain();
        f.type = 'highpass'; f.frequency.value = 2500; g.gain.value = 0.25;
        s.buffer = buf; s.connect(f); f.connect(g); g.connect(actx.destination); s.start();
      } else if (kind === 'no') tone(150, 0.12, 'square', 0.08, 0, 90);
      else if (kind === 'done') [660, 880, 1100].forEach((f, i) => tone(f, 0.15, 'sine', 0.12, i * 0.07));
      else if (kind === 'win') [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.25, 'triangle', 0.15, i * 0.12));
      else if (kind === 'lose') [330, 262, 196].forEach((f, i) => tone(f, 0.25, 'sawtooth', 0.08, i * 0.15));
    } catch (e) { /* ignore */ }
  }

  /* ---------- 输入：拖动旋转，点击撕胶带 ---------- */
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  function pick(cx, cy) {
    const r = canvas.getBoundingClientRect();
    ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hits = ray.intersectObjects(pickables, false);
    return hits.length ? (hits[0].object.userData.tape || null) : null;
  }
  let drag = null;
  canvas.addEventListener('pointerdown', e => {
    canvas.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, moved: false };
  });
  canvas.addEventListener('pointermove', e => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag.x = e.clientX; drag.y = e.clientY;
    if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 6) drag.moved = true;
    if (drag.moved) { yaw += dx * 0.01; pitch = clamp(pitch + dy * 0.008, -0.3, 1.45); }
  });
  canvas.addEventListener('pointerup', e => {
    if (drag && !drag.moved) { const t = pick(e.clientX, e.clientY); if (t) onTap(t, e.clientX, e.clientY); }
    drag = null;
  });
  canvas.addEventListener('pointercancel', () => { drag = null; });

  /* ---------- 加载关卡 ---------- */
  function loadLevel(L) {
    L = Math.max(1, Math.floor(L) || 1);
    anims.length = 0;
    const data = generate(L);
    G = { level: L, tapes: data.tapes, queue: data.queue.slice(), reels: [], slots: Array(5).fill(null), reelCap: 3, slotCap: 5, over: false, reelSeq: 0 };
    buildScene(data);
    yaw = 0.7; pitch = 0.6;
    settle(); render(); applyHint(); closeModal(); fitCamera();
    try { const p = loadProgress(); p.last = L; localStorage.setItem('tapegame', JSON.stringify(p)); } catch (e) { /* ignore */ }
  }
  window.__game = { loadLevel, get G() { return G; }, onTap, freeState };

  const qs = new URLSearchParams(location.search);
  const start = +qs.get('level') || loadProgress().last || 1;
  loadLevel(start);
  requestAnimationFrame(tick);
  if (!loadProgress().done && !qs.has('nohelp')) showModal(`<h2>撕胶带</h2>
    <p>拖动旋转模型，点击<b>没有被其他胶带压住</b>的胶带把它撕下；一个块上的胶带撕光后，这个块会被拿掉。<br>
    撕下的胶带进入同色胶带卷（每卷 3 份）；场上没有同色卷时进入临时收纳位，<b>收纳位全满即失败</b>。<br>
    撕光所有胶带即通关。两个道具可无限免费使用。</p>
    <div class="row"><button class="big" data-act="help">开始</button></div>`);
})();
