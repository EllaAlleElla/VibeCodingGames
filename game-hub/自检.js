/* ============================================================================
 * 自检脚本 —— 改完代码跑一下，确认没有把东西改坏
 *
 *   node 自检.js
 *
 * 需要先装一次 jsdom（只装一次，之后不用联网）：
 *   npm install jsdom --no-save
 *
 * 它做的事：
 *   1. 语法检查所有 js 文件
 *   2. 各生成器 / 求解器的正确性与性能
 *   3. 真实加载整个页面，逐个打开游戏、逐个打开面板
 *   4. 存档读写往返、统计计算、报告生成
 *
 * 这个文件不参与游戏运行，删掉也不影响。
 * ==========================================================================*/
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');

const ROOT = __dirname;
let pass = 0, fail = 0;
const failures = [];

function ok(name, info) {
  pass++;
  console.log('  ✓ ' + name + (info ? '  — ' + info : ''));
}
function bad(name, err) {
  fail++;
  failures.push(name);
  console.log('  ✗ ' + name + '  — ' + err);
}
function section(t) { console.log('\n' + t); }
function timed(fn) { const t = Date.now(); const r = fn(); return { r, ms: Date.now() - t }; }

const CORE = ['js/core/util.js', 'js/core/store.js', 'js/core/timer.js', 'js/core/stats.js',
  'js/core/history.js', 'js/core/report.js', 'js/core/game-base.js', 'js/core/noguess.js'];
const GAMES = ['js/games/minesweeper.js', 'js/games/sudoku.js', 'js/games/nonogram.js',
  'js/games/freecell.js', 'js/games/spider.js', 'js/games/pipes.js'];

/* ---------------------------------------------------------- 1. 语法检查 --- */
section('1. 语法检查');
const allJs = CORE.concat(GAMES, ['js/shell.js']);
for (const f of allJs) {
  const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
  try {
    new vm.Script(src, { filename: f });
    ok(f);
  } catch (e) {
    bad(f, e.message);
  }
}

/* ------------------------------------------------- 2. 纯算法（无 DOM） --- */
section('2. 生成器 / 求解器');

function makeAlgoCtx() {
  const s = {
    console, setTimeout, clearTimeout, setInterval, clearInterval,
    Math, Date, JSON, Promise, Object, Array, String, Number, Boolean, Error,
    isFinite, isNaN, Set, Map, Uint8Array, Int8Array,
    document: { readyState: 'complete', addEventListener() {}, removeEventListener() {},
      createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} },
        appendChild() {}, setAttribute() {}, addEventListener() {}, dataset: {}, querySelector: () => null, parentNode: null }),
      getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
      head: { appendChild() {} }, body: { appendChild() {} }, hasFocus: () => true, hidden: false },
    navigator: {},
    localStorage: (() => { const m = {}; return { getItem: k => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: k => { delete m[k]; } }; })(),
    Blob: function () {}, URL: { createObjectURL: () => '', revokeObjectURL() {} }, FileReader: function () {},
    requestAnimationFrame: f => setTimeout(f, 0), addEventListener() {}, removeEventListener() {}, print() {}
  };
  s.window = s; s.globalThis = s;
  vm.createContext(s);
  for (const f of CORE) vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), s, { filename: f });
  // 游戏模块只有顶层函数定义，加载它就能拿到 test 钩子，不需要真的建 DOM
  for (const f of ['js/games/freecell.js', 'js/games/spider.js', 'js/games/sudoku.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), s, { filename: f });
  }
  return s;
}

const A = makeAlgoCtx();
const NG = A.GameHub.noguess;

