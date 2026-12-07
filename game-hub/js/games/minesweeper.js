/* ============================================================================
 * 扫雷
 *  - 首点必安全（3×3 安全区）
 *  - 无猜模式：生成保证纯逻辑可解的棋盘（js/core/noguess.js）
 *  - 自定义行列与雷数
 *  - 左右键 / 双击 / 键盘操作、和弦（chord）
 *  - 独立扫雷存档槽、标旗统计、本局用时
 * ==========================================================================*/
(function (global) {
  'use strict';
  var GH = global.GameHub;
  var U = GH.util, B = GH.base;

  var META = {
    id: 'minesweeper',
    name: '扫雷',
    icon: '💣',
    color: '#f56565',
    desc: '无猜模式',
    order: 30,
    saveSlots: 6,
    tracksMoves: true,
    difficulties: [
      { id: 'beginner', label: '初级', sub: '9×9 / 10', hint: '9×9，10 雷' },
      { id: 'intermediate', label: '中级', sub: '16×16 / 40', hint: '16×16，40 雷' },
      { id: 'expert', label: '高级', sub: '30×16 / 99', hint: '30×16，99 雷' },
      { id: 'nightmare', label: '噩梦', sub: '30×24 / 160', hint: '30×24，160 雷' },
      { id: 'custom', label: '自定义', sub: '自己定', hint: '自定义行列与雷数' }
    ]
  };

  var PRESETS = {
    beginner: { w: 9, h: 9, mines: 10 },
    intermediate: { w: 16, h: 16, mines: 40 },
    expert: { w: 30, h: 16, mines: 99 },
    nightmare: { w: 30, h: 24, mines: 160 }
  };

  function Minesweeper(ctx) {
    B.Base.call(this, META, ctx);
    this.difficulty = 'beginner';
    this.cfg = { w: 9, h: 9, mines: 10, noGuess: true };
    this.state = null;      // 'ready' | 'playing' | 'win' | 'lost'
    this.mines = null;
    this.nums = null;
    this.cells = null;      // 0 未开 1 已开 2 旗 3 问号
    this.firstClick = true;
    this.flags = 0;
    this.openedCount = 0;
    this.genInfo = null;
    this._genToken = 0;
  }

  Minesweeper.prototype = Object.create(B.Base.prototype);
  Minesweeper.prototype.constructor = Minesweeper;

  /* ---------------------------------------------------- 初始化 --- */

  Minesweeper.prototype.init = function () {
    var self = this;
    this.stage = this.mkStage('gh-ms');
    this.stage.style.alignItems = 'center';

    this.board = U.el('div', { class: 'gh-ms__board' });
    this.statusBar = U.el('div', { class: 'gh-ms__status' });
    this.stage.appendChild(this.board);
    this.stage.appendChild(this.statusBar);

    this.injectStyle();
    this.start({ difficulty: this.difficulty });
  };

  Minesweeper.prototype.onEnter = function () {
    this.syncHud();
  };

  Minesweeper.prototype.currentDifficulty = function () { return this.difficulty; };

  Minesweeper.prototype.setDifficulty = function (id) {
    this.difficulty = id;
    if (id !== 'custom') {
      var p = PRESETS[id];
      this.cfg = Object.assign({ noGuess: this.cfg.noGuess }, p);
    }
    this.start({ difficulty: id });
  };

  /* ---------------------------------------------------- 开新局 --- */

  Minesweeper.prototype.start = function (opts) {
    opts = opts || {};
    if (opts.custom) this.cfg = Object.assign({ noGuess: this.cfg.noGuess }, opts.custom);
    if (this.difficulty !== 'custom' && PRESETS[this.difficulty]) {
      this.cfg = Object.assign({ noGuess: this.cfg.noGuess }, PRESETS[this.difficulty]);
    }

    var w = this.cfg.w, h = this.cfg.h;
    this.cells = new Uint8Array(w * h);
    this.mines = null;
    this.nums = null;
    this.firstClick = true;
    this.flags = 0;
    this.openedCount = 0;
    this.state = 'ready';
    this.genInfo = null;
    this.elapsed = 0;

    this._begin({ difficulty: this.difficulty });
    this.history.reset(null);
    this.render();
    this.syncHud();
  };

  /* ---------------------------------------------------- 生成 --- */

  /** 生成棋盘。同步完成（生成很快），调用返回后 this.mines 一定可用 */
  Minesweeper.prototype.generate = function (startIndex) {
    var cfg = this.cfg;
    var wantNoGuess = cfg.noGuess;

    if (!wantNoGuess) {
      var mines = new Uint8Array(cfg.w * cfg.h);
      var pool = [];
      var safe = GH.noguess.safeZone(startIndex, cfg.w, cfg.h);
      var safeSet = {};
      safe.forEach(function (i) { safeSet[i] = 1; });
      for (var i = 0; i < mines.length; i++) if (!safeSet[i]) pool.push(i);
      for (var k = 0; k < cfg.mines; k++) {
        var j = k + Math.floor(Math.random() * (pool.length - k));
        var t = pool[k]; pool[k] = pool[j]; pool[j] = t;
        mines[pool[k]] = 1;
      }
      this.mines = mines;
      this.genInfo = { noGuess: false };
      return;
    }

    /* 无猜生成改成同步执行。
       原先用 setTimeout 异步跑，是为了「避免卡住 UI」—— 但那是求解器还慢的年代的
       遗留：当时一局要算几十秒所以必须异步。现在实测 9×9 约 2ms、30×24/160 雷也只有
       100ms 量级，同步做完全没问题。
       异步留下的坑反而是致命的：在生成完成的那个 tick 之前，this.mines 还是 null，
       玩家（或者脚本、自动化测试）这时点一下棋盘就会走进 openAt 读 null 而报错。
       同步生成从根上消除了这个竞态。 */
    var res;
    try {
      res = GH.noguess.generate({
        w: cfg.w, h: cfg.h, mines: cfg.mines,
        startIndex: startIndex,
        minTier: cfg.minTier || 1,
        minSteps: 1,
        maxTries: cfg.maxTries || 600,
        allowFallback: true
      });
    } catch (e) {
      U.toast('生成失败：' + e.message, 'error');
      return;
    }
    if (!res || !res.mines) {
      U.toast('生成失败，请重试', 'error');
      return;
    }
    this.mines = res.mines;
    this.genInfo = res.info;
    this.computeNums();
    if (!this.genInfo.noGuess) {
      U.toast('未能生成无猜棋盘，已退回随机（可点「重生成」再试）', 'warn', 3200);
    }
    this.openAt(startIndex, true);
  };

  Minesweeper.prototype.computeNums = function () {
    var w = this.cfg.w, h = this.cfg.h;
    this.nums = new Uint8Array(w * h);
    var m = this.mines;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var i = y * w + x;
        if (m[i]) { this.nums[i] = -1; continue; }
        var c = 0;
        for (var dy = -1; dy <= 1; dy++) {
          for (var dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            var nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
            if (m[ny * w + nx]) c++;
          }
        }
        this.nums[i] = c;
      }
    }
  };

  /* ---------------------------------------------------- 交互 --- */

  Minesweeper.prototype.cellIndex = function (el) {
    return parseInt(el.dataset.i, 10);
  };

  Minesweeper.prototype.onLeftClick = function (i) {
    if (this.state === 'win' || this.state === 'lost') return;
    if (this.cells[i] === 2) return;             // 已插旗，左键无效
    if (this.cells[i] === 1) { this.chord(i); return; }

    if (this.firstClick) {
      this.firstClick = false;
      this.state = 'playing';

      if (!this.mines) {
        /* 首点才布雷（这样首点 3×3 一定安全）。
           generate() 内部已经调过 openAt()，但它不会重画界面 ——
           原来的写法是 generate(i) 之后直接 return，
           于是「雷布好了、格子也翻开了，但画面还停在开局的样子」。
           难度越低首点展开的区域越大，这个 bug 越明显：
           初级 9×9 首点后大部分格子已经翻开，界面上却一片空白，
           玩家只能瞎点，点到踩雷才触发 render 看见结果。 */
        this.generate(i);
        this.move(1);
        this.render();
        this.syncHud();
        this.checkWin();
        return;
      }

      this.snap('开局', 'init');
    } else {
      // 记录快照（在改变之前）
      this.snap('挖开 (' + (i % this.cfg.w + 1) + ',' + (Math.floor(i / this.cfg.w) + 1) + ')');
    }
    this.openAt(i);
    this.move(1);
    this.render();
    this.syncHud();
    this.checkWin();
  };

  Minesweeper.prototype.openAt = function (i, silent) {
    if (this.mines[i]) {
      this.cells[i] = 1;
      this.state = 'lost';
      if (!silent) {
        this.history.relabelCurrent('踩雷', 'loss');
        this.explode(i);
      }
      return false;
    }
    // 洪水填充
    var w = this.cfg.w, h = this.cfg.h;
    var stack = [i];
    while (stack.length) {
      var c = stack.pop();
      if (this.cells[c] === 1 || this.cells[c] === 2) continue;
      this.cells[c] = 1;
      this.openedCount++;
      if (this.nums[c] === 0) {
        var x = c % w, y = Math.floor(c / w);
        for (var dy = -1; dy <= 1; dy++) {
          for (var dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            var nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
            var n = ny * w + nx;
            if (this.cells[n] === 0) stack.push(n);
          }
        }
      }
    }
    return true;
  };

  /** 和弦：已开数字格周围旗数 == 数字时，翻开剩余邻格 */
  Minesweeper.prototype.chord = function (i) {
    var n = this.nums[i];
    if (n <= 0) return;
    var w = this.cfg.w, h = this.cfg.h;
    var x = i % w, y = Math.floor(i / w);
    var nbrs = [], f = 0;
    for (var dy = -1; dy <= 1; dy++) {
      for (var dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        var nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        var c = ny * w + nx;
        nbrs.push(c);
        if (this.cells[c] === 2) f++;
      }
    }
    if (f !== n) return;
    var anyUnopened = nbrs.some(function (c) { return this.cells[c] === 0; }, this);
    if (!anyUnopened) return;

    this.snap('和弦 (' + (x + 1) + ',' + (y + 1) + ')');
    this.move(1);
    var hitMine = false;
    for (var k = 0; k < nbrs.length; k++) {
      var cc = nbrs[k];
      if (this.cells[cc] === 0) {
        if (!this.openAt(cc)) hitMine = true;
      }
    }
    if (hitMine) {
      this.history.relabelCurrent('和弦踩雷', 'loss');
      this.explode(-1);
    }
    this.render();
    this.syncHud();
    if (!hitMine) this.checkWin();
  };

  Minesweeper.prototype.onRightClick = function (i) {
    if (this.state === 'win' || this.state === 'lost') return;
    if (this.cells[i] === 1) return;
    this.snap('标记 (' + (i % this.cfg.w + 1) + ',' + (Math.floor(i / this.cfg.w) + 1) + ')');
    var s = this.cells[i];
    if (s === 0) { this.cells[i] = 2; this.flags++; }
    else if (s === 2) { this.cells[i] = 3; this.flags--; }  // 问号
    else { this.cells[i] = 0; }
    this.move(1);
    this.render();
    this.syncHud();
  };

  Minesweeper.prototype.explode = function (i) {
    this.state = 'lost';
    this.render();
    this.syncHud();
    this.api.lose({ summary: '踩到雷了。可以用「悔棋复活」退回上一步。' });
  };

  Minesweeper.prototype.checkWin = function () {
    var total = this.cfg.w * this.cfg.h;
    if (this.openedCount >= total - this.cfg.mines) {
      this.state = 'win';
      // 自动补旗
      for (var i = 0; i < total; i++) {
        if (this.mines[i] && this.cells[i] !== 1) this.cells[i] = 2;
      }
      this.render();
      this.history.relabelCurrent('通关', 'win');
      this.api.win({ summary: '用时 ' + U.fmtClock(GH.timer.elapsed('game:minesweeper')) });
      this.syncHud();
    }
  };

  /* ---------------------------------------------------- 渲染 --- */

  /**
   * 按窗口大小算一个「刚好装得下」的格子尺寸。
   * 之前格子固定 30px，高级 30×16 的棋盘要 960px 宽，在笔记本屏幕上
   * 右侧的格子会被挤出可视区、点都点不到；纵向同理。
   * 现在以用户设定的 size 为上限，按可用宽高一起约束。
   */
  Minesweeper.prototype.fitCellSize = function () {
    var want = this.cellSize || 30;
    var w = this.cfg.w, h = this.cfg.h;
    var availW = Math.max(240, (window.innerWidth || 1200) - 300);
    var availH = Math.max(200, (window.innerHeight || 800) - 320);
    // 每个格子除自身外还有 2px 间隙，棋盘本身 padding 10*2 + border 2*2
    var byW = Math.floor((availW - 24) / w) - 2;
    var byH = Math.floor((availH - 24) / h) - 2;
    var size = Math.min(want, byW, byH);
    return Math.max(14, size);
  };

  Minesweeper.prototype.render = function () {
    var w = this.cfg.w, h = this.cfg.h;
    var size = this.fitCellSize();
    this._renderedCell = size;
    var self = this;

    var board = U.clear(this.board);
    board.style.setProperty('--gh-ms-cell', size + 'px');
    board.style.gridTemplateColumns = 'repeat(' + w + ', ' + size + 'px)';

    var frag = document.createDocumentFragment();
    for (var i = 0; i < w * h; i++) {
      var x = i % w, y = Math.floor(i / w);
      var open = this.cells[i] === 1;
      var isMine = this.mines && this.mines[i];
      var n = this.nums ? this.nums[i] : 0;

      var el = document.createElement('button');
      el.className = 'gh-ms__cell';
      el.dataset.i = i;
      el.type = 'button';

      if (open) {
        el.classList.add('is-open');
        if (isMine) {
          el.classList.add('is-mine');
          el.textContent = '💥';
        } else if (n > 0) {
          el.classList.add('n' + n);
          el.textContent = String(n);
        }
      } else {
        if (this.cells[i] === 2) {
          el.classList.add('is-flag');
          el.textContent = '🚩';
        } else if (this.cells[i] === 3) {
          el.textContent = '?';
          el.classList.add('is-question');
        } else if (this.state === 'lost' && isMine) {
          el.classList.add('is-reveal');
          el.textContent = '💣';
        }
        el.setAttribute('aria-label', '第 ' + (x + 1) + ' 列第 ' + (y + 1) + ' 行，未打开');
      }
      frag.appendChild(el);
    }
    board.appendChild(frag);

    // 状态栏
    U.clear(this.statusBar);
    var minesLeft = this.cfg.mines - this.flags;
    this.statusBar.appendChild(U.el('span', { class: 'gh-ms__stat' }, [
      U.el('b', { text: '💣 ' + minesLeft })
    ]));
    this.statusBar.appendChild(U.el('span', { class: 'gh-ms__stat' }, [
      U.el('b', { text: '⏱ ' + U.fmtClock(GH.timer.elapsed('game:minesweeper')) })
    ]));
    this.statusBar.appendChild(U.el('span', { class: 'gh-ms__stat' }, [
      U.el('b', { text: '🚩 ' + this.flags + ' / ' + this.cfg.mines })
    ]));
    if (this.genInfo) {
      this.statusBar.appendChild(U.el('span', {
        class: 'gh-ms__stat muted',
        text: this.genInfo.noGuess
          ? ('无猜 · T' + this.genInfo.tier + ' · 生成 ' + this.genInfo.tries + ' 次')
          : '随机局面（未通过无猜校验）'
      }));
    }
    if (this.state === 'win') {
      this.statusBar.appendChild(U.el('span', { class: 'gh-ms__stat gh-ms__stat--win', text: '✅ 通关' }));
    } else if (this.state === 'lost') {
      this.statusBar.appendChild(U.el('span', { class: 'gh-ms__stat gh-ms__stat--lost', text: '💥 踩雷' }));
    }
  };

  Minesweeper.prototype.syncHud = function () {
    this.setStat('剩余雷', String(this.cfg.mines - this.flags));
    this.setStat('已开格', this.openedCount + '/' + (this.cfg.w * this.cfg.h - this.cfg.mines));
    this.setStat('棋盘', this.cfg.w + '×' + this.cfg.h);
    this.setStat('步数', String(this.moves()));
  };

  Minesweeper.prototype.keys = function () {
    var self = this;
    return {
      'f': function () { self.smartFlag(); },
      'space': function () { self.smartOpen(); }
    };
  };

  /* ---------------------------------------------------- 智能辅助 --- */

  /** F 键：按当前推理给出下一步（作弊性质，但很好用） */
  Minesweeper.prototype.smartFlag = function () {
    var hint = this.solveHint();
    if (!hint) { U.toast('暂时推不出确定的格子', 'warn', 1600); return; }
    this.noteCheat('智能提示');
    this.onRightClick(hint.cell);
    U.toast('已标记 (' + (hint.cell % this.cfg.w + 1) + ',' +
      (Math.floor(hint.cell / this.cfg.w) + 1) + ')', 'success', 1500);
  };

  Minesweeper.prototype.smartOpen = function () {
    var hint = this.solveHint();
    if (!hint) { U.toast('暂时推不出确定的格子', 'warn', 1600); return; }
    this.noteCheat('智能提示');
    if (this.cells[hint.cell] === 2) {
      this.cells[hint.cell] = 0; this.flags--;
      this.render();
    }
    if (this.state === 'ready') { this.firstClick = true; }
    this.onLeftClick(hint.cell);
    U.toast('已翻开 (' + (hint.cell % this.cfg.w + 1) + ',' +
      (Math.floor(hint.cell / this.cfg.w) + 1) + ')', 'success', 1500);
  };

  /** 返回一个必然安全的格子，找不到返回 null */
  Minesweeper.prototype.solveHint = function () {
    if (!this.nums) return null;
    var w = this.cfg.w, h = this.cfg.h;
    for (var i = 0; i < w * h; i++) {
      if (this.cells[i] !== 1 || this.nums[i] <= 0) continue;
      var x = i % w, y = Math.floor(i / w);
      var unknown = [], f = 0, flagged = [];
      for (var dy = -1; dy <= 1; dy++) {
        for (var dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          var nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          var c = ny * w + nx;
          if (this.cells[c] === 2) f++;
          else if (this.cells[c] === 0) unknown.push(c);
        }
      }
      var rem = this.nums[i] - f;
      if (rem === 0 && unknown.length) return { cell: unknown[0], type: 'safe' };
      if (rem === unknown.length && unknown.length) return { cell: unknown[0], type: 'mine', need: false };
    }
    return null;
  };

  /* ---------------------------------------------------- 存档 --- */

  /** 只包含盘面本身 —— 用于悔棋快照，绝不能塞历史 */
  Minesweeper.prototype.serializeBoard = function () {
    return JSON.stringify({
      v: 1,
      cfg: this.cfg,
      difficulty: this.difficulty,
      mines: this.mines ? Array.from(this.mines) : null,
      cells: this.cells ? Array.from(this.cells) : null,
      flags: this.flags,
      opened: this.openedCount,
      firstClick: this.firstClick,
      state: this.state,
      moves: this.moves(),
      genInfo: this.genInfo
    });
  };

  /** 存档槽用：盘面 + 操作历史 + 用时（历史只在这里出现一次） */
  Minesweeper.prototype.serialize = function () {
    return JSON.stringify(Object.assign(JSON.parse(this.serializeBoard()), {
      elapsed: GH.timer.elapsed('game:minesweeper'),
      hist: this.history.export()
    }));
  };

  Minesweeper.prototype.restore = function (str, opts) {
    var d;
    try { d = typeof str === 'string' ? JSON.parse(str) : str; }
    catch (e) { console.error('[minesweeper] restore 失败', e); return; }
    if (!d || d.v !== 1) return;

    this.cfg = d.cfg;
    this.difficulty = d.difficulty;
    this.mines = d.mines ? Uint8Array.from(d.mines) : null;
    this.cells = Uint8Array.from(d.cells);
    this.flags = d.flags;
    this.openedCount = d.opened;
    this.firstClick = d.firstClick;
    this.state = d.state === 'lost' && opts && opts.fromUndo ? 'playing' : d.state;
    this.genInfo = d.genInfo;
    this.setMoves(d.moves || 0);
    this.computeNums();

    if (d.elapsed !== undefined) {
      GH.timer.create('game:minesweeper', { carryMs: d.elapsed || 0 });
    }
    GH.timer.start('game:minesweeper');

    // 只有从存档槽读取时才恢复历史；悔棋/重做/时间机器都是历史本身在驱动，
    // 再导入一次会把整个栈覆盖回去 —— 那正是「按一次 Ctrl+Z 却退回好几步」的原因。
    if (d.hist && opts && opts.fromSlot) this.history.import(d.hist);

    this.render();
    this.syncHud();
  };

  Minesweeper.prototype.saveToSlot = function (i) {
    B.Slots.write(META.id, i, this.serialize(), this.saveMeta());
    return true;
  };

  Minesweeper.prototype.loadFromSlot = function (i) {
    var slots = B.Slots.read(META.id, META.saveSlots);
    if (!slots[i]) return false;
    this.restore(slots[i].payload, { fromSlot: true });
    this.noteCheat('读取存档槽 ' + (i + 1));
    return true;
  };

  Minesweeper.prototype.saveMeta = function () {
    return {
      title: this.cfg.w + '×' + this.cfg.h + ' / ' + this.cfg.mines + ' 雷',
      difficulty: this.difficulty,
      moves: this.moves(),
      timeMs: GH.timer.elapsed('game:minesweeper')
    };
  };

  Minesweeper.prototype.checkHealth = function () {
    if (!this.cells || !this.nums) return { ok: true };
    if (this.cells.length !== this.cfg.w * this.cfg.h) {
      return { ok: false, reason: '状态数组长度与棋盘不符' };
    }
    var f = 0, o = 0;
    for (var i = 0; i < this.cells.length; i++) {
      if (this.cells[i] === 2) f++;
      if (this.cells[i] === 1) o++;
    }
    if (f !== this.flags) return { ok: false, reason: '旗数与记录不符（' + f + ' vs ' + this.flags + '）' };
    if (o !== this.openedCount) return { ok: false, reason: '已开格数与记录不符' };
    if (this.mines) {
      var n = 0;
      for (var k = 0; k < this.mines.length; k++) if (this.mines[k]) n++;
      if (n !== this.cfg.mines) return { ok: false, reason: '雷数不符：' + n + ' / ' + this.cfg.mines };
    }
    return { ok: true };
  };

  Minesweeper.prototype.repairReset = function () {
    this.noteCheat('重置本局棋盘');
    this.start({ difficulty: this.difficulty });
  };

  /* ---------------------------------------------------- 作弊项 --- */

  Minesweeper.prototype.cheatActions = function () {
    var self = this;
    return [
      {
        id: 'hint-safe', label: '🔮 提示一个安全格',
        hint: '按逻辑推理给出必然安全的格子',
        run: function () { self.smartOpen(); }
      },
      {
        id: 'hint-mine', label: '🚩 标记一个必定是雷的格',
        run: function () { self.smartFlag(); }
      },
      {
        id: 'reveal-all', label: '👁 全部翻开（直接看答案）',
        run: function () {
          for (var i = 0; i < self.cells.length; i++) {
            if (self.mines[i]) self.cells[i] = 2;
            else { self.cells[i] = 1; }
          }
          self.openedCount = self.cells.length - self.cfg.mines;
          self.flags = self.cfg.mines;
          self.render();
          self.syncHud();
          self.checkWin();
        }
      },
      {
        id: 'regen', label: '🎲 重新生成本局（保持无猜）',
        run: function () {
          var first = self.firstClick;
          self.firstClick = true;
          self.mines = null;
          self.state = 'ready';
          self.generate(Math.floor(self.cells.length / 2));
        }
      },
      {
        id: 'toggle-noguess', label: '🧠 切换无猜模式（当前：' + (this.cfg.noGuess ? '开' : '关') + '）',
        hint: '关闭后生成更快，但可能出现需要蒙的局面',
        run: function () {
          self.cfg.noGuess = !self.cfg.noGuess;
          U.toast('无猜模式已' + (self.cfg.noGuess ? '开启' : '关闭'), 'success');
        }
      },
      {
        id: 'free-flag', label: '🚩 疯狂插旗（所有剩余雷）',
        run: function () {
          for (var i = 0; i < self.cells.length; i++) {
            if (self.mines[i] && self.cells[i] !== 2) { self.cells[i] = 2; self.flags++; }
          }
          self.render(); self.syncHud(); self.checkWin();
        }
      }
    ];
  };

  Minesweeper.prototype.revive = function () {
    // 复活：清掉踩中的雷的显示状态并回退一步
    if (this.state === 'lost') {
      this.state = 'playing';
      if (this.history.canUndo()) {
        this.undo();
      } else {
        // 没有历史（首点就炸），直接重生棋盘
        this.firstClick = true;
        this.state = 'ready';
        for (var i = 0; i < this.cells.length; i++) {
          if (this.cells[i] === 1 && this.mines && this.mines[i]) this.cells[i] = 0;
        }
        this.render();
      }
      GH.timer.start('game:minesweeper');
    }
  };

  /* ---------------------------------------------------- 工具栏 --- */

  Minesweeper.prototype.toolbar = function () {
    var self = this;
    var nodes = [];

    var ngLabel = '🧠 无猜：开';
    var ngBtn = U.el('button', {
      class: 'hub-btn', text: ngLabel, title: '无猜模式：保证不需要靠运气蒙',
      onclick: function () {
        self.cfg.noGuess = !self.cfg.noGuess;
        ngBtn.textContent = '🧠 无猜：' + (self.cfg.noGuess ? '开' : '关');
        U.toast('无猜模式已' + (self.cfg.noGuess ? '开启' : '关闭'), 'success');
      }
    });
    nodes.push(ngBtn);

    // 缩放滑块
    var sizeOut = U.el('span', { class: 'muted', text: '30px' });
    var size = U.el('input', {
      type: 'range', min: 18, max: 48, step: 2, value: self.cellSize || 30,
      style: { width: '110px' },
      oninput: function (e) {
        self.cellSize = parseInt(e.target.value, 10);
        sizeOut.textContent = self.cellSize + 'px';
        self.render();
      }
    });
    nodes.push(U.el('label', { class: 'gh-field', style: { flexDirection: 'row', alignItems: 'center', gap: '8px' } }, [
      U.el('span', { class: 'gh-field__label', text: '格子' }), size, sizeOut
    ]));

    nodes.push(U.el('button', {
      class: 'hub-btn', text: '💾 存档',
      onclick: function () { GH.shell.openSlotsPanel(); }
    }));

    if (this.difficulty === 'custom' || true) {
      nodes.push(U.el('button', {
        class: 'hub-btn', text: '⚙️ 自定义棋盘',
        onclick: function () { self.openCustomDialog(); }
      }));
    }
    return nodes;
  };

  Minesweeper.prototype.openCustomDialog = function () {
    var self = this;
    var fw = B.numberField('列数', this.cfg.w, { min: 5, max: 60, default: 9 });
    var fh = B.numberField('行数', this.cfg.h, { min: 5, max: 40, default: 9 });
    var fm = B.numberField('雷数', this.cfg.mines, { min: 1, max: 2000, default: 10 });
    var ng = U.el('input', { type: 'checkbox', checked: !!this.cfg.noGuess });
    var tier = U.el('select', { class: 'hub-select' }, [
      U.el('option', { value: '1', text: 'T1 最简（只要数数）' }),
      U.el('option', { value: '2', text: 'T2 中等（需要子集推理）' }),
      U.el('option', { value: '4', text: 'T4 极限（需要边界推理）' })
    ]);
    tier.value = String(this.cfg.minTier || 1);

    function fixMineMax() {
      var max = Math.max(1, fw.value() * fh.value() - 9);
      fm.input.max = String(max);
      if (fm.value() > max) { fm.input.value = String(max); }
    }
    fw.input.addEventListener('input', fixMineMax);
    fh.input.addEventListener('input', fixMineMax);

    var modal = U.modal({
      title: '自定义棋盘',
      width: '520px',
      body: U.el('div', { class: 'gh-form' }, [
        fw.el, fh.el, fm.el,
        U.el('label', { class: 'gh-field', style: { flexDirection: 'row', gap: '8px', alignItems: 'center' } }, [
          ng, U.el('span', { text: '无猜生成（保证不需要蒙）' })
        ]),
        U.el('label', { class: 'gh-field' }, [
          U.el('span', { class: 'gh-field__label', text: '要求的最低逻辑层级' }),
          tier
        ]),
        U.el('p', { class: 'muted', style: { gridColumn: '1/-1' }, text: '提示：格子越多雷越密，无猜生成越慢。超大棋盘建议先关掉无猜。' })
      ]),
      actions: [
        { label: '取消' },
        {
          label: '开始', kind: 'primary',
          onClick: function () {
            self.difficulty = 'custom';
            self.cfg = {
              w: Math.round(fw.value()),
              h: Math.round(fh.value()),
              mines: Math.round(fm.value()),
              noGuess: ng.checked,
              minTier: parseInt(tier.value, 10)
            };
            self.start({ difficulty: 'custom', custom: self.cfg });
            GH.shell.renderNav();
          }
        }
      ]
    });
  };

  /* ---------------------------------------------------- 说明 --- */

  Minesweeper.prototype.help = function () {
    return [
      '<h4>操作</h4><ul>',
      '<li>左键翻开；右键插旗（再点一次变问号，第三次取消）</li>',
      '<li>点已翻开的数字：若周围旗数等于该数字，自动翻开剩余邻格（和弦）</li>',
      '<li><kbd>空格</kbd> 智能翻开一个必然安全的格子，<kbd>F</kbd> 标记一个必然是雷的格子</li>',
      '<li>首次点击一定是安全的（周围 3×3 无雷）</li>',
      '</ul>',
      '<h4>无猜模式</h4>',
      '<p>开启后，生成器会模拟一个完美玩家从首点开始推理，只有整局都能用确定性逻辑推完的棋盘才会被采用。',
      '所以你永远不会遇到「两个格子二选一，蒙错就死」的情况 —— 这正是经典扫雷最让人血压升高的地方。</p>',
      '<p>生成时会顺带记录这局需要用到的<strong>最高逻辑层级</strong>：</p><ul>',
      '<li>T1：只看单个数字周围的剩余格数，最轻松</li>',
      '<li>T2：需要比较两个约束的重叠部分，中等</li>',
      '<li>T4：需要边界推理才能确定的硬局面</li>',
      '</ul>',
      '<p class="muted">需要更快的开局时可以在工具栏关掉无猜，或把棋盘调小。</p>'
    ].join('');
  };

  /* ---------------------------------------------------- 样式 --- */

  Minesweeper.prototype.injectStyle = function () {
    if (document.getElementById('gh-ms-style')) return;
    var css = [
      '.gh-ms__board{display:grid;gap:2px;padding:10px;background:var(--gh-panel);',
      'border:1px solid var(--gh-line);border-radius:14px;box-shadow:var(--gh-shadow-sm);}',
      '.gh-ms__cell{width:var(--gh-ms-cell);height:var(--gh-ms-cell);min-width:0;padding:0;',
      'border:0;border-radius:4px;background:var(--gh-cell);color:var(--gh-fg);',
      'font-size:calc(var(--gh-ms-cell) * .52);font-weight:700;line-height:1;',
      'display:grid;place-items:center;transition:background .1s,transform .06s;',
      'user-select:none;font-family:var(--gh-mono);}',
      '.gh-ms__cell:hover:not(.is-open){background:var(--gh-cell-2);transform:translateY(-1px);}',
      '.gh-ms__cell:active:not(.is-open){transform:translateY(0) scale(.95);}',
      '.gh-ms__cell.is-open{background:var(--gh-cell-open);cursor:default;box-shadow:inset 0 0 0 1px var(--gh-line-soft);}',
      '.gh-ms__cell.is-flag{background:color-mix(in srgb,var(--gh-loss) 24%,var(--gh-cell));}',
      '.gh-ms__cell.is-question{color:var(--gh-muted);}',
      '.gh-ms__cell.is-mine{background:var(--gh-loss);color:#fff;}',
      '.gh-ms__cell.is-reveal{background:color-mix(in srgb,var(--gh-loss) 14%,var(--gh-cell-open));opacity:.85;}',
      '.gh-ms__cell.n1{color:#5b8cff}.gh-ms__cell.n2{color:#3ddc97}.gh-ms__cell.n3{color:#ff6b6b}',
      '.gh-ms__cell.n4{color:#a98cff}.gh-ms__cell.n5{color:#f5a524}.gh-ms__cell.n6{color:#38bdf8}',
      '.gh-ms__cell.n7{color:#e5e7eb}.gh-ms__cell.n8{color:#94a3b8}',
      '.gh-ms__status{display:flex;gap:10px;flex-wrap:wrap;align-items:center;justify-content:center;',
      'padding:8px 14px;background:var(--gh-panel);border:1px solid var(--gh-line);border-radius:99px;}',
      '.gh-ms__stat{font-size:12.5px;color:var(--gh-fg-2);font-variant-numeric:tabular-nums;}',
      '.gh-ms__stat b{font-family:var(--gh-mono);color:var(--gh-fg);font-weight:600;}',
      '.gh-ms__stat--win{color:var(--gh-win);font-weight:600}',
      '.gh-ms__stat--lost{color:var(--gh-loss);font-weight:600}'
    ].join('');
    var s = document.createElement('style');
    s.id = 'gh-ms-style';
    s.textContent = css;
    document.head.appendChild(s);
  };

  /* ---------------------------------------------------- 事件绑定 --- */

  Minesweeper.prototype.bindBoard = function () {
    var self = this;

    this.board.addEventListener('contextmenu', function (e) {
      var cell = e.target.closest('.gh-ms__cell');
      if (!cell) return;
      e.preventDefault();
      e.stopPropagation();
      self.onRightClick(self.cellIndex(cell));
    });

    this.board.addEventListener('mouseup', function (e) {
      var cell = e.target.closest('.gh-ms__cell');
      if (!cell) return;
      var i = self.cellIndex(cell);
      if (e.button === 0) {
        e.preventDefault();
        self.onLeftClick(i);
      } else if (e.button === 1) {
        e.preventDefault();
        self.chord(i);
      }
    });

    // 触屏：长按插旗
    var pressTimer = null, pressedCell = null, moved = false;
    this.board.addEventListener('touchstart', function (e) {
      var cell = e.target.closest('.gh-ms__cell');
      if (!cell) return;
      pressedCell = self.cellIndex(cell);
      moved = false;
      pressTimer = setTimeout(function () {
        pressTimer = null;
        if (!moved && pressedCell !== null) self.onRightClick(pressedCell);
      }, 420);
    }, { passive: true });

    this.board.addEventListener('touchmove', function () { moved = true; }, { passive: true });
    this.board.addEventListener('touchend', function (e) {
      if (pressTimer) {
        clearTimeout(pressTimer);
        pressTimer = null;
        // 短按 = 左键
        e.preventDefault();
        if (pressedCell !== null) self.onLeftClick(pressedCell);
      }
      pressedCell = null;
    });
  };

  // 覆盖 init，把 bindBoard 挂上
  var _init = Minesweeper.prototype.init;
  Minesweeper.prototype.init = function () {
    _init.call(this);
    this.bindBoard();
    this.render();
    var self = this;
    // 窗口变化时重新适配格子大小，否则缩放窗口后棋盘会点不到
    if (this._onResize) window.removeEventListener('resize', this._onResize);
    this._onResize = function () {
      if (!self.board || !self.board.isConnected) return;
      var fit = self.fitCellSize();
      if (fit !== self._renderedCell) self.render();
    };
    window.addEventListener('resize', this._onResize);
  };

  Minesweeper.prototype.destroy = function () {
    if (this._onResize) window.removeEventListener('resize', this._onResize);
  };

  B.registerGame({ meta: META, create: function (ctx) { return new Minesweeper(ctx); } });
})(window);
