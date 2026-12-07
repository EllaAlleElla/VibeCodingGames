/* ============================================================================
 * 接水管（Pipe / 管道连接）
 *
 * 生成思路（这是保证「一定可解」的关键）：
 *   1. 先在棋盘上生成一棵随机生成树（Prim 随机版），作为水管的正解布局
 *   2. 由这棵树反推每格应该是什么形状（直管 / 弯管 / T 型 / 十字 / 端点）
 *   3. 把所有格子随机旋转
 *   4. 因为正解布局本来就是一个连通整体，玩家只要转回去就一定能连通 ——
 *      永远不会出现「转了半天发现无解」的情况
 *
 * 难度由「非直管占比」和「随机旋转量」共同决定：
 *   直管只有 2 个朝向，弯管 4 个，T 型 4 个，十字 1 个 —— 弯管越多越难。
 * ==========================================================================*/
(function (global) {
  'use strict';
  var GH = global.GameHub;
  var U = GH.util, B = GH.base;

  var META = {
    id: 'pipes',
    name: '接水管',
    icon: '🚰',
    color: '#38bdf8',
    desc: '旋转连通',
    order: 60,
    saveSlots: 4,
    tracksMoves: true,
    difficulties: [
      { id: '5x5', label: '5×5', sub: '入门', hint: '25 格，几乎不会卡' },
      { id: '7x7', label: '7×7', sub: '简单', hint: '49 格' },
      { id: '10x10', label: '10×10', sub: '中等', hint: '100 格' },
      { id: '14x14', label: '14×14', sub: '困难', hint: '196 格，弯管很多' },
      { id: '20x20', label: '20×20', sub: '专家', hint: '400 格，考验耐心' },
      { id: 'custom', label: '自定义', sub: '自己定', hint: '自己指定宽高与难度系数' }
    ]
  };

  /* 连接方向用位掩码表示：上 1 / 右 2 / 下 4 / 左 8 */
  var UP = 1, RIGHT = 2, DOWN = 4, LEFT = 8;
  var DIRS = [
    { bit: UP, dx: 0, dy: -1, opp: DOWN },
    { bit: RIGHT, dx: 1, dy: 0, opp: LEFT },
    { bit: DOWN, dx: 0, dy: 1, opp: UP },
    { bit: LEFT, dx: -1, dy: 0, opp: RIGHT }
  ];

  function rotateMask(mask, times) {
    times = ((times % 4) + 4) % 4;
    var m = mask;
    for (var i = 0; i < times; i++) {
      // 顺时针 90°：上->右, 右->下, 下->左, 左->上
      m = ((m & UP) ? RIGHT : 0) | ((m & RIGHT) ? DOWN : 0) |
          ((m & DOWN) ? LEFT : 0) | ((m & LEFT) ? UP : 0);
    }
    return m;
  }

  /** 形状的「旋转周期」：直管 2，其它 4，十字 1 */
  function rotationPeriod(mask) {
    if (mask === (UP | DOWN) || mask === (LEFT | RIGHT)) return 2;
    if (mask === (UP | RIGHT | DOWN | LEFT)) return 1;
    return 4;
  }

  function maskBits(mask) {
    var n = 0;
    for (var i = 0; i < 4; i++) if (mask & DIRS[i].bit) n++;
    return n;
  }

  function shapeName(mask) {
    var n = maskBits(mask);
    if (n === 1) return '端点';
    if (n === 2) {
      if (mask === (UP | DOWN) || mask === (LEFT | RIGHT)) return '直管';
      return '弯管';
    }
    if (n === 3) return 'T 型';
    if (n === 4) return '十字';
    return '空';
  }

  /* ============================================ 生成 === */

  /**
   * 生成一棵覆盖所有格子的随机生成树（Prim 算法随机化）
   * 返回 { edges: Set('i-j'), parent: Int32Array }
   */
  function randomSpanningTree(w, h) {
    var total = w * h;
    var inTree = new Uint8Array(total);
    var edges = new Set();
    var start = Math.floor(Math.random() * total);
    inTree[start] = 1;
    var frontier = [];

    function pushNeighbors(i) {
      var x = i % w, y = Math.floor(i / w);
      for (var d = 0; d < 4; d++) {
        var nx = x + DIRS[d].dx, ny = y + DIRS[d].dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        var n = ny * w + nx;
        if (!inTree[n]) frontier.push({ from: i, to: n });
      }
    }

    pushNeighbors(start);
    while (frontier.length) {
      var k = Math.floor(Math.random() * frontier.length);
      var e = frontier.splice(k, 1)[0];
      if (inTree[e.to]) continue;
      inTree[e.to] = 1;
      edges.add(Math.min(e.from, e.to) + '-' + Math.max(e.from, e.to));
      pushNeighbors(e.to);
    }
    return edges;
  }

  function edgeKey(a, b) { return Math.min(a, b) + '-' + Math.max(a, b); }

  /**
   * 由生成树生成每个格子的管子掩码
   * @param {Set} edges
   */
  function masksFromTree(w, h, edges) {
    var total = w * h;
    var masks = new Uint8Array(total);
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var i = y * w + x;
        var m = 0;
        for (var d = 0; d < 4; d++) {
          var nx = x + DIRS[d].dx, ny = y + DIRS[d].dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          var n = ny * w + nx;
          if (edges.has(edgeKey(i, n))) m |= DIRS[d].bit;
        }
        masks[i] = m;
      }
    }
    return masks;
  }

  /**
   * 把一部分端点/直管升级成三通，增加难度（但仍保持可解，因为我们只是加接口）
   * 注意：加接口会改变"正解"，所以必须同时把新接口两边都加上，
   *       否则会出现"看起来该连但连不上"的假象。
   * 做法：随机挑一条树上边的相邻格，把两格都加上这个方向的接口。
   */
  function addExtraLinks(masks, w, h, edges, ratio) {
    var total = w * h;
    var tries = Math.floor(total * ratio);
    var added = 0;
    for (var t = 0; t < tries; t++) {
      var i = Math.floor(Math.random() * total);
      var x = i % w, y = Math.floor(i / w);
      var d = Math.floor(Math.random() * 4);
      var nx = x + DIRS[d].dx, ny = y + DIRS[d].dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      var n = ny * w + nx;
      if (edges.has(edgeKey(i, n))) continue;          // 已经是树边
      if ((masks[i] & DIRS[d].bit) || (masks[n] & DIRS[d].opp)) continue;
      masks[i] |= DIRS[d].bit;
      masks[n] |= DIRS[d].opp;
      added++;
    }
    return added;
  }

  /* ============================================ 游戏 === */

  function Pipes(ctx) {
    B.Base.call(this, META, ctx);
    this.difficulty = '7x7';
    this.w = 7; this.h = 7;
    this.solution = null;     // Uint8Array，正解掩码
    this.pipes = null;        // Uint8Array，当前掩码
    this.rot = null;          // Uint8Array，当前相对正解的旋转次数（仅用于显示与判定）
    this.selected = null;
    this.won = false;
    this.hintCount = 0;
    this.loopMode = false;    // 是否允许环（增加接口后可能出现）
  }

  Pipes.prototype = Object.create(B.Base.prototype);
  Pipes.prototype.constructor = Pipes;

  Pipes.prototype.init = function () {
    this.stage = this.mkStage('gh-pp');
    this.boardEl = U.el('div', { class: 'gh-pp__board' });
    this.infoEl = U.el('div', { class: 'gh-ng__info' });
    this.stage.appendChild(this.boardEl);
    this.stage.appendChild(this.infoEl);
    this.injectStyle();
    this.bindBoard();
    this.start({ difficulty: this.difficulty });
  };

  Pipes.prototype.currentDifficulty = function () { return this.difficulty; };

  Pipes.prototype.setDifficulty = function (id) {
    this.difficulty = id;
    if (id === 'custom') { this.openCustom(); return; }
    this.start({ difficulty: id });
  };

  Pipes.prototype.parseSize = function (id) {
    if (id === 'custom') return null;
    var p = id.split('x');
    return { w: parseInt(p[0], 10), h: parseInt(p[1], 10) };
  };

  Pipes.prototype.start = function (opts) {
    opts = opts || {};
    if (opts.state) { this._loadState(opts.state); return; }
    if (opts.difficulty) this.difficulty = opts.difficulty;
    var size = this.parseSize(this.difficulty) || { w: this.w, h: this.h };
    this.w = size.w; this.h = size.h;

    this._begin({ difficulty: this.difficulty });
    this.setMoves(0);
    this.won = false;
    this.selected = null;
    this.hintCount = 0;

    this.generate();
    this.history.reset(this.serializeBoard());
    this.render();
    this.syncHud();
  };

  Pipes.prototype.generate = function () {
    var w = this.w, h = this.h, total = w * h;
    var edges = randomSpanningTree(w, h);
    var masks = masksFromTree(w, h, edges);

    // 难度：棋盘越大、连接越密，加的额外接口越多
    var extraRatio = this.extraRatio !== undefined ? this.extraRatio
      : (total <= 25 ? 0.12 : total <= 100 ? 0.20 : 0.26);
    addExtraLinks(masks, w, h, edges, extraRatio);

    // 保证至少有一个端点（美学），不影响可解性
    this.solution = masks;
    this.pipes = new Uint8Array(masks);

    // 随机旋转
    var scramble = this.scramble !== undefined ? this.scramble : 1;
    for (var i = 0; i < total; i++) {
      var per = rotationPeriod(this.solution[i]);
      if (per === 1) continue;                       // 十字转了也一样
      var spins = 1 + Math.floor(Math.random() * (per - 1));
      if (Math.random() > scramble) spins = 1 + Math.floor(Math.random() * (per - 1));
      this.pipes[i] = rotateMask(this.solution[i], spins);
    }
    // 极小概率整盘就是对的，强制打乱一格
    if (this.isSolved()) {
      for (var k = 0; k < total; k++) {
        var p2 = rotationPeriod(this.solution[k]);
        if (p2 > 1) { this.pipes[k] = rotateMask(this.solution[k], 1); break; }
      }
    }
  };

  /* ------------------------------------------------ 连通判定 --- */

  /**
   * 判定：从某个起点出发，所有「有水」的格子是否全部互相连通且没有漏水。
   * 规则采用经典接水管：只看连通性（所有管道互相连通 = 通关），
   * 不要求接到边缘 —— 这样更符合大多数网页版的玩法，也更容易上手。
   */
  Pipes.prototype.isSolved = function () {
    var w = this.w, h = this.h, total = w * h;
    if (!this.pipes) return false;

    // 找第一个非空格
    var start = -1;
    for (var i = 0; i < total; i++) if (this.pipes[i]) { start = i; break; }
    if (start < 0) return false;

    var seen = new Uint8Array(total);
    var stack = [start];
    seen[start] = 1;
    var count = 1;

    while (stack.length) {
      var cur = stack.pop();
      var x = cur % w, y = Math.floor(cur / w);
      var mask = this.pipes[cur];
      for (var d = 0; d < 4; d++) {
        var dir = DIRS[d];
        if (!(mask & dir.bit)) continue;
        var nx = x + dir.dx, ny = y + dir.dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) return false;   // 管道通到墙外 = 漏水
        var n = ny * w + nx;
        // 对方必须也有接口
        if (!(this.pipes[n] & dir.opp)) return false;
        if (!seen[n]) { seen[n] = 1; count++; stack.push(n); }
      }
    }

    var nonEmpty = 0;
    for (var k = 0; k < total; k++) if (this.pipes[k]) nonEmpty++;
    return count === nonEmpty;
  };

  /** 返回所有漏水的格子（用于高亮） */
  Pipes.prototype.findLeaks = function () {
    var w = this.w, h = this.h;
    var bad = {};
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var i = y * w + x;
        var mask = this.pipes[i];
        for (var d = 0; d < 4; d++) {
          var dir = DIRS[d];
          if (!(mask & dir.bit)) continue;
          var nx = x + dir.dx, ny = y + dir.dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) { bad[i] = 1; continue; }
          var n = ny * w + nx;
          if (!(this.pipes[n] & dir.opp)) { bad[i] = 1; bad[n] = 1; }
        }
      }
    }
    return bad;
  };

  /* ------------------------------------------------ 操作 --- */

  Pipes.prototype.rotateAt = function (i, ccw) {
    if (this.won) return;
    var per = rotationPeriod(this.pipes[i]);
    if (per === 1) return;                       // 十字转了没变化
    this.snap('旋转 (' + (i % this.w + 1) + ',' + (Math.floor(i / this.w) + 1) + ')');
    this.pipes[i] = ccw ? rotateMask(this.pipes[i], -1) : rotateMask(this.pipes[i], 1);
    this.move(1);
    this.selected = i;
    this.render();
    this.syncHud();
    this.checkWin();
  };

  Pipes.prototype.checkWin = function () {
    if (this.won) return;
    if (this.isSolved()) {
      this.won = true;
      this.history.relabelCurrent('连通', 'win');
      this.render();
      this.api.win({
        summary: this.w + '×' + this.h + ' · 用时 ' + U.fmtClock(GH.timer.elapsed('game:pipes')) +
          ' · 旋转 ' + this.moves() + ' 次'
      });
    }
  };

  /* ------------------------------------------------ 渲染 --- */

  Pipes.prototype.render = function () {
    if (!this.pipes) return;
    var self = this;
    var w = this.w, h = this.h;
    var cell = this.cellSize || Math.max(18, Math.min(48, Math.floor(560 / Math.max(w, h))));
    var leaks = this.leaksOn ? this.findLeaks() : {};

    var board = U.clear(this.boardEl);
    board.style.gridTemplateColumns = 'repeat(' + w + ', ' + cell + 'px)';
    board.style.gridAutoRows = cell + 'px';

    for (var i = 0; i < w * h; i++) {
      var x = i % w, y = Math.floor(i / w);
      var mask = this.pipes[i];
      var isCross = rotationPeriod(mask) === 1;

      var el = U.el('button', {
        class: 'gh-pp__cell' + (mask ? '' : ' is-empty') +
          (this.selected === i ? ' is-sel' : '') +
          (isCross ? ' is-cross' : '') +
          (leaks[i] ? ' is-leak' : ''),
        dataset: { i: i },
        type: 'button',
        title: shapeName(mask) + ' · 第 ' + (y + 1) + ' 行第 ' + (x + 1) + ' 列'
      });

      // 用 SVG 画管道，比 CSS 边框更好看也更精确
      el.appendChild(pipeSVG(mask, cell));
      board.appendChild(el);
    }
    this.renderInfo();
  };

  function pipeSVG(mask, cell) {
    var c = cell / 2;
    var w = cell;
    var bits = [];
    if (mask & UP) bits.push('<line x1="' + c + '" y1="' + c + '" x2="' + c + '" y2="-2"/>');
    if (mask & DOWN) bits.push('<line x1="' + c + '" y1="' + c + '" x2="' + c + '" y2="' + (w + 2) + '"/>');
    if (mask & LEFT) bits.push('<line x1="' + c + '" y1="' + c + '" x2="-2" y2="' + c + '"/>');
    if (mask & RIGHT) bits.push('<line x1="' + c + '" y1="' + c + '" x2="' + (w + 2) + '" y2="' + c + '"/>');
    var core = mask ? '<circle cx="' + c + '" cy="' + c + '" r="' + Math.max(2, cell * 0.14) + '"/>' : '';
    return U.el('span', {
      class: 'gh-pp__svg',
      html: '<svg width="' + w + '" height="' + w + '" viewBox="0 0 ' + w + ' ' + w + '" ' +
        'stroke="currentColor" stroke-width="' + Math.max(3, cell * 0.22) + '" ' +
        'stroke-linecap="round" fill="currentColor">' + bits.join('') + core + '</svg>'
    });
  }

  Pipes.prototype.renderInfo = function () {
    U.clear(this.infoEl);
    var leaks = this.findLeaks();
    var leakCount = Object.keys(leaks).length;
    var solved = this.isSolved();

    this.infoEl.appendChild(U.el('span', { class: 'gh-ms__stat' }, [
      U.el('b', { text: '旋转 ' + this.moves() })
    ]));
    this.infoEl.appendChild(U.el('span', {
      class: 'gh-ms__stat ' + (solved ? 'gh-ms__stat--win' : (leakCount ? 'gh-ms__stat--lost' : 'muted'))
    }, [
      U.el('b', { text: solved ? '✅ 全部连通' : (leakCount ? ('⚠️ ' + leakCount + ' 处接口没对上') : '全部连上就通关了') })
    ]));
    this.infoEl.appendChild(U.el('span', { class: 'gh-ms__stat muted', text: '左键顺时针 · 右键逆时针' }));
    this.infoEl.appendChild(U.el('span', { class: 'gh-ms__stat muted', text: this.w + '×' + this.h }));
  };

  Pipes.prototype.syncHud = function () {
    var leaks = this.findLeaks();
    this.setStat('旋转次数', String(this.moves()));
    this.setStat('未对准接口', String(Object.keys(leaks).length));
    this.setStat('棋盘', this.w + '×' + this.h);
    this.setStat('状态', this.isSolved() ? '已连通' : '进行中');
  };

  /* ------------------------------------------------ 事件 --- */

  Pipes.prototype.bindBoard = function () {
    var self = this;
    this.boardEl.addEventListener('contextmenu', function (e) {
      var cell = e.target.closest('.gh-pp__cell');
      if (!cell) return;
      e.preventDefault();
      self.rotateAt(parseInt(cell.dataset.i, 10), true);
    });
    this.boardEl.addEventListener('click', function (e) {
      var cell = e.target.closest('.gh-pp__cell');
      if (!cell) return;
      self.rotateAt(parseInt(cell.dataset.i, 10), false);
    });
  };

  Pipes.prototype.keys = function () {
    var self = this;
    return {
      'r': function () { self.scrambleRemaining(); },
      'escape': function () { self.selected = null; self.render(); }
    };
  };

  /* ------------------------------------------------ 作弊 --- */

  Pipes.prototype.cheatActions = function () {
    var self = this;
    return [
      {
        label: '🔧 一键全部转正（直接通关）', run: function () {
          self.snap('全部转正', 'cheat');
          self.pipes = Uint8Array.from(self.solution);
          self.noteCheat('直接连通');
          self.render(); self.syncHud(); self.checkWin();
        }
      },
      {
        label: '💡 随机帮我把一格转正', run: function () {
          for (var i = 0; i < self.pipes.length; i++) {
            if (self.pipes[i] !== self.solution[i]) {
              self.snap('提示转正');
              self.pipes[i] = self.solution[i];
              self.hintCount++;
              self.noteCheat('提示');
              self.render(); self.syncHud(); self.checkWin();
              U.toast('已转正 (' + (i % self.w + 1) + ',' + (Math.floor(i / self.w) + 1) + ')', 'success', 1600);
              return;
            }
          }
          U.toast('已经全对了', 'info');
        }
      },
      {
        label: '⏱ 自动解 10 格', run: function () {
          var n = 0;
          for (var i = 0; i < self.pipes.length && n < 10; i++) {
            if (self.pipes[i] !== self.solution[i]) {
              self.pipes[i] = self.solution[i];
              n++;
            }
          }
          if (n) { self.noteCheat('自动解 ' + n + ' 格'); self.render(); self.syncHud(); self.checkWin(); }
          U.toast(n ? ('自动转正 ' + n + ' 格') : '已经全对了', n ? 'success' : 'info');
        }
      },
      {
        label: '🔄 重新生成一盘', run: function () {
          self.noteCheat('重新生成');
          self.start({ difficulty: self.difficulty });
        }
      },
      {
        label: '⚖️ 调整额外接口比例（当前 ' +
          Math.round((self.extraRatio !== undefined ? self.extraRatio : 0.2) * 100) + '%）', run: function () {
          U.prompt('额外接口比例（0 ~ 0.6），越高弯管和三通越多、越难',
            String(self.extraRatio !== undefined ? self.extraRatio : 0.2))
            .then(function (v) {
              if (v === null) return;
              var n = parseFloat(v);
              if (isNaN(n) || n < 0 || n > 0.6) { U.toast('请输入 0 ~ 0.6 之间的数', 'error'); return; }
              self.extraRatio = n;
              self.start({ difficulty: self.difficulty });
            });
        }
      },
      {
        label: '👁 高亮所有没对上的接口', run: function () {
          self.leaksOn = !self.leaksOn;
          self.render();
          U.toast(self.leaksOn ? '已开启漏水高亮' : '已关闭漏水高亮', 'success');
        }
      }
    ];
  };

  Pipes.prototype.scrambleRemaining = function () {
    var per;
    for (var i = 0; i < this.pipes.length; i++) {
      per = rotationPeriod(this.solution[i]);
      if (per > 1) {
        this.pipes[i] = rotateMask(this.pipes[i], 1 + Math.floor(Math.random() * (per - 1)));
      }
    }
    this.noteCheat('重打乱');
    this.move(1);
    this.render(); this.syncHud();
    U.toast('已重新打乱（还是一定有解）', 'success');
  };

  /* ------------------------------------------------ 存档 --- */

  /** 只含盘面 —— 用于悔棋快照，绝不能塞历史 */
  Pipes.prototype.serializeBoard = function () {
    return JSON.stringify({
      v: 1,
      difficulty: this.difficulty,
      w: this.w, h: this.h,
      solution: Array.from(this.solution),
      pipes: Array.from(this.pipes),
      won: this.won,
      hintCount: this.hintCount,
      moves: this.moves(),
    });
  };

  /** 存档槽用：盘面 + 操作历史 + 用时 */
  Pipes.prototype.serialize = function () {
    var d = JSON.parse(this.serializeBoard());
    d.elapsed = GH.timer.elapsed('game:pipes');
    d.hist = this.history.export();
    return JSON.stringify(d);
  };

  Pipes.prototype._loadState = function (d, opts) {
    this.difficulty = d.difficulty;
    this.w = d.w; this.h = d.h;
    this.solution = Uint8Array.from(d.solution);
    this.pipes = Uint8Array.from(d.pipes);
    this.won = !!d.won;
    this.hintCount = d.hintCount || 0;
    this.selected = null;    this._begin({ difficulty: this.difficulty, carryMs: d.elapsed || 0 });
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

  Pipes.prototype.restore = function (str, opts) {
    var d;
    try { d = typeof str === 'string' ? JSON.parse(str) : str; }
    catch (e) { console.error('[pipes] restore', e); return; }
    if (!d || d.v !== 1) return;
    this._loadState(d, opts);
    GH.timer.start('game:pipes');
    this.render();
    this.syncHud();
  };

  Pipes.prototype.saveToSlot = function (i) {
    B.Slots.write(META.id, i, this.serialize(), this.saveMeta());
    return true;
  };

  Pipes.prototype.loadFromSlot = function (i) {
    var slots = B.Slots.read(META.id, META.saveSlots);
    if (!slots[i]) return false;
    this._loadState(JSON.parse(slots[i].payload), {});
    this.noteCheat('读取存档槽 ' + (i + 1));
    return true;
  };

  Pipes.prototype.currentSlot = function () { return -1; };

  Pipes.prototype.saveMeta = function () {
    return {
      title: '接水管 ' + this.w + '×' + this.h,
      difficulty: this.w + '×' + this.h,
      moves: this.moves(),
      timeMs: GH.timer.elapsed('game:pipes')
    };
  };

  Pipes.prototype.checkHealth = function () {
    if (!this.pipes || this.pipes.length !== this.w * this.h) {
      return { ok: false, reason: '管道数组与棋盘尺寸不符' };
    }
    if (!this.solution || this.solution.length !== this.w * this.h) {
      return { ok: false, reason: '正解数组与棋盘尺寸不符' };
    }
    // 正解必须是一个连通整体
    var w = this.w, h = this.h, total = w * h;
    var start = -1;
    for (var i = 0; i < total; i++) if (this.solution[i]) { start = i; break; }
    if (start < 0) return { ok: false, reason: '正解是空的' };
    var seen = new Uint8Array(total);
    var stack = [start];
    seen[start] = 1;
    var count = 1;
    while (stack.length) {
      var cur = stack.pop();
      var x = cur % w, y = Math.floor(cur / w);
      var mask = this.solution[cur];
      for (var d = 0; d < 4; d++) {
        var dir = DIRS[d];
        if (!(mask & dir.bit)) continue;
        var nx = x + dir.dx, ny = y + dir.dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) return { ok: false, reason: '正解有管道通到墙外' };
        var n = ny * w + nx;
        if (!(this.solution[n] & dir.opp)) return { ok: false, reason: '正解两侧接口不对应（第 ' + (cur + 1) + ' 格）' };
        if (!seen[n]) { seen[n] = 1; count++; stack.push(n); }
      }
    }
    var nonEmpty = 0;
    for (var k = 0; k < total; k++) if (this.solution[k]) nonEmpty++;
    if (count !== nonEmpty) return { ok: false, reason: '正解不是连通整体（断开）' };

    // 当前局面的旋转次数合法性
    for (var m = 0; m < total; m++) {
      if (maskBits(this.pipes[m]) !== maskBits(this.solution[m])) {
        return { ok: false, reason: '第 ' + (m + 1) + ' 格的形状被改坏了' };
      }
    }
    return { ok: true };
  };

  Pipes.prototype.repairReset = function () {
    this.noteCheat('重新生成');
    this.start({ difficulty: this.difficulty });
  };

  Pipes.prototype.help = function () {
    return [
      '<h4>玩法</h4><ul>',
      '<li>左键点格子顺时针转 90°，右键逆时针转</li>',
      '<li>把所有管道连通成一个整体就通关了</li>',
      '<li>十字管转不动（四个方向都通），直管只有 2 个朝向</li>',
      '<li>没对上的接口会画红色，一眼就能找到问题</li>',
      '</ul>',
      '<h4>为什么一定能解开</h4>',
      '<p>生成器不是「先随便撒管子再让玩家想办法」，而是反过来：</p>',
      '<ol>',
      '<li>先在棋盘上跑一次随机生成树（Prim 算法），得到一棵覆盖所有格子、天然连通的结构</li>',
      '<li>把这棵树翻译成每一格的管道形状</li>',
      '<li>再把每格随机转几下</li>',
      '</ol>',
      '<p>所以正解一定存在，而且就是把每格转回原样。难度只影响你需要试多少下，不影响有没有解。</p>',
      '<h4>操作</h4><ul>',
      '<li><kbd>Ctrl+Z</kbd> 悔棋，<kbd>Ctrl+M</kbd> 时间机器</li>',
      '<li>作弊面板里可以「一键全部转正」或「自动解 10 格」</li>',
      '</ul>'
    ].join('');
  };

  Pipes.prototype.injectStyle = function () {
    if (document.getElementById('gh-pp-style')) return;
    var css = [
      '.gh-pp__board{display:grid;gap:2px;padding:10px;background:var(--gh-panel);',
      'border:1px solid var(--gh-line);border-radius:14px;box-shadow:var(--gh-shadow-sm)}',
      '.gh-pp__cell{padding:0;border:0;border-radius:3px;background:var(--gh-cell-open);',
      'color:#4a5a78;display:grid;place-items:center;transition:color .12s,background .12s;overflow:hidden}',
      '.gh-pp__cell:hover{background:color-mix(in srgb,var(--gh-accent) 14%,var(--gh-cell-open))}',
      '.gh-pp__cell.is-sel{outline:2px solid var(--gh-accent);outline-offset:-2px}',
      '.gh-pp__cell.is-empty{background:color-mix(in srgb,var(--gh-cell-open) 60%,var(--gh-bg));color:transparent}',
      '.gh-pp__cell.is-cross{color:#3f4d66}',
      '.gh-pp__cell.is-leak{color:var(--gh-loss)}',
      '.gh-pp__svg{display:block;line-height:0}',
      '.gh-pp__svg svg{display:block}',
      '.gh-ng__info{display:flex;gap:10px;flex-wrap:wrap;justify-content:center;align-items:center;',
      'padding:8px 14px;background:var(--gh-panel);border:1px solid var(--gh-line);border-radius:99px}',
      '.gh-ms__stat{font-size:12.5px;color:var(--gh-fg-2);font-variant-numeric:tabular-nums}',
      '.gh-ms__stat b{font-family:var(--gh-mono);color:var(--gh-fg);font-weight:600}',
      '.gh-ms__stat--win{color:var(--gh-win);font-weight:600}',
      '.gh-ms__stat--lost{color:var(--gh-loss);font-weight:600}'
    ].join('');
    var s = document.createElement('style');
    s.id = 'gh-pp-style';
    s.textContent = css;
    document.head.appendChild(s);
  };

  Pipes.prototype.toolbar = function () {
    var self = this;
    var sizeOut = U.el('span', { class: 'muted', text: String(this.cellSize || 0) + 'px' });
    var size = U.el('input', {
      type: 'range', min: 16, max: 56, step: 2,
      value: this.cellSize || Math.max(18, Math.min(48, Math.floor(560 / Math.max(this.w, this.h)))),
      style: { width: '110px' },
      oninput: function (e) {
        self.cellSize = parseInt(e.target.value, 10);
        sizeOut.textContent = self.cellSize + 'px';
        self.render();
      }
    });
    return [
      U.el('button', { class: 'hub-btn', text: '⚙️ 自定义尺寸', onclick: function () { self.openCustom(); } }),
      U.el('button', { class: 'hub-btn', text: '👁 漏水高亮', onclick: function () { self.leaksOn = !self.leaksOn; self.render(); } }),
      U.el('button', { class: 'hub-btn', text: '💾 存档 / 读档', onclick: function () { GH.shell.openSlotsPanel(); } }),
      U.el('label', { class: 'gh-field', style: { flexDirection: 'row', alignItems: 'center', gap: '8px' } }, [
        U.el('span', { class: 'gh-field__label', text: '格子' }), size, sizeOut
      ])
    ];
  };

  Pipes.prototype.openCustom = function () {
    var self = this;
    var fw = B.numberField('宽', this.w, { min: 4, max: 40, default: 10 });
    var fh = B.numberField('高', this.h, { min: 4, max: 40, default: 10 });
    var fr = B.numberField('额外接口比例', this.extraRatio !== undefined ? this.extraRatio : 0.2,
      { min: 0, max: 0.6, step: 0.05, default: 0.2 });
    U.modal({
      title: '自定义接水管',
      width: '480px',
      body: U.el('div', { class: 'gh-form' }, [
        fw.el, fh.el, fr.el,
        U.el('p', { class: 'muted', style: { gridColumn: '1/-1' }, text: '额外接口比例越高，弯管和三通越多，越难。0.2 左右比较舒服。' })
      ]),
      actions: [
        { label: '取消' },
        {
          label: '生成', kind: 'primary',
          onClick: function () {
            self.difficulty = 'custom';
            self.w = Math.round(fw.value());
            self.h = Math.round(fh.value());
            self.extraRatio = fr.value();
            self.start({ difficulty: 'custom' });
            GH.shell.renderNav();
          }
        }
      ]
    });
  };

  B.registerGame({ meta: META, create: function (ctx) { return new Pipes(ctx); } });
})(window);