// 扫雷无猜
for (const cfg of [[9, 9, 10], [16, 16, 40], [30, 16, 99]]) {
  try {
    const start = Math.floor(cfg[1] / 2) * cfg[0] + Math.floor(cfg[0] / 2);
    const { r, ms } = timed(() => NG.generate({ w: cfg[0], h: cfg[1], mines: cfg[2], startIndex: start, maxTries: 400 }));
    if (!r.mines) { bad('无猜 ' + cfg[0] + 'x' + cfg[1], '未生成'); continue; }
    const v = NG.validate(r.mines, cfg[0], cfg[1], cfg[2]);
    const sim = NG.simulate(r.mines, cfg[0], cfg[1], start);
    if (!v.ok) bad('无猜 ' + cfg[0] + 'x' + cfg[1], v.reason);
    else if (!r.info.noGuess) bad('无猜 ' + cfg[0] + 'x' + cfg[1], '未通过无猜校验');
    else ok('无猜 ' + cfg[0] + 'x' + cfg[1] + '/' + cfg[2] + ' 雷', 'T' + r.info.tier + ' ' + r.info.tries + ' 次尝试 ' + ms + 'ms');
  } catch (e) { bad('无猜 ' + cfg[0] + 'x' + cfg[1], e.message); }
}

// 空当接龙：发牌合法性 + 求解器
const FC = A.GameHub.games.freecell.test;
try {
  const cols = FC.dealFromSeed(1);
  const flat = [];
  cols.forEach(c => c.forEach(x => flat.push(x.s * 13 + x.r)));
  const uniq = new Set(flat).size;
  if (flat.length !== 52 || uniq !== 52) bad('空当接龙发牌', '张数 ' + flat.length + ' 唯一 ' + uniq);
  else ok('空当接龙发牌', '52 张不重复，各列 ' + cols.map(c => c.length).join('/'));

  // 用固定牌局编号，结果可复现（不然每次跑出来不一样，没法判断有没有退化）
  const FIXED_SEEDS = [1, 2, 3, 617, 11982, 54321, 99999, 123456, 777777, 246810, 135791, 86420];
  let solved = 0;
  const failed = [];
  const { ms } = timed(() => {
    for (const seed of FIXED_SEEDS) {
      const c2 = FC.dealFromSeed(seed);
      const st = { free: [null, null, null, null], found: [0, 0, 0, 0], cols: c2 };
      if (FC.solve(st, { maxNodes: 400000, timeLimitMs: 1500 })) solved++;
      else failed.push(seed);
    }
  });
  // 求解器是限时搜索，少数难局超时属正常；低于半数就说明算法退化了
  if (solved >= 6) {
    ok('空当接龙求解器', solved + '/' + FIXED_SEEDS.length + ' 固定牌局判定为可解，共 ' + ms + 'ms' +
      (failed.length ? '（未搜到：#' + failed.join(' #') + '）' : ''));
  } else {
    bad('空当接龙求解器', '只解出 ' + solved + '/' + FIXED_SEEDS.length + '，算法可能退化了');
  }
} catch (e) { bad('空当接龙', e.message); }

// 蜘蛛纸牌：发牌合法性
const SP = A.GameHub.games.spider.test;
for (const suits of [1, 2, 4]) {
  try {
    const d = SP.deal(suits);
    const flat = [];
    d.cols.forEach(c => c.forEach(x => flat.push(x)));
    d.stock.forEach(x => flat.push(x));
    const fd = d.cols.reduce((a, c) => a + c.filter(x => x.faceDown).length, 0);
    if (flat.length !== 104) bad('蜘蛛 ' + suits + ' 花色发牌', '共 ' + flat.length + ' 张（应 104）');
    else if (fd !== 44) bad('蜘蛛 ' + suits + ' 花色发牌', '背面 ' + fd + ' 张（应 44）');
    else ok('蜘蛛 ' + suits + ' 花色发牌', '104 张，背面 44 张，牌堆 ' + d.stock.length + ' 张');
  } catch (e) { bad('蜘蛛 ' + suits + ' 花色', e.message); }
}

