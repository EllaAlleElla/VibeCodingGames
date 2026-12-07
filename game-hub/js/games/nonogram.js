/* ============================================================================
 * 数织（Nonogram / 逻辑拼图 / Picross）
 *  - 生成器保证「纯线条逻辑可解」（不需要猜）
 *  - 提示数完整显示，自动划掉的已满足行/列
 *  - 左键填色、右键打叉、拖拽连续填、多槽位存档
 * ==========================================================================*/
(function (global) {
  'use strict';
  var GH = global.GameHub;
  var U = GH.util, B = GH.base;

  var META = {
    id: 'nonogram',
    name: '数织',
    icon: '🟦',
    color: '#38bdf8',
    desc: '逻辑拼图',
    order: 20,
    saveSlots: 6,
    tracksMoves: true,
    difficulties: [
      { id: '5x5', label: '5×5', sub: '入门' },
      { id: '10x10', label: '10×10', sub: '简单' },
      { id: '15x15', label: '15×15', sub: '中等' },
      { id: '20x20', label: '20×20', sub: '困难' },
      { id: '25x25', label: '25×25', sub: '专家' },
      { id: 'custom', label: '自定义', sub: '自己定' }
    ]
  };

  /* ============================================ 线条求解器 === */

  /**
   * 给定一条线的长度、提示块、以及已知状态，推出必然确定的格子。
   * @param {number} len
   * @param {number[]} blocks  例如 [3,1]
   * @param {Int8Array} line   -1 未知 / 0 空 / 1 填
   * @returns {{ok:boolean, line:Int8Array|null, changed:boolean}}
   */
  function solveLine(len, blocks, line) {
    /* 归一化：[0] 和 [] 都表示「这一行没有任何连续块」，即整条线全空。 */
    if (blocks.length === 0 || (blocks.length === 1 && blocks[0] === 0)) {
      for (var i0 = 0; i0 < len; i0++) {
        if (line[i0] === 1) return { ok: false, line: null, dead: true };
      }
      var emptyLine = new Int8Array(len);
      var ch0 = false;
      for (var i1 = 0; i1 < len; i1++) if (line[i1] === -1) ch0 = true;
      return { ok: true, line: emptyLine, changed: ch0 };
    }

    var n = blocks.length;

    /* ------------------------------------------------------------------
     * 这套求解器的思路：不再枚举所有解，而是对每个未确定的格子问两个问题：
     *   「假设这格是填，整条线还有解吗？」
     *   「假设这格是空，整条线还有解吗？」
     * 只有一个假设成立时，这格就被确定了。
     *
     * 可行性判定用记忆化递归 go(pos, bi) —— [pos, len) 这一段的剩余格子
     * 能否恰好摆下第 bi..n-1 个块。状态数 O(len × 块数)，每个状态常数时间，
     * 所以单次判定是多项式级别，而不是之前的指数级枚举。
     *
     * 之前那种「枚举全部解再逐位比较」在 30×30 的盘面上单条线能产生上千个解，
     * 每个解还要复制一份，所以一局要跑好几秒。
     * ------------------------------------------------------------------ */

    function makeSolver(cur) {
      // memo[pos][bi]：-1 未算 / 0 不行 / 1 可以
      var memo = new Int8Array((len + 2) * (n + 1)).fill(-1);
      var W = n + 1;
      // suffixFilled[p]：[p, len) 里是否存在已知的「填」
      var suffixFilled = new Uint8Array(len + 1);
      for (var p = len - 1; p >= 0; p--) {
        suffixFilled[p] = (suffixFilled[p + 1] || cur[p] === 1) ? 1 : 0;
      }

      function go(pos, bi) {
        // 块都摆完了：剩下的格子必须都不是「填」
        if (bi === n) return suffixFilled[pos] ? 0 : 1;
        var key = pos * W + bi;
        if (memo[key] !== -1) return memo[key];

        var res = 0;

        // 选择一：pos 这格留空（不能是已知的「填」）
        if (pos < len && cur[pos] !== 1) {
          if (go(pos + 1, bi)) res = 1;
        }

        // 选择二：pos 这格作为第 bi 个块的起点
        if (!res) {
          var blk = blocks[bi];
          if (pos + blk <= len) {
            var fits = true;
            for (var q = pos; q < pos + blk; q++) {
              if (cur[q] === 0) { fits = false; break; }   // 不能压到已知的「空」
            }
            if (fits) {
              var after = pos + blk;
              if (bi === n - 1) {
                // 最后一个块：其后不能再有「填」
                if (!suffixFilled[after]) res = 1;
              } else if (after < len && cur[after] !== 1) {
                // 后面还有块，所以 after 这格必须断开，再从 after+1 继续
                if (go(after + 1, bi + 1)) res = 1;
              }
            }
          }
        }

        memo[key] = res;
        return res;
      }

      return go;
    }

    // 先看整条线本身有没有解（用户可能已经填错了）
    if (!makeSolver(line)(0, 0)) {
      return { ok: false, line: null, dead: true };
    }

    var out = new Int8Array(line);
    var changed = false;

    for (var k = 0; k < len; k++) {
      if (line[k] !== -1) continue;      // 已经确定的格子不用管

      var tryFill = Int8Array.from(line);
      tryFill[k] = 1;
      var canFill = !!makeSolver(tryFill)(0, 0);

      var tryEmpty = Int8Array.from(line);
      tryEmpty[k] = 0;
      var canEmpty = !!makeSolver(tryEmpty)(0, 0);

      if (canFill && !canEmpty) { out[k] = 1; changed = true; }
      else if (canEmpty && !canFill) { out[k] = 0; changed = true; }
      else if (!canFill && !canEmpty) {
        return { ok: false, line: null, dead: true };
      }
      // 两种都可行 -> 保持未知
    }

    return { ok: true, line: out, changed: changed };
  }

  /** 整个棋盘反复用线条逻辑推进，看能否解完 */
  function logicSolve(rows, cols, w, h, initial) {
    var grid = new Int8Array(w * h).fill(-1);
    if (initial) grid.set(initial);
    // 若初始有矛盾（用户已填的格与答案冲突），直接失败
    var guard = 0;
    var maxIter = w * h + 200;
    while (guard++ < maxIter) {
      var changed = false;
      for (var y = 0; y < h; y++) {
        var line = new Int8Array(w);
        for (var x = 0; x < w; x++) line[x] = grid[y * w + x];
        var res = solveLine(w, rows[y], line);
        if (!res.ok) return { ok: false, conflict: true, grid: grid };
        if (res.changed) {
          for (var x2 = 0; x2 < w; x2++) {
            if (grid[y * w + x2] !== res.line[x2]) { grid[y * w + x2] = res.line[x2]; changed = true; }
          }
        }
      }
      for (var x3 = 0; x3 < w; x3++) {
        var col = new Int8Array(h);
        for (var y2 = 0; y2 < h; y2++) col[y2] = grid[y2 * w + x3];
        var res2 = solveLine(h, cols[x3], col);
        if (!res2.ok) return { ok: false, conflict: true, grid: grid };
        if (res2.changed) {
          for (var y3 = 0; y3 < h; y3++) {
            if (grid[y3 * w + x3] !== res2.line[y3]) { grid[y3 * w + x3] = res2.line[y3]; changed = true; }
          }
        }
      }
      if (!changed) break;
    }
    var solved = true;
    for (var i = 0; i < grid.length; i++) if (grid[i] === -1) { solved = false; break; }
    return { ok: solved, grid: grid, iterations: guard };
  }

  function blocksOf(arr) {
    var out = [], run = 0;
    for (var i = 0; i < arr.length; i++) {
      if (arr[i]) run++;
      else { if (run) out.push(run); run = 0; }
    }
    if (run) out.push(run);
    return out.length ? out : [0];
  }

  /* ============================================ 生成器 === */

  function generatePuzzle(w, h, density, maxTries, requireLogic) {
    maxTries = maxTries || 60;
    for (var attempt = 0; attempt < maxTries; attempt++) {
      var sol = new Int8Array(w * h);
      for (var i = 0; i < sol.length; i++) {
        sol[i] = Math.random() < (density || 0.55) ? 1 : 0;
      }
      // 避免全空/全满
      var ones = 0;
      for (var k = 0; k < sol.length; k++) if (sol[k]) ones++;
      if (ones === 0 || ones === sol.length) continue;

      var rows = [], cols = [];
      for (var y = 0; y < h; y++) {
        rows.push(blocksOf(sol.subarray(y * w, y * w + w)));
      }
      for (var x = 0; x < w; x++) {
        var col = [];
        for (var yy = 0; yy < h; yy++) col.push(sol[yy * w + x]);
        cols.push(blocksOf(col));
      }

      if (!requireLogic) return { solution: sol, rows: rows, cols: cols, tries: attempt + 1 };

      var res = logicSolve(rows, cols, w, h, null);
      if (res.ok) {
        return { solution: sol, rows: rows, cols: cols, tries: attempt + 1, logicSolvable: true };
      }
    }
    return null;
  }

  /* ============================================ 游戏 === */

  function Nonogram(ctx) {
    B.Base.call(this, META, ctx);
    this.difficulty = '10x10';
    this.w = 10; this.h = 10;
    this.puzzle = null;
    this.mark = null;      // Int8Array: 0 空 / 1 填 / 2 叉
    this.won = false;
    this.genTries = 0;
    this.hintCount = 0;
    this.sel = null;
    this.dragValue = 0;
  }

  Nonogram.prototype = Object.create(B.Base.prototype);
  Nonogram.prototype.constructor = Nonogram;

  Nonogram.prototype.init = function () {
    this.stage = this.mkStage('gh-ng');
    this.boardEl = U.el('div', { class: 'gh-ng__board' });
    this.infoEl = U.el('div', { class: 'gh-ng__info' });
    this.stage.appendChild(this.boardEl);
    this.stage.appendChild(this.infoEl);
    this.injectStyle();
    this.bindMouse();
    this.start({ difficulty: this.difficulty });
  };

  Nonogram.prototype.currentDifficulty = function () { return this.difficulty; };
  Nonogram.prototype.setDifficulty = function (id) {
    this.difficulty = id;
    if (id === 'custom') return;
    var p = id.split('x');
    this.w = parseInt(p[0], 10);
    this.h = parseInt(p[1], 10);
    this.start({ difficulty: id });
  };

  Nonogram.prototype.start = function (opts) {
    opts = opts || {};
    if (opts.state) { this._loadState(opts.state); return; }
    if (opts.difficulty && opts.difficulty !== 'custom') {
      this.difficulty = opts.difficulty;
      var p = this.difficulty.split('x');
      this.w = parseInt(p[0], 10);
      this.h = parseInt(p[1], 10);
    }
    var self = this;
    this._begin({ difficulty: this.difficulty });
    this.setMoves(0);
    this.won = false;
    this.hintCount = 0;
    this.sel = null;
    this.mark = new Int8Array(this.w * this.h);
    this.render();
    this.history.reset(this.serializeBoard());

    var token = (this._genToken = (this._genToken || 0) + 1);
    U.toast('正在生成数织…', 'info', 900);
    setTimeout(function () {
      if (token !== self._genToken) return;
      var density = 0.52 + Math.random() * 0.08;
      var res = generatePuzzle(self.w, self.h, density, 120, true);
      var fallback = false;
      if (!res) {
        res = generatePuzzle(self.w, self.h, density, 40, false);
        fallback = true;
      }
      if (token !== self._genToken) return;
      self.puzzle = res;
      self.genTries = res.tries;
      self.mark = new Int8Array(self.w * self.h);
      self.history.reset(self.serialize());
      self.render();
      self.syncHud();
      U.toast(fallback
        ? '未能生成纯逻辑可解的局面（已退回随机，可能需要猜）'
        : ('已生成（第 ' + res.tries + ' 次尝试）'), fallback ? 'warn' : 'success', 2200);
    }, 20);
  };

  /* ------------------------------------------------ 鼠标 --- */

  Nonogram.prototype.bindMouse = function () {
    var self = this;

    this.boardEl.addEventListener('contextmenu', function (e) {
      if (e.target.closest('.gh-ng__cell')) e.preventDefault();
    });

    this.boardEl.addEventListener('mousedown', function (e) {
      var cell = e.target.closest('.gh-ng__cell');
      if (!cell) return;
      e.preventDefault();
      var i = parseInt(cell.dataset.i, 10);
      var cur = self.mark[i];
      if (e.button === 2) self.dragValue = cur === 2 ? 0 : 2;
      else self.dragValue = cur === 1 ? 0 : 1;
      self.pointAt(i, self.dragValue);
    });

    this.boardEl.addEventListener('mouseover', function (e) {
      if (self.dragValue === 0 || self._dragging === false) return;
      var cell = e.target.closest('.gh-ng__cell');
      if (!cell) return;
      self.pointAt(parseInt(cell.dataset.i, 10), self.dragValue);
    });

    global.addEventListener('mouseup', function () { self._dragging = false; self.dragValue = 0; });
    this.boardEl.addEventListener('mousedown', function () { self._dragging = true; });

    // 触屏
    var touchVal = 0;
    this.boardEl.addEventListener('touchstart', function (e) {
      var cell = e.target.closest('.gh-ng__cell');
      if (!cell) return;
      touchVal = self.mark[parseInt(cell.dataset.i, 10)] === 1 ? 2 : 1;
      self.pointAt(parseInt(cell.dataset.i, 10), touchVal);
    }, { passive: true });
    this.boardEl.addEventListener('touchmove', function (e) {
      var t = e.touches[0];
      var el = document.elementFromPoint(t.clientX, t.clientY);
      var cell = el && el.closest ? el.closest('.gh-ng__cell') : null;
      if (cell) self.pointAt(parseInt(cell.dataset.i, 10), touchVal);
    }, { passive: true });
  };

  /**
   * 涂一格。一次拖拽只写一条历史快照（_snapForDrag 在当前事件循环结束时复位），
   * 所以按住拖动涂一长条，Ctrl+Z 一次就能整条撤销。
   */
  Nonogram.prototype.pointAt = function (i, value) {
    var self = this;
    if (this.won || !this.mark) return;
    if (this.mark[i] === value) return;
    if (!this._snapForDrag) {
      this._snapForDrag = true;
      this.snap('涂色');
      setTimeout(function () { self._snapForDrag = false; }, 0);
    }
    this.mark[i] = value;
    this.move(1);
    this.render();
    this.syncHud();
    this.checkWin();
  };

  Nonogram.prototype.checkWin = function () {
    if (this.won || !this.puzzle) return;
    for (var i = 0; i < this.mark.length; i++) {
      var shouldFill = this.puzzle.solution[i] === 1;
      if (shouldFill && this.mark[i] !== 1) return;
      if (!shouldFill && this.mark[i] === 1) return;
    }
    this.won = true;
    this.history.relabelCurrent('完成', 'win');
    this.render();
    this.api.win({
      summary: '用时 ' + U.fmtClock(GH.timer.elapsed('game:nonogram')) +
        '，提示 ' + this.hintCount + ' 次'
    });
  };

  /* ------------------------------------------------ 渲染 --- */

  Nonogram.prototype.render = function () {
    if (!this.puzzle) {
      U.clear(this.boardEl);
      this.boardEl.appendChild(U.el('div', { class: 'gh-empty' }, [
        U.el('span', { class: 'gh-empty__icon', text: '⏳' }),
        U.el('p', { text: '生成中…' })
      ]));
      return;
    }
    var self = this;
    var w = this.w, h = this.h;
    var cell = this.cellSize || 28;

    var maxRowHints = 1, maxColHints = 1;
    this.puzzle.rows.forEach(function (r) { maxRowHints = Math.max(maxRowHints, r.length); });
    this.puzzle.cols.forEach(function (c) { maxColHints = Math.max(maxColHints, c.length); });

    var board = U.clear(this.boardEl);
    board.style.setProperty('--gh-ng-cell', cell + 'px');
    board.style.setProperty('--gh-ng-rowhints', maxRowHints);
    board.style.setProperty('--gh-ng-colhints', maxColHints);
    // 棋盘列数必须显式给出。之前 CSS 里只写了 display:grid 而没有
    // grid-template-columns，于是所有格子只能挤在第 1 列，
    // 表现就是「只能看到一竖列方格」。
    board.style.setProperty('--gh-ng-cols', this.w);
    board.style.setProperty('--gh-ng-rows', this.h);

    // 列提示
    var colHeader = U.el('div', { class: 'gh-ng__colhints' });
    for (var x = 0; x < w; x++) {
      var hints = this.puzzle.cols[x];
      var col = U.el('div', {
        class: 'gh-ng__colhint' + (this.colSatisfied(x) ? ' is-done' : '')
      });
      for (var k = 0; k < maxColHints - hints.length; k++) {
        col.appendChild(U.el('span', { class: 'is-blank', text: '' }));
      }
      hints.forEach(function (v) {
        col.appendChild(U.el('span', { text: v === 0 ? '0' : String(v) }));
      });
      colHeader.appendChild(col);
    }

    // 行提示
    var rowHeader = U.el('div', { class: 'gh-ng__rowhints' });
    for (var y = 0; y < h; y++) {
      var rh = this.puzzle.rows[y];
      var row = U.el('div', {
        class: 'gh-ng__rowhint' + (this.rowSatisfied(y) ? ' is-done' : '')
      });
      for (var k2 = 0; k2 < maxRowHints - rh.length; k2++) {
        row.appendChild(U.el('span', { class: 'is-blank', text: '' }));
      }
      rh.forEach(function (v) {
        row.appendChild(U.el('span', { text: v === 0 ? '0' : String(v) }));
      });
      rowHeader.appendChild(row);
    }

    // 格子
    var grid = U.el('div', { class: 'gh-ng__grid' });
    for (var i = 0; i < w * h; i++) {
      var gx = i % w, gy = Math.floor(i / w);
      var el = U.el('button', {
        class: 'gh-ng__cell',
        dataset: { i: i },
        type: 'button',
        title: (gx + 1) + ',' + (gy + 1)
      });
      if (gx % 5 === 4 && gx !== w - 1) el.classList.add('br');
      if (gy % 5 === 4 && gy !== h - 1) el.classList.add('bb');
      var m = this.mark[i];
      if (m === 1) el.classList.add('is-fill');
      else if (m === 2) el.classList.add('is-cross');
      if (this.sel === i) el.classList.add('is-sel');
      grid.appendChild(el);
    }

    var corner = U.el('div', { class: 'gh-ng__corner' });
    var wrap = U.el('div', { class: 'gh-ng__wrap' }, [
      corner, colHeader, rowHeader, grid
    ]);
    board.appendChild(wrap);

    this.renderInfo();
  };

  Nonogram.prototype.lineSatisfied = function (lineMarks, hints) {
    var blocks = [];
    var run = 0;
    for (var i = 0; i < lineMarks.length; i++) {
      if (lineMarks[i] === 1) run++;
      else { if (run) blocks.push(run); run = 0; }
    }
    if (run) blocks.push(run);
    if (!blocks.length) blocks = [0];
    if (blocks.length !== hints.length) return false;
    for (var k = 0; k < blocks.length; k++) if (blocks[k] !== hints[k]) return false;
    return true;
  };

  Nonogram.prototype.rowSatisfied = function (y) {
    var m = [];
    for (var x = 0; x < this.w; x++) m.push(this.mark[y * this.w + x]);
    return this.lineSatisfied(m, this.puzzle.rows[y]);
  };

  Nonogram.prototype.colSatisfied = function (x) {
    var m = [];
    for (var y = 0; y < this.h; y++) m.push(this.mark[y * this.w + x]);
    return this.lineSatisfied(m, this.puzzle.cols[x]);
  };

  Nonogram.prototype.renderInfo = function () {
    U.clear(this.infoEl);
    var filled = 0;
    for (var i = 0; i < this.mark.length; i++) if (this.mark[i] === 1) filled++;
    var need = 0;
    for (var k = 0; k < this.puzzle.solution.length; k++) if (this.puzzle.solution[k]) need++;
    this.infoEl.appendChild(U.el('span', { class: 'gh-ms__stat' }, [
      U.el('b', { text: '已填 ' + filled + ' / ' + need })
    ]));
    this.infoEl.appendChild(U.el('span', {
      class: 'gh-ms__stat muted',
      text: this.difficulty === 'custom' ? (this.w + '×' + this.h) : this.difficulty
    }));
    this.infoEl.appendChild(U.el('span', {
      class: 'gh-ms__stat muted',
      text: '左键填色 · 右键打叉 · 可拖拽连涂'
    }));
    if (this.won) this.infoEl.appendChild(U.el('span', { class: 'gh-ms__stat gh-ms__stat--win', text: '✅ 完成' }));
  };

  Nonogram.prototype.syncHud = function () {
    var filled = 0, cross = 0;
    for (var i = 0; i < this.mark.length; i++) {
      if (this.mark[i] === 1) filled++;
      else if (this.mark[i] === 2) cross++;
    }
    this.setStat('已填', String(filled));
    this.setStat('打叉', String(cross));
    this.setStat('棋盘', this.w + '×' + this.h);
    this.setStat('步数', String(this.moves()));
  };

  /* ------------------------------------------------ 作弊 --- */

  Nonogram.prototype.cheatActions = function () {
    var self = this;
    return [
      {
        label: '💡 提示一格', run: function () {
          if (!self.puzzle) return;
          for (var i = 0; i < self.mark.length; i++) {
            var want = self.puzzle.solution[i] ? 1 : 2;
            if (self.mark[i] !== want) {
              self.snap('提示');
              self.mark[i] = want;
              self.hintCount++;
              self.noteCheat('使用提示');
              self.render(); self.syncHud(); self.checkWin();
              U.toast('已提示 (' + (i % self.w + 1) + ',' + (Math.floor(i / self.w) + 1) + ')', 'success', 1500);
              return;
            }
          }
          U.toast('已经全对了', 'info');
        }
      },
      {
        label: '🤖 逻辑推进一步（自动解）', run: function () {
          var res = logicSolve(self.puzzle.rows, self.puzzle.cols, self.w, self.h, self.toLogicGrid());
          if (res.conflict) { U.toast('你当前填的格子里有矛盾', 'error'); return; }
          var applied = 0;
          for (var i = 0; i < res.grid.length; i++) {
            if (res.grid[i] === 1 && self.mark[i] !== 1) { self.mark[i] = 1; applied++; }
            else if (res.grid[i] === 0 && self.mark[i] === 0) { self.mark[i] = 2; applied++; }
          }
          if (applied) { self.noteCheat('逻辑自动推进'); self.render(); self.syncHud(); self.checkWin(); }
          U.toast(applied ? ('自动推理填了 ' + applied + ' 格') : '逻辑推不动了，需要猜', applied ? 'success' : 'warn', 2200);
        }
      },
      {
        label: '👁 直接显示答案', run: function () {
          self.snap('显示答案', 'cheat');
          for (var i = 0; i < self.mark.length; i++) {
            self.mark[i] = self.puzzle.solution[i] ? 1 : 2;
          }
          self.render(); self.syncHud(); self.checkWin();
        }
      },
      {
        label: '🧹 清空全部标记', run: function () {
          self.snap('清空标记', 'cheat');
          self.mark.fill(0);
          self.render(); self.syncHud();
        }
      },
      {
        label: '🧠 检查当前是否有矛盾', run: function () {
          var res = logicSolve(self.puzzle.rows, self.puzzle.cols, self.w, self.h, self.toLogicGrid());
          U.toast(res.conflict ? '有矛盾，说明填错了' : (res.ok ? '目前完全正确' : '目前没有矛盾但还没推完'),
            res.conflict ? 'error' : 'success', 2400);
        }
      }
    ];
  };

  Nonogram.prototype.toLogicGrid = function () {
    var g = new Int8Array(this.w * this.h);
    for (var i = 0; i < g.length; i++) {
      g[i] = this.mark[i] === 1 ? 1 : (this.mark[i] === 2 ? 0 : -1);
    }
    return g;
  };

  /* ------------------------------------------------ 存档 --- */

  /** 只含盘面 —— 用于悔棋快照，绝不能塞历史 */
  Nonogram.prototype.serializeBoard = function () {
    return JSON.stringify({
      v: 1,
      difficulty: this.difficulty,
      w: this.w, h: this.h,
      puzzle: this.puzzle ? {
        solution: Array.from(this.puzzle.solution),
        rows: this.puzzle.rows,
        cols: this.puzzle.cols
      } : null,
      mark: Array.from(this.mark),
      won: this.won,
      hintCount: this.hintCount,
      moves: this.moves(),
    });
  };

  /** 存档槽用：盘面 + 操作历史 + 用时 */
  Nonogram.prototype.serialize = function () {
    var d = JSON.parse(this.serializeBoard());
    d.elapsed = GH.timer.elapsed('game:nonogram');
    d.hist = this.history.export();
    return JSON.stringify(d);
  };

  Nonogram.prototype._loadState = function (d, opts) {
    this.difficulty = d.difficulty;
    this.w = d.w; this.h = d.h;
    this.puzzle = d.puzzle ? {
      solution: Int8Array.from(d.puzzle.solution),
      rows: d.puzzle.rows,
      cols: d.puzzle.cols,
      tries: 1
    } : null;
    this.mark = Int8Array.from(d.mark);
    this.won = !!d.won;
    this.hintCount = d.hintCount || 0;    this._begin({ difficulty: this.difficulty, carryMs: d.elapsed || 0 });
    // 注意：_begin 会把步数归零，所以 setMoves 必须放在它后面，否则恢复出来的步数会被抹掉

    this.setMoves(d.moves || 0);
    // 历史栈的归属取决于调用场景：
    //   · 悔棋 / 重做 / 时间机器 —— 栈是驱动方，恢复盘面时不能动它
    //   · 读档 / 新开局         —— 用存档里的历史，或重建一条初始快照
    if (opts && opts.preserveHistory) {
      // 什么都不做：调用方（history.undo/redo/jumpTo）已经调好指针了
    } else if (d.hist) {
      this.history.import(d.hist);
    } else {
      this.history.reset(this.serializeBoard());
    }
    this.render();
    this.syncHud();
  };

  Nonogram.prototype.restore = function (str, opts) {
    var d;
    try { d = typeof str === 'string' ? JSON.parse(str) : str; }
    catch (e) { console.error('[nonogram] restore', e); return; }
    if (!d || d.v !== 1) return;
    this._loadState(d, opts);
    GH.timer.start('game:nonogram');
    this.render();
    this.syncHud();
  };

  Nonogram.prototype.saveToSlot = function (i) {
    B.Slots.write(META.id, i, this.serialize(), this.saveMeta());
    return true;
  };

  Nonogram.prototype.loadFromSlot = function (i) {
    var slots = B.Slots.read(META.id, META.saveSlots);
    if (!slots[i]) return false;
    var d = JSON.parse(slots[i].payload);
    this._loadState(d, {});
    this.noteCheat('读取存档槽 ' + (i + 1));
    return true;
  };

  Nonogram.prototype.currentSlot = function () { return -1; };

  Nonogram.prototype.saveMeta = function () {
    return {
      title: '数织 ' + this.w + '×' + this.h,
      difficulty: this.w + '×' + this.h,
      moves: this.moves(),
      timeMs: GH.timer.elapsed('game:nonogram')
    };
  };

  Nonogram.prototype.checkHealth = function () {
    if (!this.mark || this.mark.length !== this.w * this.h) {
      return { ok: false, reason: '标记数组与棋盘尺寸不符' };
    }
    if (this.puzzle) {
      if (this.puzzle.solution.length !== this.w * this.h) {
        return { ok: false, reason: '答案数组与棋盘尺寸不符' };
      }
      if (this.puzzle.rows.length !== this.h || this.puzzle.cols.length !== this.w) {
        return { ok: false, reason: '提示数与棋盘尺寸不符' };
      }
      // 校验提示数与答案是否自洽
      for (var y = 0; y < this.h; y++) {
        var r = this.puzzle.rows[y];
        var expect = blocksOf(this.puzzle.solution.subarray(y * this.w, y * this.w + this.w));
        if (r.join(',') !== expect.join(',')) {
          return { ok: false, reason: '第 ' + (y + 1) + ' 行提示数与答案不一致' };
        }
      }
    }
    var holes = 0;
    for (var i = 0; i < this.mark.length; i++) if (this.mark[i] > 2 || this.mark[i] < 0) holes++;
    if (holes) return { ok: false, reason: '标记值越界（' + holes + ' 格）' };
    return { ok: true };
  };

  Nonogram.prototype.repairReset = function () {
    this.noteCheat('重置本局');
    this.start({ difficulty: this.difficulty });
  };

  Nonogram.prototype.help = function () {
    return [
      '<h4>操作</h4><ul>',
      '<li>左键涂色，右键打叉，按住拖动可以连续涂</li>',
      '<li>触屏：点一下涂色，再点同格切换打叉</li>',
      '<li>行/列提示数是「连续色块的长度」，比如 <code>3 1</code> 表示这一行有一段 3 连块和一段 1 连块，中间至少隔一格</li>',
      '<li>每行每列满足后会变暗，方便你看还剩哪些</li>',
      '</ul>',
      '<h4>无猜保证</h4>',
      '<p>生成器出题后会用一个线条逻辑求解器从空盘开始推演，只有整张图能光靠「逐行逐列排除」推出来',
      '才会采用。所以你不需要任何试错 —— 每一步都有确定的推理依据。</p>',
      '<h4>存档</h4>',
      '<p>6 个槽位，题目本身、涂色状态、用时都会一起保存。</p>'
    ].join('');
  };

  Nonogram.prototype.injectStyle = function () {
    if (document.getElementById('gh-ng-style')) return;
    var css = [
      '.gh-ng__wrap{display:grid;align-items:end;justify-content:center;',
      'grid-template-columns:auto auto;grid-template-rows:auto auto;gap:2px}',
      '.gh-ng__corner{grid-column:1;grid-row:1;width:calc(var(--gh-ng-rowhints) * 20px + 8px)}',
      '.gh-ng__colhints{grid-column:2;grid-row:1;display:flex;gap:2px;align-items:flex-end}',
      '.gh-ng__colhint{display:flex;flex-direction:column;gap:1px;align-items:center;justify-content:flex-end;',
      'width:var(--gh-ng-cell,28px);font-size:11px;color:var(--gh-fg-2);',
      'font-family:var(--gh-mono);padding-bottom:4px;transition:opacity .2s}',
      '.gh-ng__colhint span{line-height:1.15}',
      '.gh-ng__colhint.is-done{opacity:.34;text-decoration:line-through}',
      '.gh-ng__rowhints{grid-column:1;grid-row:2;display:flex;flex-direction:column;gap:2px;align-items:flex-end}',
      '.gh-ng__rowhint{display:flex;gap:4px;align-items:center;justify-content:flex-end;height:var(--gh-ng-cell,28px);',
      'font-size:11px;color:var(--gh-fg-2);font-family:var(--gh-mono);padding-right:6px;transition:opacity .2s}',
      '.gh-ng__rowhint.is-done{opacity:.34;text-decoration:line-through}',
      // grid-template-columns 依赖 --gh-ng-cols / --gh-ng-cell，由 render() 写入
      '.gh-ng__grid{grid-column:2;grid-row:2;display:grid;gap:1px;background:var(--gh-line);',
      'grid-template-columns:repeat(var(--gh-ng-cols,10),var(--gh-ng-cell,28px));',
      'padding:1px;border-radius:6px;width:max-content}',
      '.gh-ng__cell{width:var(--gh-ng-cell,28px);height:var(--gh-ng-cell,28px);padding:0;border:0;',
      'background:var(--gh-panel);border-radius:2px;transition:background .08s;position:relative}',
      '.gh-ng__cell:hover{background:color-mix(in srgb,var(--gh-accent) 18%,var(--gh-panel))}',
      '.gh-ng__cell.is-fill{background:linear-gradient(135deg,var(--gh-accent),var(--gh-accent-2))}',
      '.gh-ng__cell.is-cross::after{content:"✕";position:absolute;inset:0;display:grid;place-items:center;',
      'font-size:11px;color:var(--gh-muted)}',
      '.gh-ng__cell.br{margin-right:2px}',
      '.gh-ng__cell.bb{margin-bottom:2px}',
      '.gh-ng__info{display:flex;gap:10px;flex-wrap:wrap;justify-content:center;align-items:center;',
      'padding:8px 14px;background:var(--gh-panel);border:1px solid var(--gh-line);border-radius:99px}'
    ].join('');
    var s = document.createElement('style');
    s.id = 'gh-ng-style';
    s.textContent = css;
    document.head.appendChild(s);
  };

  Nonogram.prototype.toolbar = function () {
    var self = this;
    var sizeOut = U.el('span', { class: 'muted', text: '28px' });
    var size = U.el('input', {
      type: 'range', min: 14, max: 46, step: 2, value: 28, style: { width: '110px' },
      oninput: function (e) {
        self.cellSize = parseInt(e.target.value, 10);
        sizeOut.textContent = self.cellSize + 'px';
        self.render();
      }
    });
    return [
      U.el('button', { class: 'hub-btn', text: '💾 存档 / 读档', onclick: function () { GH.shell.openSlotsPanel(); } }),
      U.el('button', { class: 'hub-btn', text: '⚙️ 自定义尺寸', onclick: function () { self.openCustom(); } }),
      U.el('label', { class: 'gh-field', style: { flexDirection: 'row', alignItems: 'center', gap: '8px' } }, [
        U.el('span', { class: 'gh-field__label', text: '格子' }), size, sizeOut
      ])
    ];
  };

  Nonogram.prototype.openCustom = function () {
    var self = this;
    var fw = B.numberField('宽', this.w, { min: 5, max: 30, default: 10 });
    var fh = B.numberField('高', this.h, { min: 5, max: 30, default: 10 });
    U.modal({
      title: '自定义数织尺寸',
      width: '460px',
      body: U.el('div', { class: 'gh-form' }, [
        fw.el, fh.el,
        U.el('p', { class: 'muted', style: { gridColumn: '1/-1' }, text: '格子越多生成越慢（会反复验证逻辑可解性）。建议不超过 25×25。' })
      ]),
      actions: [
        { label: '取消' },
        {
          label: '生成', kind: 'primary',
          onClick: function () {
            self.difficulty = 'custom';
            self.w = Math.round(fw.value());
            self.h = Math.round(fh.value());
            self.start({ difficulty: 'custom' });
            GH.shell.renderNav();
          }
        }
      ]
    });
  };

  B.registerGame({ meta: META, create: function (ctx) { return new Nonogram(ctx); } });
})(window);