// 数独：生成速度与唯一解保证
try {
  const SD = A.GameHub.games.sudoku.test;
  // 先用一道已知答案的标准题校验引擎正确
  const std = '530070000600195000098000060800060003400803001700020006060000280000419005000080079';
  const expect = '534678912672195348198342567859761423426853791713924856961537284287419635345286179';
  const sol = SD.solve(std.split('').map(c => +c));
  if (!sol || sol.join('') !== expect) bad('数独求解器', '标准题答案不符');
  else if (SD.countSolutions(std.split('').map(c => +c), 2) !== 1) bad('数独唯一解判定', '标准题应判定唯一解');
  else ok('数独求解器', '标准题求解正确、唯一解判定正确');

  // 各难度：生成耗时 + 唯一解必须成立
  for (const d of ['easy', 'normal', 'medium', 'hard', 'expert', 'evil']) {
    let worst = 0, maxClues = 0, allUnique = true;
    const N = 5;
    for (let i = 0; i < N; i++) {
      const { r, ms } = timed(() => SD.generate(d));
      worst = Math.max(worst, ms);
      maxClues = Math.max(maxClues, r.clues);
      if (SD.countSolutions(r.puzzle, 2) !== 1) allUnique = false;
    }
    if (!allUnique) bad('数独生成 ' + d, '出现了非唯一解的题目');
    else if (worst > 3000) bad('数独生成 ' + d, '最慢 ' + worst + 'ms，太慢');
    else ok('数独生成 ' + d, '最多 ' + maxClues + ' 个提示数，最慢 ' + worst + 'ms');
  }
} catch (e) { bad('数独生成', e.message); }

// 数织 / 接水管：把算法片段单独拉出来跑
try {
  const ngSrc = fs.readFileSync(path.join(ROOT, 'js/games/nonogram.js'), 'utf8');
  const cut = ngSrc.slice(ngSrc.indexOf('function solveLine'), ngSrc.indexOf('/* ============================================ 游戏 ==='));
  const c2 = { console, Math, Int8Array, Uint8Array, Array, Object, Number, String, isNaN, Set };
  vm.createContext(c2);
  vm.runInContext(cut + '\n;this.__gen=generatePuzzle;this.__solveLine=solveLine;', c2, { filename: 'nonogram-algo' });

  /* 线条求解器是数织的核心，逻辑很绕（前缀可行性 + 逐格判定），
     所以用暴力枚举当参照物随机对拍，确保它推出的结论和穷举完全一致。 */
  (function verifyLineSolver() {
    const blocksOf = arr => {
      const out = []; let run = 0;
      for (const v of arr) { if (v) run++; else { if (run) out.push(run); run = 0; } }
      if (run) out.push(run);
      return out.length ? out : [0];
    };
    // 暴力：枚举 2^len 个完整解，筛出提示数匹配的，得到每格能否为填/空
    function brute(line, blocks, len) {
      const canOne = new Uint8Array(len), canZero = new Uint8Array(len);
      let found = false;
      for (let mask = 0; mask < (1 << len); mask++) {
        const cur = new Int8Array(len);
        for (let i = 0; i < len; i++) cur[i] = (mask >> i) & 1;
        let ok = true;
        for (let i = 0; i < len; i++) if (line[i] !== -1 && cur[i] !== line[i]) { ok = false; break; }
        if (!ok) continue;
        if (blocksOf(cur).join(',') !== blocks.join(',')) continue;
        found = true;
        for (let i = 0; i < len; i++) { if (cur[i] === 1) canOne[i] = 1; else canZero[i] = 1; }
      }
      if (!found) return null;
      const out = Int8Array.from(line);
      for (let i = 0; i < len; i++) {
        if (line[i] !== -1) continue;
        if (canOne[i] && !canZero[i]) out[i] = 1;
        else if (canZero[i] && !canOne[i]) out[i] = 0;
      }
      return out;
    }

    let cases = 0, mism = 0;
    for (let iter = 0; iter < 3000; iter++) {
      const len = 1 + Math.floor(Math.random() * 10);
      const blocks = [];
      let room = len;
      while (room > 0 && Math.random() < 0.6) {
        const b = 1 + Math.floor(Math.random() * Math.min(4, room));
        blocks.push(b);
        room -= b + 1;
      }
      if (!blocks.length) blocks.push(0);
      const line = new Int8Array(len);
      for (let i = 0; i < len; i++) {
        const r = Math.random();
        line[i] = r < 0.3 ? -1 : (r < 0.65 ? 0 : 1);
      }
      const mine = c2.__solveLine(len, blocks, Int8Array.from(line));
      const ref = brute(line, blocks, len);
      cases++;
      if (!ref) {
        if (mine.ok) mism++;
      } else {
        if (!mine.ok) mism++;
        else if ([...mine.line].join() !== [...ref].join()) mism++;
      }
    }
    if (mism === 0) ok('数织线条求解器（对拍暴力枚举）', cases + ' 例全部一致');
    else bad('数织线条求解器', cases + ' 例中有 ' + mism + ' 例与暴力枚举不符');
  })();

  for (const n of [5, 10, 15, 20, 25]) {
    const { r, ms } = timed(() => c2.__gen(n, n, 0.55, 120, true));
    if (!r) bad('数织 ' + n + 'x' + n, '未生成纯逻辑可解局面');
    else ok('数织 ' + n + 'x' + n, r.tries + ' 次尝试 ' + ms + 'ms');
  }
} catch (e) { bad('数织生成', e.message); }

try {
  const ppSrc = fs.readFileSync(path.join(ROOT, 'js/games/pipes.js'), 'utf8');
  const cut = ppSrc.slice(ppSrc.indexOf('var UP = 1'), ppSrc.indexOf('/* ============================================ 游戏 ==='));
  const c3 = { console, Math, Uint8Array, Array, Object, Number, String, Set, isNaN };
  vm.createContext(c3);
  vm.runInContext(cut + '\n;this.__tree=randomSpanningTree;this.__masks=masksFromTree;this.__extra=addExtraLinks;'
    + 'this.__rot=rotateMask;this.__period=rotationPeriod;', c3, { filename: 'pipes-algo' });
  for (const n of [5, 10, 14, 20]) {
    const { r, ms } = timed(() => {
      const e = c3.__tree(n, n);
      const m = c3.__masks(n, n, e);
      c3.__extra(m, n, n, e, 0.22);
      return { e, m };
    });
    if (r.e.size !== n * n - 1) bad('接水管 ' + n + 'x' + n, '生成树边数 ' + r.e.size + '（应 ' + (n * n - 1) + '）');
    else ok('接水管 ' + n + 'x' + n, n * n - 1 + ' 条边 ' + ms + 'ms');
  }
} catch (e) { bad('接水管生成', e.message); }

/* ------------------------------------------------- 3. 完整页面（jsdom） --- */
section('3. 完整页面加载');

let JSDOM;
try { JSDOM = require('jsdom').JSDOM; }
catch (e) {
  console.log('  跳过：未安装 jsdom。先运行  npm install jsdom --no-save');
}

if (JSDOM) {
  const dom = new JSDOM(
    '<!DOCTYPE html><html><body><div id="gh-app" class="gh-app"></div>' +
    '<div id="hub-modal-root"></div><div id="hub-toast-root"></div></body></html>',
    { url: 'http://localhost/', runScripts: 'dangerously', pretendToBeVisual: true });
  const w = dom.window, d = w.document;
  const jsErrors = [];
  w.addEventListener('error', e => jsErrors.push(e.message));

  try {
    for (const f of CORE.concat(GAMES, ['js/shell.js'])) {
      w.eval(fs.readFileSync(path.join(ROOT, f), 'utf8'));
    }
    ok('脚本加载', CORE.length + GAMES.length + 1 + ' 个文件');
  } catch (e) { bad('脚本加载', e.message); }

  try {
    w.GameHub.shell.boot();
    const nav = d.querySelectorAll('.gh-navitem').length;
    const chips = d.querySelectorAll('.gh-chip').length;
    const content = d.querySelector('.gh-content');
    if (!content) bad('骨架渲染', '找不到 .gh-content');
    else ok('骨架渲染', nav + ' 个侧边栏项，' + chips + ' 个状态芯片');
  } catch (e) { bad('骨架渲染', e.message); }

  // 逐个打开游戏
  for (const id of Object.keys(w.GameHub.games)) {
    try {
      w.GameHub.shell.openGame(id, { force: true });
      const inst = w.GameHub.shell.current.instance;
      const title = d.querySelector('.gh-topbar__title h1').textContent.trim();
      const btns = d.querySelectorAll('.gh-toolbar .hub-btn').length;
      if (!inst.stage) bad('打开 ' + id, '游戏没有 stage（init 没跑？）');
      else ok('打开 ' + id, title + '，' + btns + ' 个工具栏按钮');
    } catch (e) { bad('打开 ' + id, e.message); }
  }

  // 逐个打开面板
  for (const p of ['stats', 'report', 'data', 'settings', 'help']) {
    try {
      w.GameHub.shell.openPanel(p);
      const cards = d.querySelectorAll('.hub-card').length;
      if (!cards) bad('面板 ' + p, '没有渲染出任何卡片');
      else ok('面板 ' + p, cards + ' 个卡片');
    } catch (e) { bad('面板 ' + p, e.message); }
  }

  // 统计与存档
  try {
    const S = w.GameHub.store;
    S.addRecord({ gameId: '_t', gameName: '测试', durationMs: 10000, result: 'win', moves: 10 });
    S.addRecord({ gameId: '_t', gameName: '测试', durationMs: 5000, result: 'loss', moves: 5 });
    S.addRecord({ gameId: '_t', gameName: '测试', durationMs: 8000, result: 'win', moves: 8 });
    w.GameHub.stats.invalidate();
    const g = w.GameHub.stats.forGame('_t');
    if (g.sessions !== 3 || g.wins !== 2 || g.losses !== 1) bad('统计计算', JSON.stringify({ s: g.sessions, w: g.wins, l: g.losses }));
    else ok('统计计算', '3 局 2 胜 1 负，胜率 ' + (g.winRate * 100).toFixed(0) + '%，最高连胜 ' + g.bestStreak + '，平均 ' + Math.round(g.avgMs) + 'ms');

    const dump = S.exportAll();
    S.importAll(dump, false);
    if (S.records().length !== 3) bad('导出导入往返', '记录数 ' + S.records().length + '（应 3）');
    else ok('导出导入往返', dump.length + ' 字节');

    const h = w.GameHub.report.buildHtml();
    if (!h.includes('<html') || h.length < 3000) bad('数据报告', '长度 ' + h.length);
    else ok('数据报告', h.length + ' 字节 HTML');
  } catch (e) { bad('统计/存档', e.message); }

  // 作弊与修复接口
  try {
    w.GameHub.shell.openGame('minesweeper', { force: true });
    const ms = w.GameHub.shell.current.instance;
    const cheats = ms.cheatActions();
    const health = ms.checkHealth();
    const repair = w.GameHub.history.repair(ms, {});
    if (!cheats.length) bad('作弊/修复接口', '扫雷没有作弊项');
    else ok('作弊/修复接口', cheats.length + ' 个作弊项，自检=' + (health.ok ? '通过' : '异常') + '，修复流程=' + (repair.ok ? '成功' : '待定'));
  } catch (e) { bad('作弊/修复接口', e.message); }

  if (jsErrors.length) bad('运行时错误', jsErrors.slice(0, 3).join(' | '));
  else ok('运行时无错误');
}

/* ------------------------------------------------------------- 汇总 --- */
console.log('\n' + '='.repeat(52));
console.log(fail === 0
  ? '全部通过：' + pass + ' 项'
  : pass + ' 项通过，' + fail + ' 项失败：\n  - ' + failures.join('\n  - '));
console.log('='.repeat(52));
process.exit(fail ? 1 : 0);
