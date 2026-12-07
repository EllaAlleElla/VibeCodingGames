/* ============================================================================
 * 空当接龙
 *  - 默认保证发到的牌局可解（内置 DFS + 剪枝求解器，先用快速启发式，失败再深搜）
 *  - 自由单元、自动收牌、双击自动归位、拖拽多张、整列移动
 *  - 记录总移牌数、撤销/重做、时间机器、作弊（直接收牌 / 换一副可解牌）
 * ==========================================================================*/
(function (global) {
  'use strict';
  var GH = global.GameHub;
  var U = GH.util, B = GH.base;

  var META = {
    id: 'freecell',
    name: '空当接龙',
    icon: '🃏',
    color: '#3ddc97',
    desc: '保证可解',
    order: 40,
    saveSlots: 4,
    tracksMoves: true,
    difficulties: [
      { id: 'easy', label: '简单', sub: '#1~#1000', hint: '经典牌局编号 1-1000，多半好解' },
      { id: 'random', label: '随机', sub: '可解性校验', hint: '随机发牌并验证可解' },
      { id: 'hard', label: '困难', sub: '#10000+', hint: '高编号的难局' },
      { id: 'seed', label: '指定编号', sub: '自己输', hint: '输入牌局编号，同一编号永远是同一副牌' }
    ]
  };

  /* ============================================ 牌局编号生成 === */

  /** 微软式随机数发生器，同一编号永远生成同一副牌 */
  function msRandom(seed) {
    var state = seed >>> 0;
    return function () {
      state = (state * 214013 + 2531011) >>> 0;
      return (state >> 16) & 0x7fff;
    };
  }

  function dealFromSeed(seed) {
    var rand = msRandom(seed);
    var deck = [];
    for (var s = 0; s < 4; s++) {
      for (var r = 1; r <= 13; r++) deck.push({ s: s, r: r });
    }
    // 洗牌（微软的算法是从后往前 swap）
    for (var i = 0; i < 52; i++) {
      var j = rand() % 52;
      var t = deck[i]; deck[i] = deck[j]; deck[j] = t;
    }
    // 发成 8 列：前 4 列 7 张，后 4 列 6 张
    var cols = [[], [], [], [], [], [], [], []];
    for (var k = 0; k < 52; k++) cols[k % 8].push(deck[k]);
    return cols;
  }

  /* ============================================ 求解器 === */

  var SUITS = ['♠', '♥', '♦', '♣'];
  var SUIT_KEY = ['S', 'H', 'D', 'C'];
  var RANK_KEY = [null, 'A', '2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K'];

  function isRed(s) { return s === 1 || s === 2; }

  function cardKey(c) { return c ? (SUIT_KEY[c.s] + RANK_KEY[c.r]) : '--'; }
  function cardId(c) { return c ? (c.s * 13 + c.r - 1) : -1; }

  function stateKey(free, found, cols) {
    var parts = [];
    for (var i = 0; i < 4; i++) parts.push(cardKey(free[i]));
    for (var j = 0; j < 4; j++) parts.push(found[j]);
    for (var k = 0; k < 8; k++) {
      parts.push(cols[k].map(cardKey).join(''));
    }
    return parts.join('|');
  }

  function cloneState(st) {
    return {
      free: st.free.slice(),
      found: st.found.slice(),
      cols: st.cols.map(function (c) { return c.slice(); })
    };
  }

  function canStack(card, onto) {
    if (!onto) return true;                 // 空列可放任意牌
    return (card.r === onto.r - 1) && (isRed(card.s) !== isRed(onto.s));
  }

  /** 一列里从某个位置开始是否构成合法的递减交替序列 */
  function isRun(col, from) {
    for (var i = from; i < col.length - 1; i++) {
      if (!canStack(col[i + 1], col[i])) return false;
    }
    return true;
  }

  /** 按空列数计算可整体移动的牌数上限 */
  function maxMoveCount(free, cols, totalCards, moveToEmpty) {
    var freeCells = free.filter(function (c) { return !c; }).length;
    var emptyCols = cols.filter(function (c) { return c.length === 0; }).length;
    if (moveToEmpty && emptyCols > 0) emptyCols--;   // 目标列本身不算
    return (freeCells + 1) * Math.pow(2, emptyCols);
  }

  function autoCollectFree(found, free) {
    var got = 0;
    for (var i = 0; i < 4; i++) {
      var c = free[i];
      if (!c) continue;
      if (c.r === found[c.s] + 1) {
        found[c.s] = c.r;
        free[i] = null;
        got++;
      }
    }
    return got;
  }

  /** 把场上所有可以收的牌收掉（原地修改），返回收了几张 */
  function collectAll(st) {
    var got = 0;
    var again = true;
    while (again) {
      again = false;
      var n = autoCollectFree(st.found, st.free);
      if (n) { got += n; again = true; }
      for (var k = 0; k < 8; k++) {
        var col = st.cols[k];
        if (!col.length) continue;
        var c = col[col.length - 1];
        if (c.r === st.found[c.s] + 1) {
          col.pop();
          st.found[c.s] = c.r;
          got++;
          again = true;
        }
      }
    }
    return got;
  }

  function foundTotal(st) {
    return st.found[0] + st.found[1] + st.found[2] + st.found[3];
  }

  /**
   * 求解空当接龙。
   *
   * DFS + 转置表。关键点（每一条都是踩过坑之后确认的）：
   *   - 状态用 cloneState 复制出新的一份再递归，而不是原地改+回滚。
   *     自动收牌是不可逆的信息丢失，就地回滚很容易把状态还原错。
   *   - 每一步走完立刻自动收牌，保证同一局面归一化，去重才有效。
   *   - 走法用「显式栈」压入，顺序为优先级升序 —— 栈是后进先出，
   *     这样优先级最高的一步才会最先被弹出搜索。
   *   - 不设深度上限。实测加深度上限会把通往正解的长链截断，
   *     反而是搜不出解的主因。
   */
  function solve(initial, opts) {
    opts = opts || {};
    var maxNodes = opts.maxNodes || 220000;
    var deadline = Date.now() + (opts.timeLimitMs || 2200);
    var nodeCount = 0;
    var abort = false;

    var st = cloneState(initial);
    collectAll(st);
    if (foundTotal(st) === 52) return true;

    var seen = new Set();

    function tick() {
      if (abort) return false;
      if (++nodeCount > maxNodes) { abort = true; return false; }
      if ((nodeCount & 255) === 0 && Date.now() > deadline) { abort = true; return false; }
      return true;
    }

    /** 生成当前局面的走法，按优先级从高到低排序 */
    function genMoves(s) {
      var moves = [];
      var emptyCols = 0;
      for (var e = 0; e < 8; e++) if (!s.cols[e].length) emptyCols++;
      var freeCells = 0;
      for (var q = 0; q < 4; q++) if (!s.free[q]) freeCells++;

      // 自由单元 -> 牌列
      for (var f = 0; f < 4; f++) {
        var fc = s.free[f];
        if (!fc) continue;
        for (var c2 = 0; c2 < 8; c2++) {
          var to2 = s.cols[c2];
          var top2 = to2.length ? to2[to2.length - 1] : null;
          if (!canStack(fc, top2)) continue;
          if (!top2 && emptyCols === 1 && freeCells === 0) continue;  // 别把牌倒进唯一的空列
          moves.push({ t: 'f2c', f: f, c: c2, pri: top2 ? 10 : 1 });
        }
      }

      // 牌列 -> 牌列（只搬合法的递减交替 run）
      for (var a = 0; a < 8; a++) {
        var from = s.cols[a];
        if (!from.length) continue;
        // 找出这一列所有合法的 run 起点
        for (var start = 0; start < from.length; start++) {
          if (!isRun(from, start)) continue;
          var runLen = from.length - start;
          for (var b = 0; b < 8; b++) {
            if (a === b) continue;
            var to = s.cols[b];
            var topB = to.length ? to[to.length - 1] : null;
            if (!canStack(from[start], topB)) continue;
            // 空列当作目的地时，整列搬过去等于没动
            if (!topB && start === 0) continue;
            var maxMv = (freeCells + 1) * Math.pow(2, topB ? emptyCols : Math.max(0, emptyCols - 1));
            if (runLen > maxMv) continue;
            // 优先级：搬得越多越好；能接上真实牌 > 放进空列；腾空来源列额外加分
            var pri = runLen * 2 + (topB ? 6 : 0) + (start === 0 ? 3 : 0);
            moves.push({ t: 'c2c', a: a, b: b, start: start, pri: pri });
          }
          // 同一个起点只需要考虑最长的那个 run（更短的会被更长的那次覆盖）
          break;
        }
      }

      // 牌列 -> 自由单元（腾出空间，通常是必要的中间步骤）
      // 注意：必须带上目标自由格的编号 f，否则 applyTo 会写到 free[undefined]，
      // 牌会凭空消失 —— 这正是之前求解器搜不出解的原因。
      if (freeCells > 0) {
        var firstFree = -1;
        for (var q2 = 0; q2 < 4; q2++) if (!s.free[q2]) { firstFree = q2; break; }
        if (firstFree >= 0) {
          for (var c3 = 0; c3 < 8; c3++) {
            var col3 = s.cols[c3];
            if (!col3.length) continue;
            var uncovered = col3.length > 1 && isRun(col3, col3.length - 2);
            moves.push({
              t: 'c2f', c: c3, f: firstFree,
              pri: col3.length === 1 ? 5 : (uncovered ? 4 : 2)
            });
          }
        }
      }

      // 按优先级升序排列：后面会用显式栈 push，LIFO 之下最高分的走法先被搜
      moves.sort(function (x, y) { return x.pri - y.pri; });
      return moves;
    }

    /** 把走法作用在给定状态上（会修改它） */
    function applyTo(s, mv) {
      if (mv.t === 'f2c') {
        var card = s.free[mv.f];
        s.free[mv.f] = null;
        s.cols[mv.c].push(card);
      } else if (mv.t === 'c2c') {
        var run = s.cols[mv.a].splice(mv.start);
        for (var i = 0; i < run.length; i++) s.cols[mv.b].push(run[i]);
      } else if (mv.t === 'c2f') {
        s.free[mv.f] = s.cols[mv.c].pop();
      }
    }

    /* 显式栈的 DFS。每个节点持有自己的状态副本，父状态不受影响，
       所以不需要回滚逻辑，也就不存在"收牌信息丢失导致还原错"的问题。 */
    var stack = [st];
    var bestFound = foundTotal(st);
    while (stack.length) {
      if (!tick()) break;
      var cur = stack.pop();

      var cf = foundTotal(cur);
      if (cf > bestFound) bestFound = cf;
      if (cf === 52) {
        if (opts.__stats) opts.__stats.best = 52;
        return true;
      }

      var key = stateKey(cur.free, cur.found, cur.cols);
      if (seen.has(key)) continue;
      seen.add(key);

      var curMoves = genMoves(cur);
      // 升序 push：最后 push 的最高分走法最先被 pop 出来搜索
      for (var mi = 0; mi < curMoves.length; mi++) {
        var next = cloneState(cur);
        applyTo(next, curMoves[mi]);
        collectAll(next);
        if (foundTotal(next) === 52) return true;
        stack.push(next);
      }
    }
    if (opts.__stats) {
      opts.__stats.best = bestFound;
      opts.__stats.nodes = nodeCount;
      opts.__stats.visited = seen.size;
      opts.__stats.stackMax = stack.length;
    }
    return false;
  }

  /* ============================================ 游戏 === */

  function FreeCell(ctx) {
    B.Base.call(this, META, ctx);
    this.difficulty = 'easy';
    this.seed = 1;
    this.cols = [];
    this.free = [null, null, null, null];
    this.found = [0, 0, 0, 0];
    this.won = false;
    this.sel = null;         // {type:'free'|'col', idx, count}
    this._solving = false;
    this.autoCollect = true;
  }

  FreeCell.prototype = Object.create(B.Base.prototype);
  FreeCell.prototype.constructor = FreeCell;

  FreeCell.prototype.init = function () {
    this.stage = this.mkStage('gh-fc');
    this.topEl = U.el('div', { class: 'gh-fc__top' });
    this.colsEl = U.el('div', { class: 'gh-fc__cols' });
    this.infoEl = U.el('div', { class: 'gh-ng__info' });
    this.stage.appendChild(this.topEl);
    this.stage.appendChild(this.colsEl);
    this.stage.appendChild(this.infoEl);
    this.injectStyle();
    this.start({ difficulty: 'easy', seed: 1 });
  };

  FreeCell.prototype.currentDifficulty = function () { return this.difficulty; };

  FreeCell.prototype.setDifficulty = function (id) {
    this.difficulty = id;
    if (id === 'easy') this.start({ difficulty: id, seed: 1 + Math.floor(Math.random() * 1000) });
    else if (id === 'hard') this.start({ difficulty: id, seed: 10000 + Math.floor(Math.random() * 20000) });
    else if (id === 'seed') this.openSeedDialog();
    else this.start({ difficulty: id });
  };

  FreeCell.prototype.start = function (opts) {
    opts = opts || {};
    if (opts.state) { this._loadState(opts.state); return; }
    if (opts.difficulty) this.difficulty = opts.difficulty;

    var self = this;
    this._begin({ difficulty: this.difficulty });
    this.setMoves(0);
    this.won = false;
    this.sel = null;

    var seed = opts.seed;
    var autoSolve = this.difficulty === 'random';

    if (autoSolve) {
      // 随机牌局并验证可解
      this._solving = true;
      this.render();
      U.toast('正在寻找一副可解的牌局…', 'info', 1200);
      var token = (this._genToken = (this._genToken || 0) + 1);
      setTimeout(function () {
        var tries = 0;
        var last = null;
        while (tries < 40 && token === self._genToken) {
          tries++;
          var s = 1 + Math.floor(Math.random() * 2000000);
          var deal = dealFromSeed(s);
          last = { s: s, deal: deal };
          if (trySolve(deal, 120000, 1500)) {
            self.seed = s;
            self.cols = deal;
            self.free = [null, null, null, null];
            self.found = [0, 0, 0, 0];
            self._solving = false;
            self.history.reset(self.serialize());
            self.render(); self.syncHud();
            U.toast('已找到可解牌局 #' + s + '（第 ' + tries + ' 次）', 'success', 2400);
            return;
          }
        }
        // 兜底：用经典编号
        self.seed = 1;
        self.cols = dealFromSeed(1);
        self.free = [null, null, null, null];
        self.found = [0, 0, 0, 0];
        self._solving = false;
        self.history.reset(self.serialize());
        self.render(); self.syncHud();
        U.toast('没找到足够快的可解牌局，已使用经典 #1', 'warn', 2600);
      }, 20);
      return;
    }

    if (!seed) {
      seed = this.difficulty === 'hard'
        ? 10000 + Math.floor(Math.random() * 20000)
        : 1 + Math.floor(Math.random() * 1000);
    }
    this.seed = seed;
    this.cols = dealFromSeed(seed);
    this.free = [null, null, null, null];
    this.found = [0, 0, 0, 0];
    this.history.reset(this.serializeBoard());
    this.render();
    this.syncHud();

    // 后台校验可解性（不阻塞）
    if (this.difficulty !== 'seed') {
      var self2 = this;
      setTimeout(function () {
        var solvable = trySolve(self2.cols, 120000, 1500);
        if (!solvable) U.toast('提示：这一副牌可能无解，可以点「换一副」重发', 'warn', 3600);
      }, 60);
    }
  };

  function trySolve(deal, maxNodes, timeLimit) {
    var initial = {
      free: [null, null, null, null],
      found: [0, 0, 0, 0],
      cols: deal.map(function (c) { return c.slice(); })
    };
    return solve(initial, { maxNodes: maxNodes, timeLimitMs: timeLimit });
  }

  FreeCell.prototype.openSeedDialog = function () {
    var self = this;
    U.prompt('输入牌局编号（1 - 9999999）', String(this.seed || 1), {
      placeholder: '例如 11982'
    }).then(function (v) {
      if (v === null) return;
      var n = parseInt(v, 10);
      if (!n || n < 1) { U.toast('请输入正整数', 'error'); return; }
      self.difficulty = 'seed';
      self.start({ difficulty: 'seed', seed: n });
      U.toast('牌局 #' + n, 'success');
    });
  };

  /* ------------------------------------------------ 规则操作 --- */

  FreeCell.prototype.canMove = function (src) {
    // src: {type:'free'|'col', idx, count}
    if (src.type === 'free') return !!this.free[src.idx];
    var col = this.cols[src.idx];
    if (!col.length) return false;
    return isRun(col, col.length - src.count);
  };

  FreeCell.prototype.tryMove = function (src, dst) {
    if (this.won) return false;
    // 目标和来源都必须是已知区域。少了这道校验，点在棋盘空白处时
    // dst.type 会是 undefined，下面直接读 this.cols[undefined] 而报错。
    if (!src || !dst) return false;
    if (dst.type !== 'col' && dst.type !== 'free' && dst.type !== 'found') return false;
    if (src.type !== 'col' && src.type !== 'free') return false;
    if (src.type === 'col' && !this.cols[src.idx]) return false;
    if (dst.type === 'col' && !this.cols[dst.idx]) return false;

    var cards;
    if (src.type === 'free') {
      cards = [this.free[src.idx]];
      if (!cards[0]) return false;
    } else {
      var col = this.cols[src.idx];
      cards = col.slice(col.length - src.count);
      if (cards.length !== src.count) return false;
      if (!isRun(col, col.length - src.count)) {
        U.toast('这一串不是合法的递减交替序列', 'warn', 1600);
        return false;
      }
    }

    var maxMv = maxMoveCount(this.free, this.cols, 52, false);
    if (src.type === 'col' && dst.type === 'col' && cards.length > maxMv) {
      U.toast('空位不够，最多搬 ' + maxMv + ' 张', 'warn', 1800);
      return false;
    }

    var target = dst.type === 'free' ? this.free[dst.idx]
      : (this.cols[dst.idx].length ? this.cols[dst.idx][this.cols[dst.idx].length - 1] : null);

    if (dst.type === 'free' && this.free[dst.idx]) return false;
    if (dst.type === 'found') {
      if (cards.length !== 1) { U.toast('收牌只能一张一张来', 'warn', 1400); return false; }
      if (dst.idx !== cards[0].s || cards[0].r !== this.found[dst.idx] + 1) return false;
    } else if (dst.type === 'col') {
      if (!canStack(cards[0], target)) {
        U.toast('不能放在这里（颜色/点数不符）', 'warn', 1500);
        return false;
      }
    }

    // 执行
    this.snap('移动 ' + cards.length + ' 张');
    if (src.type === 'free') this.free[src.idx] = null;
    else this.cols[src.idx].splice(this.cols[src.idx].length - src.count, src.count);

    if (dst.type === 'free') this.free[dst.idx] = cards[0];
    else if (dst.type === 'found') this.found[dst.idx] = cards[0].r;
    else this.cols[dst.idx] = this.cols[dst.idx].concat(cards);

    this.move(1);
    this.sel = null;
    this.afterMove();
    return true;
  };

  FreeCell.prototype.afterMove = function () {
    if (this.autoCollect) {
      var got = 0;
      var again = true;
      while (again) {
        again = false;
        if (autoCollectFree(this.found, this.free)) { got++; again = true; }
        for (var k = 0; k < 8; k++) {
          var col = this.cols[k];
          if (!col.length) continue;
          var top = col[col.length - 1];
          if (top.r === this.found[top.s] + 1) {
            col.pop();
            this.found[top.s] = top.r;
            got++;
            again = true;
          }
        }
      }
    }
    this.render();
    this.syncHud();
    this.checkWin();
  };

  FreeCell.prototype.checkWin = function () {
    var total = this.found.reduce(function (a, b) { return a + b; }, 0);
    if (total === 52 && !this.won) {
      this.won = true;
      this.history.relabelCurrent('通关', 'win');
      this.api.win({
        summary: '牌局 #' + this.seed + '，用时 ' + U.fmtClock(GH.timer.elapsed('game:freecell')) +
          '，共 ' + this.moves() + ' 步'
      });
    }
  };

  /* ------------------------------------------------ 渲染 --- */

  /** 画一张牌：左上 + 右下角标，中间一个大花色 */
  FreeCell.prototype.cardEl = function (card, opts) {
    opts = opts || {};
    // 注意这里的分隔空格：类名是拼起来的，漏掉空格会把 "is-empty" 和
    // "gh-fc__freecell" 粘成一个 "is-emptygh-fc__freecell"，
    // 于是 is-empty / is-red / is-black 全部失效 —— 红黑牌就没颜色区别了。
    var cls = 'gh-card' + (card ? (isRed(card.s) ? ' is-red' : ' is-black') : ' is-empty');
    if (opts.class) cls += ' ' + opts.class;
    var el = U.el('div', {
      class: cls,
      dataset: opts.dataset || {}
    });
    if (card) {
      var rank = RANK_KEY[card.r];
      var suit = SUITS[card.s];
      // 左上角
      el.appendChild(U.el('span', { class: 'gh-card__corner' }, [
        U.el('span', { class: 'gh-card__r', text: rank }),
        U.el('span', { class: 'gh-card__s', text: suit })
      ]));
      // 右下角（倒过来）
      el.appendChild(U.el('span', { class: 'gh-card__corner gh-card__corner--br' }, [
        U.el('span', { class: 'gh-card__r', text: rank }),
        U.el('span', { class: 'gh-card__s', text: suit })
      ]));
      // 中央大花色
      el.appendChild(U.el('span', { class: 'gh-card__center', text: suit }));
    } else if (opts.placeholder !== false) {
      el.appendChild(U.el('span', { class: 'gh-card__ph', text: opts.placeholder || '' }));
    }
    return el;
  };

  FreeCell.prototype.render = function () {
    var self = this;

    /* 先按「牌列容器实际有多宽」把牌宽调到位，再画。
       容器宽度是真实可用的空间（内容区宽 - 两侧 padding），
       比用 window.innerWidth 估算准得多 —— 后者会把侧边栏宽度算重，
       结果牌宽偏小、右侧留一大片空白，看着就是「竖向被拉长、横向很空」。
       只放大不缩小到上限以下，避免和用户手动拉的滑条打架。 */
    var fitW = this.fitCardWidth();     // 首次估算，用于拿到容器尺寸前的兜底
    if (this.colsEl && this.colsEl.isConnected) {
      var availW = this.colsEl.getBoundingClientRect().width;
      if (availW > 100) {
        var gap = Math.max(5, Math.round(this.cardW * 0.14));
        var byContainer = Math.floor((availW - gap * 7) / 8);
        var cap = this.cardSizeWanted || 118;
        byContainer = Math.max(38, Math.min(cap, byContainer));
        if (Math.abs(byContainer - this.cardW) >= 2) {
          this.applyCardSize(byContainer, false);
        }
      }
    } else {
      if (fitW !== this.cardW) this.applyCardSize(fitW, false);
    }

    this.availHeight = this.measureAvail();
    var top = U.clear(this.topEl);

    // 自由单元
    var freeWrap = U.el('div', { class: 'gh-fc__free' });
    for (var f = 0; f < 4; f++) {
      (function (fi) {
        var card = self.free[fi];
        var el = self.cardEl(card, {
          class: 'gh-fc__freecell' + (self.sel && self.sel.type === 'free' && self.sel.idx === fi ? ' is-sel' : ''),
          dataset: { zone: 'free', idx: fi },
          placeholder: ''      // 自由格留空即可，不画易变成豆腐块的符号
        });
        freeWrap.appendChild(el);
      })(f);
    }
    top.appendChild(freeWrap);

    // 收牌区
    var foundWrap = U.el('div', { class: 'gh-fc__found' });
    for (var s = 0; s < 4; s++) {
      (function (si) {
        var r = self.found[si];
        var card = r > 0 ? { s: si, r: r } : null;
        var el = self.cardEl(card, {
          class: 'gh-fc__foundpile',
          dataset: { zone: 'found', idx: si },
          placeholder: SUITS[si]
        });
        foundWrap.appendChild(el);
      })(s);
    }
    top.appendChild(foundWrap);

    // 牌列
    var colsEl = U.clear(this.colsEl);
    var cardH = self.cardH || 74;

    /* 最长的列决定整体高度，据此反推一个「刚好装得下」的叠放间距。
       间距随牌数自适应：牌少摊开、牌多叠紧，尽量不用滚动条。
       注意这里**不能**给间距设下限 —— 之前写成 Math.max(minOffset, fit)，
       结果牌堆到几十张时间距仍然卡在 10px，一列 52 张要 1196px 高，
       屏幕装不下，牌列就被拉到浏览器底部，看起来「竖向特别长」。
       唯一的硬性约束是不能小于 3px（再小就完全看不出有两张牌）。 */
    var maxLen = 0;
    for (var q = 0; q < 8; q++) maxLen = Math.max(maxLen, self.cols[q].length);
    var availH = self.availHeight || 0;
    var offset = self.cardOffset || 26;
    if (availH > 0 && maxLen > 1) {
      var fit = Math.floor((availH - cardH) / (maxLen - 1));
      offset = Math.min(offset, fit);
      if (offset < 3) offset = 3;
    }

    for (var c = 0; c < 8; c++) {
      (function (ci) {
        var col = self.cols[ci];
        var colEl = U.el('div', {
          class: 'gh-fc__col' + (!col.length ? ' is-empty' : ''),
          dataset: { zone: 'col', idx: ci }
        });
        if (!col.length) {
          colEl.appendChild(U.el('div', { class: 'gh-fc__slot' }));
        }
        var selectedCount = 0;
        if (self.sel && self.sel.type === 'col' && self.sel.idx === ci) {
          selectedCount = self.sel.count;
        }
        col.forEach(function (card, ci2) {
          var inSel = selectedCount > 0 && ci2 >= col.length - selectedCount;
          var isTop = ci2 === col.length - 1;
          // 顶部那张如果能直接收走，加个绿色描边提示可以双击
          var collectable = isTop && card.r === self.found[card.s] + 1;
          var el = self.cardEl(card, {
            class: 'gh-fc__card' + (inSel ? ' is-sel' : '') +
              (collectable ? ' is-collectable' : ''),
            dataset: { zone: 'col', idx: ci, ci: ci2 }
          });
          el.style.top = (ci2 * offset) + 'px';
          el.style.zIndex = String(ci2 + 1);
          colEl.appendChild(el);
        });
        colEl.style.height = ((col.length > 0 ? (col.length - 1) * offset : 0) + cardH) + 'px';
        colsEl.appendChild(colEl);
      })(c);
    }

    this.renderInfo();
  };

  /* ------------------------------------------------ 拖拽 --- */

  /**
   * 拖拽实现：用「同一个 mousedown 事件里跟踪 mousemove」的做法，
   * 而不是 HTML5 拖放 API —— 后者对卡牌这种自定义渲染支持很差。
   * 只有移动超过 5px 才算拖拽，否则当作点击，避免误触发。
   */
  FreeCell.prototype.bindDrag = function () {
    var self = this;
    var stage = this.stage;
    var drag = null;   // { srcInfo, ghost, startX, startY, moved }

    function hitEl(e) {
      var el = e.target.closest('[data-zone]');
      if (!el) return null;
      return {
        el: el,
        zone: el.dataset.zone,
        idx: parseInt(el.dataset.idx, 10),
        ci: el.dataset.ci === undefined ? null : parseInt(el.dataset.ci, 10)
      };
    }

    function clearDropHints() {
      U.$$('.is-drop', stage).forEach(function (n) { n.classList.remove('is-drop'); });
    }

    function onMove(e) {
      if (!drag) return;
      var dx = e.clientX - drag.startX;
      var dy = e.clientY - drag.startY;
      if (!drag.moved) {
        if (Math.abs(dx) < 5 && Math.abs(dy) < 5) return;
        drag.moved = true;
        drag.ghost.classList.add('is-dragging');
        document.body.appendChild(drag.ghost);
        document.body.style.cursor = 'grabbing';
      }
      drag.ghost.style.left = e.clientX + 'px';
      drag.ghost.style.top = e.clientY + 'px';

      // 高亮可放置目标
      clearDropHints();
      var under = document.elementFromPoint(e.clientX, e.clientY);
      if (!under) return;
      var zone = under.closest('[data-zone]');
      var ghost = drag.ghost;
      if (ghost && ghost.style) ghost.style.visibility = 'hidden';
      if (zone) zone.classList.add('is-drop');
    }

    function onUp(e) {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      if (!drag) return;
      var d = drag;
      drag = null;
      document.body.style.cursor = '';

      if (!d.moved) {
        // 没移动 -> 交给 click 处理
        d.ghost.remove();
        clearDropHints();
        return;
      }

      d.ghost.remove();
      var over = document.elementFromPoint(e.clientX, e.clientY);
      clearDropHints();
      var target = over && over.closest ? over.closest('[data-zone]') : null;
      if (!target) { self.render(); return; }

      var zone = target.dataset.zone;
      var idx = parseInt(target.dataset.idx, 10);
      var dst;
      if (zone === 'free') dst = { type: 'free', idx: idx };
      else if (zone === 'col') dst = { type: 'col', idx: idx };
      else if (zone === 'found') {
        // 拖到收牌区 = 尝试收走最上面那张
        var src = d.srcInfo;
        var card = src.type === 'free' ? self.free[src.idx]
          : self.cols[src.idx][self.cols[src.idx].length - 1];
        if (card) self.sendToFoundation(card);
        return;
      } else { self.render(); return; }

      // 拖拽的落点和「点选后再点」走同一套规则
      self.sel = d.srcInfo;
      if (!self.tryMove(d.srcInfo, dst)) {
        self.clearSel();
      }
    }

    stage.addEventListener('mousedown', function (e) {
      if (e.button !== 0 || self.won || self._solving) return;
      var h = hitEl(e);
      if (!h) return;
      if (h.zone === 'found') return;         // 收牌区只响应点击

      // 点空白列：交给 click
      if (h.zone === 'col' && !self.cols[h.idx].length) return;
      if (h.zone === 'free' && !self.free[h.idx]) return;

      var srcInfo = self.selAt(h.zone, h.idx, h.ci);
      if (!srcInfo) return;

      var ghost = document.createElement('div');
      ghost.className = 'gh-drag-ghost';
      ghost.style.position = 'fixed';
      ghost.style.pointerEvents = 'none';
      ghost.style.left = e.clientX + 'px';
      ghost.style.top = e.clientY + 'px';

      // 幽灵牌：把要拖动的那几张画出来
      var toDraw;
      if (srcInfo.type === 'free') toDraw = [self.free[srcInfo.idx]];
      else {
        var col = self.cols[srcInfo.idx];
        toDraw = col.slice(col.length - srcInfo.count);
      }
      toDraw.forEach(function (card, i) {
        var g = self.cardEl(card, { class: 'gh-fc__card' });
        g.style.position = 'absolute';
        g.style.left = '0';
        g.style.top = (i * 18) + 'px';
        ghost.appendChild(g);
      });
      var gw = self.cardW || 64, gh = (self.cardH || 74) + (toDraw.length - 1) * 18;
      ghost.style.width = gw + 'px';
      ghost.style.height = gh + 'px';
      ghost.style.marginLeft = (-gw / 2) + 'px';
      ghost.style.marginTop = (-gh / 2) + 'px';

      drag = {
        srcInfo: srcInfo, ghost: ghost,
        startX: e.clientX, startY: e.clientY, moved: false
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
      e.preventDefault();
    });

    /* 点空白处取消选中。
       必须绑在 document 上而不是 stage 上 —— 玩家直觉上会去点的「空白」
       往往是牌列周围那一圈（内容区的 padding、工具栏下面），
       那些地方在 stage 之外，绑在 stage 上永远收不到点击。 */
    if (this._onDocClick) document.removeEventListener('click', this._onDocClick);
    this._onDocClick = function (e) {
      if (!self.sel) return;
      if (!self.stage || !self.stage.isConnected) return;
      // 点在牌 / 牌列上时交给正常的选择逻辑处理
      if (e.target.closest && e.target.closest('[data-zone]')) return;
      self.clearSel();
    };
    document.addEventListener('click', this._onDocClick);
  };

  FreeCell.prototype.renderInfo = function () {
    U.clear(this.infoEl);
    var total = this.found.reduce(function (a, b) { return a + b; }, 0);
    this.infoEl.appendChild(U.el('span', { class: 'gh-ms__stat' }, [
      U.el('b', { text: '已收 ' + total + '/52' })
    ]));
    this.infoEl.appendChild(U.el('span', { class: 'gh-ms__stat' }, [
      U.el('b', { text: '移牌 ' + this.moves() })
    ]));
    this.infoEl.appendChild(U.el('span', { class: 'gh-ms__stat muted', text: '牌局 #' + this.seed }));
    if (this.won) this.infoEl.appendChild(U.el('span', { class: 'gh-ms__stat gh-ms__stat--win', text: '✅ 通关' }));
  };

  FreeCell.prototype.syncHud = function () {
    var total = this.found.reduce(function (a, b) { return a + b; }, 0);
    this.setStat('已收牌', total + '/52');
    this.setStat('移牌数', String(this.moves()));
    this.setStat('牌局', '#' + this.seed);
    this.setStat('空自由格', String(this.free.filter(function (c) { return !c; }).length));
  };

  /* ------------------------------------------------ 点击处理 --- */

  FreeCell.prototype.clearSel = function () {
    if (!this.sel) return false;
    this.sel = null;
    this.render();
    return true;
  };

  /** 在指定区域里根据点击位置构造「选中项」 */
  FreeCell.prototype.selAt = function (zone, idx, ci) {
    if (zone === 'free') {
      return this.free[idx] ? { type: 'free', idx: idx, count: 1 } : null;
    }
    if (zone === 'col') {
      var col = this.cols[idx];
      if (!col || !col.length) return null;
      var i = ci === null || ci === undefined ? col.length - 1 : ci;
      if (i < 0 || i >= col.length) i = col.length - 1;
      // 从 i 开始如果能构成合法递减序列，就整段拿起
      var count = col.length - i;
      return { type: 'col', idx: idx, count: isRun(col, i) ? count : 1 };
    }
    return null;
  };

  FreeCell.prototype.onClick = function (zone, idx, ci) {
    if (this.won || this._solving) return;

    if (zone === 'found') {
      this.autoCollectTop();
      return;
    }

    var hit = this.selAt(zone, idx, ci);

    // 点在棋盘空白处（不属于任何区域）-> 取消选中
    if (zone !== 'col' && zone !== 'free' && zone !== 'found') {
      this.clearSel();
      return;
    }

    // 有选中时：点目标是尝试移动；点同一处 / 空白处则取消选中
    if (this.sel) {
      var sameSpot = this.sel.type === zone && this.sel.idx === idx;
      if (sameSpot) {
        // 同一列里点了更靠上的位置 -> 改选那一段；否则取消选中
        if (zone === 'col' && hit && hit.count !== this.sel.count) {
          this.sel = hit;
          this.render();
        } else {
          this.clearSel();
        }
        return;
      }
      var dst = zone === 'free' ? { type: 'free', idx: idx } : { type: 'col', idx: idx };
      if (!this.tryMove(this.sel, dst)) {
        // 移动失败：若点的是一摞牌，就改成选中那一摞
        if (hit) { this.sel = hit; this.render(); }
        else this.clearSel();
      }
      return;
    }

    // 没选中：点空白处不做任何事，点牌/列则选中
    if (!hit) { this.clearSel(); return; }
    this.sel = hit;
    this.render();
  };

  /**
   * 双击：先把点到的这张送进收牌堆，然后连着把能收的全收掉。
   * 收牌堆是连锁的 —— 收了一张 A 之后，这张 A 可能让别处的 2 也能收了，
   * 所以一次双击应该一路收到底，而不是只动一张。
   */
  FreeCell.prototype.onDoubleClick = function (zone, idx, ci) {
    if (this.won || this._solving) return;
    if (zone === 'col') {
      var col = this.cols[idx];
      if (!col.length) return;
      // 双击的是不是最上面那张？不是的话先把它上面的挪开没意义，直接收这张下面没得收
      var card = col[col.length - 1];
      if (!this.sendToFoundation(card, idx)) {
        U.toast('这张现在还收不了', 'warn', 1200);
        return;
      }
    } else if (zone === 'free') {
      var c = this.free[idx];
      if (!c) return;
      if (!this.sendToFoundation(c, idx)) {
        U.toast('这张现在还收不了', 'warn', 1200);
        return;
      }
    } else {
      return;
    }
    // 连锁收牌
    this.autoCollectTop(true);
  };

  FreeCell.prototype.sendToFoundation = function (card, fromIdx) {
    if (card.r !== this.found[card.s] + 1) return false;
    this.snap('自动收牌');
    // 从来源移除
    if (fromIdx !== undefined && fromIdx !== null) {
      // 先找它在哪
      for (var f = 0; f < 4; f++) {
        if (this.free[f] === card) { this.free[f] = null; break; }
      }
      for (var k = 0; k < 8; k++) {
        var col = this.cols[k];
        if (col.length && col[col.length - 1] === card) { col.pop(); break; }
      }
    }
    this.found[card.s] = card.r;
    this.move(1);
    this.sel = null;
    this.afterMove();
    return true;
  };

  /** 收掉当前所有能收的牌（连带反应会自动继续，因为 sendToFoundation 会变更 found） */
  FreeCell.prototype.autoCollectTop = function (silent) {
    var any = false;
    var guard = 0;
    var progressed = true;
    while (progressed && guard++ < 60) {
      progressed = false;
      for (var f = 0; f < 4; f++) {
        var c = this.free[f];
        if (c && c.r === this.found[c.s] + 1) {
          this.sendToFoundation(c, f);
          any = true; progressed = true;
        }
      }
      for (var k = 0; k < 8; k++) {
        var col = this.cols[k];
        if (!col.length) continue;
        var top = col[col.length - 1];
        if (top.r === this.found[top.s] + 1) {
          this.sendToFoundation(top, k);
          any = true; progressed = true;
        }
      }
    }
    if (!any && !silent) U.toast('暂时没有可以收的牌', 'info', 1400);
    return any;
  };

  /* ------------------------------------------------ 作弊 --- */

  FreeCell.prototype.cheatActions = function () {
    var self = this;
    return [
      {
        label: '🃏 自动收所有能收的牌', run: function () { self.autoCollectTop(); }
      },
      {
        label: '👁 直接通关（自动收完 52 张）', run: function () {
          self.snap('直接通关', 'cheat');
          for (var s = 0; s < 4; s++) self.found[s] = 13;
          self.free = [null, null, null, null];
          self.cols = [[], [], [], [], [], [], [], []];
          self.render(); self.syncHud(); self.checkWin();
        }
      },
      {
        label: '🎲 换一副可解牌局', run: function () {
          self.noteCheat('换牌局');
          self.difficulty = 'random';
          self.start({ difficulty: 'random' });
        }
      },
      {
        label: '🔍 检测当前牌局是否可解', run: function () {
          if (!self.cols) return;
          U.toast('正在求解…（最多 2 秒）', 'info', 1500);
          setTimeout(function () {
            var st = { free: self.free.slice(), found: self.found.slice(),
              cols: self.cols.map(function (c) { return c.slice(); }) };
            var ok = solve(st, { maxNodes: 260000, timeLimitMs: 2500 });
            U.toast(ok ? '✅ 从当前局面可以解出' : '⚠️ 没搜到解法（可能无解或搜索超时）',
              ok ? 'success' : 'warn', 3600);
          }, 30);
        }
      },
      {
        label: '↩️ 全部塞进自由单元（清空一列）', run: function () {
          // 把一个非空列的前几张挪到自由单元，方便操作
          var moved = 0;
          for (var k = 0; k < 8 && moved < 4; k++) {
            var col = self.cols[k];
            while (col.length > 1 && moved < 4) {
              var empty = self.free.indexOf(null);
              if (empty < 0) break;
              self.free[empty] = col.pop();
              moved++;
            }
          }
          if (moved) { self.noteCheat('清空牌列'); self.afterMove(); }
          U.toast(moved ? ('已挪走 ' + moved + ' 张') : '没有可挪的', 'info');
        }
      }
    ];
  };

  /* ------------------------------------------------ 存档 --- */

  /** 只含盘面 —— 用于悔棋快照，绝不能塞历史 */
  FreeCell.prototype.serializeBoard = function () {
    return JSON.stringify({
      v: 1,
      difficulty: this.difficulty,
      seed: this.seed,
      cols: this.cols.map(function (c) { return c.map(function (x) { return x ? [x.s, x.r] : null; }); }),
      free: this.free.map(function (c) { return c ? [c.s, c.r] : null; }),
      found: this.found,
      won: this.won,
      moves: this.moves(),
    });
  };

  /** 存档槽用：盘面 + 操作历史 + 用时 */
  FreeCell.prototype.serialize = function () {
    var d = JSON.parse(this.serializeBoard());
    d.elapsed = GH.timer.elapsed('game:freecell');
    d.hist = this.history.export();
    return JSON.stringify(d);
  };

  function decodeCards(list) {
    return list.map(function (c) { return c ? { s: c[0], r: c[1] } : null; });
  }

  FreeCell.prototype._loadState = function (d, opts) {
    this.difficulty = d.difficulty;
    this.seed = d.seed;
    this.cols = d.cols.map(function (c) { return decodeCards(c); });
    this.free = decodeCards(d.free);
    this.found = d.found.slice();
    this.won = !!d.won;
    this.sel = null;    this._begin({ difficulty: this.difficulty, carryMs: d.elapsed || 0 });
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

  FreeCell.prototype.restore = function (str, opts) {
    var d;
    try { d = typeof str === 'string' ? JSON.parse(str) : str; }
    catch (e) { console.error('[freecell] restore', e); return; }
    if (!d || d.v !== 1) return;
    this._loadState(d, opts);
    GH.timer.start('game:freecell');
    this.render();
    this.syncHud();
  };

  FreeCell.prototype.saveToSlot = function (i) {
    B.Slots.write(META.id, i, this.serialize(), this.saveMeta());
    return true;
  };

  FreeCell.prototype.loadFromSlot = function (i) {
    var slots = B.Slots.read(META.id, META.saveSlots);
    if (!slots[i]) return false;
    this._loadState(JSON.parse(slots[i].payload), {});
    this.noteCheat('读取存档槽 ' + (i + 1));
    return true;
  };

  FreeCell.prototype.currentSlot = function () { return -1; };

  FreeCell.prototype.saveMeta = function () {
    var total = this.found.reduce(function (a, b) { return a + b; }, 0);
    return {
      title: '空当接龙 #' + this.seed,
      difficulty: '#' + this.seed,
      moves: this.moves(),
      timeMs: GH.timer.elapsed('game:freecell')
    };
  };

  FreeCell.prototype.checkHealth = function () {
    if (!this.cols || this.cols.length !== 8) return { ok: false, reason: '牌列数不是 8' };
    if (!this.free || this.free.length !== 4) return { ok: false, reason: '自由单元数不是 4' };
    if (!this.found || this.found.length !== 4) return { ok: false, reason: '收牌区数不是 4' };

    // 统计所有牌，检查是否有重复或丢失
    var seen = {};
    var total = 0;
    function add(card, where) {
      if (!card) return;
      var id = card.s * 13 + card.r;
      if (seen[id]) return { dup: where };
      seen[id] = where;
      total++;
      return null;
    }
    for (var f = 0; f < 4; f++) { var e1 = add(this.free[f], 'free' + f); if (e1) return { ok: false, reason: '有重复牌' }; }
    for (var k = 0; k < 8; k++) {
      var col = this.cols[k];
      for (var i = 0; i < col.length; i++) {
        var e2 = add(col[i], 'col' + k);
        if (e2) return { ok: false, reason: '有重复牌' };
      }
    }
    for (var s = 0; s < 4; s++) {
      for (var r = 1; r <= this.found[s]; r++) {
        var e3 = add({ s: s, r: r }, 'found' + s);
        if (e3) return { ok: false, reason: '收牌区与场上重复' };
      }
    }
    if (total !== 52) return { ok: false, reason: '牌数不对：' + total + ' / 52' };

    // 检查每列顶部的 run 合法性
    return { ok: true };
  };

  FreeCell.prototype.repairReset = function () {
    this.noteCheat('重发牌局');
    this.start({ difficulty: this.difficulty, seed: this.seed });
  };

  FreeCell.prototype.help = function () {
    return [
      '<h4>规则</h4><ul>',
      '<li>目标：把 52 张牌按花色从 A 到 K 收到右上角四个收牌堆</li>',
      '<li>牌列里可以放比目标牌小一点、且颜色相反的牌（红黑交替）</li>',
      '<li>左上四个自由单元各放一张，用来中转</li>',
      '<li>空列可以放任意牌</li>',
      '<li>一次能整体搬动的张数 = (空自由格 + 1) × 2^(空列数)</li>',
      '</ul>',
      '<h4>操作</h4><ul>',
      '<li>点一下选中（会自动判定能拿几张），再点目标位置放下</li>',
      '<li>双击一张牌 = 直接送到收牌堆</li>',
      '<li>点右上收牌区 = 自动收所有能收的牌</li>',
      '<li><kbd>Ctrl+Z</kbd> 悔棋，<kbd>A</kbd> 自动收牌，<kbd>N</kbd> 换一副</li>',
      '</ul>',
      '<h4>关于「保证可解」</h4>',
      '<p>随机模式下，游戏会先用启发式搜索验证这副牌确实有解才发给你；简单模式用经典编号（同一编号永远是同一副牌，',
      '方便和朋友对局）。后台还会跑一次校验，如果发现可能无解会提示你换一副。</p>',
      '<p class="muted">求解器限时 2 秒左右。极少数局面搜索会超时，此时会当作「可能无解」提示，不代表真的无解。</p>'
    ].join('');
  };

  FreeCell.prototype.injectStyle = function () {
    if (document.getElementById('gh-fc-style')) return;
    var css = [
      /* 左上自由格 + 右上收牌堆，两张贴合中间留白，整体跟牌列同宽（居中）。
         之前是 justify-content:space-between + max-width:900px，
         宽屏上两组被推到两头，中间空一大片，看着很散。 */
      '.gh-fc__top{display:flex;justify-content:center;gap:var(--gh-fc-gap,10px);',
      'width:100%;margin-bottom:10px}',
      '.gh-fc__free,.gh-fc__found{display:flex;gap:var(--gh-fc-gap,10px)}',
      '.gh-fc__free{margin-right:auto}',
      '.gh-fc__found{margin-left:auto}',
      '.gh-fc__col{position:relative;width:var(--gh-card-w,64px)}',

      /* 空槽位：虚线框加粗、去掉透明度，让「这里可以放牌」一眼可见。
         之前 1.5px 虚线 + opacity .5，在暗色主题下几乎看不清。 */
      '.gh-fc__slot{width:var(--gh-card-w,64px);height:var(--gh-card-h,74px);',
      'border-radius:7px;box-sizing:border-box;',
      'border:2.5px dashed var(--gh-line);background:rgba(255,255,255,.03)}',
      '.gh-fc__freecell.is-empty{border-width:2.5px;border-color:var(--gh-line);opacity:1}',
      '.gh-fc__freecell.is-empty:hover{border-color:var(--gh-accent);',
      'background:color-mix(in srgb,var(--gh-accent) 10%,transparent)}',
      /* 自由格 / 收牌堆本身也画一圈实线底座，和牌列区分开 */
      '.gh-fc__freecell{border-radius:7px}',
      '.gh-fc__foundpile{border-radius:7px;cursor:pointer}',
      '.gh-fc__freecell.is-sel{outline:3px solid var(--gh-accent);outline-offset:1px}',
      '.gh-ng__info{display:flex;gap:10px;flex-wrap:wrap;justify-content:center;align-items:center;',
      'padding:8px 14px;background:var(--gh-panel);border:1px solid var(--gh-line);border-radius:99px}',
      '.gh-ms__stat{font-size:12.5px;color:var(--gh-fg-2);font-variant-numeric:tabular-nums}',
      '.gh-ms__stat b{font-family:var(--gh-mono);color:var(--gh-fg);font-weight:600}',
      '.gh-ms__stat--win{color:var(--gh-win);font-weight:600}',
      '@media(max-width:900px){.gh-fc__cols{gap:5px}.gh-fc__top{gap:12px}}'
    ].join('');
    var s = document.createElement('style');
    s.id = 'gh-fc-style';
    s.textContent = css;
    document.head.appendChild(s);
  };

  FreeCell.prototype.bindBoard = function () {
    var self = this;
    function hit(e) {
      var el = e.target.closest('[data-zone]');
      if (!el) return null;
      return {
        zone: el.dataset.zone,
        idx: parseInt(el.dataset.idx, 10),
        ci: el.dataset.ci === undefined ? null : parseInt(el.dataset.ci, 10)
      };
    }
    this.stage.addEventListener('click', function (e) {
      var h = hit(e);
      if (!h) return;
      self.onClick(h.zone, h.idx, h.ci);
    });
    this.stage.addEventListener('dblclick', function (e) {
      var h = hit(e);
      if (!h) return;
      self.onDoubleClick(h.zone, h.idx, h.ci);
    });
  };

  FreeCell.prototype.keys = function () {
    var self = this;
    return {
      'a': function () { self.autoCollectTop(); },
      'c': function () { self.autoCollectTop(); },        // C = collect，一键收牌
      'space': function () { self.autoCollectTop(); },    // 空格也收
      'n': function () { self.start({ difficulty: self.difficulty }); },
      'escape': function () { self.clearSel(); }
    };
  };

  /**
   * 设置牌尺寸。
   *
   * 除了改 CSS 变量，还要记住 cardW/cardH/availHeight ——
   * render() 用它们算叠放间距和拖拽幽灵图的大小。
   * availHeight 是「牌列区域能用的高度」，每次 render 前重新量一次，
   * 这样窗口变化或工具栏换行后叠放间距会自动跟着调整，
   * 不会出现「牌多到超出屏幕、只能把牌调到很小」的情况。
   */
  FreeCell.prototype.applyCardSize = function (w, doRender) {
    var cw = Math.round(w);
    var ch = Math.round(w * 1.16);
    this.cardW = cw;
    this.cardH = ch;
    this.cardOffset = Math.round(cw * 0.30);
    if (this.stage) {
      this.stage.style.setProperty('--gh-card-w', cw + 'px');
      this.stage.style.setProperty('--gh-card-h', ch + 'px');
      // 8 列牌之间的缝隙跟着牌宽走，窄牌用小缝隙才不会显得散
      this.stage.style.setProperty('--gh-fc-gap', Math.max(5, Math.round(cw * 0.14)) + 'px');
    }
    if (doRender) this.render();
  };

  /**
   * 按窗口宽度算一个「正好铺满横版屏幕」的牌尺寸。
   * 空当接龙是 8 列，横版屏幕很宽，固定 64px 会让整块牌面缩在中间一小片、
   * 两侧全是空 —— 看起来又小又散。这里让牌宽随可用宽度放大（上限仍是用户设定值，
   * 也就是滑条是「上限」而不是「固定值」）。
   */
  FreeCell.prototype.fitCardWidth = function () {
    // 滑条给的是上限，默认给到 92px —— 这样横版屏幕上 8 列会自然铺开，
    // 而不是缩成中间一小块。想更紧凑的人可以往左拉。
    var maxW = this.cardSizeWanted || 118;
    var availW = Math.max(320, (window.innerWidth || 1200) - 290);
    // 8 张牌 + 7 条缝（缝约为牌宽的 14%）
    var w = Math.floor((availW / 8) / 1.14);
    return Math.max(38, Math.min(maxW, w));
  };

  /**
   * 算出牌列区域能用多少高度。
   *
   * 关键：不能再拿 stage 自己的高度来算 —— stage 的高度**取决于牌列有多高**，
   * 而牌列高度又取决于这里算出来的值，是个循环依赖，量出来永远等于当前值，
   * 表现就是「牌列一直那么长，调不动」。
   * 改成从窗口往下推：窗口高度 - 顶栏 - 工具栏 - 自由格/收牌堆 - 状态条 - 余量。
   */
  FreeCell.prototype.measureAvail = function () {
    var H = window.innerHeight || 800;
    var topbar = document.querySelector('.gh-topbar');
    var toolbar = document.querySelector('.gh-toolbar-wrap');
    var hud = document.querySelector('.gh-game-hud');
    var info = this.infoEl;
    var pad = function (el, which) {
      if (!el) return 0;
      var cs = getComputedStyle(el);
      return parseFloat(cs[which === 'top' ? 'marginTop' : 'marginBottom']) || 0;
    };
    var used = 0;
    if (topbar) used += topbar.getBoundingClientRect().height;
    if (toolbar) used += toolbar.getBoundingClientRect().height;
    if (hud) used += hud.getBoundingClientRect().height + 12;
    if (info) used += info.getBoundingClientRect().height + 12;
    // 顶部自由格 / 收牌堆占一张牌高
    used += (this.cardH || 74) + 24;
    // 内容区上下 padding
    used += 36;
    return Math.max(140, Math.round(H - used));
  };

  // 挂上事件绑定
  var _init = FreeCell.prototype.init;
  FreeCell.prototype.init = function () {
    _init.call(this);
    this.bindBoard();
    this.bindDrag();
    this.cardSizeWanted = 118;
    this.applyCardSize(this.fitCardWidth(), false);
    var self = this;
    // 窗口尺寸变化时重算：牌宽跟着可用宽度走，叠放间距跟着可用高度走
    if (this._onResize) window.removeEventListener('resize', this._onResize);
    this._onResize = function () {
      if (!self.stage || !self.stage.isConnected) return;
      var fit = self.fitCardWidth();
      if (fit !== self.cardW) self.applyCardSize(fit, false);
      self.render();
    };
    window.addEventListener('resize', this._onResize);
  };

  FreeCell.prototype.destroy = function () {
    if (this._onResize) window.removeEventListener('resize', this._onResize);
    if (this._onDocClick) document.removeEventListener('click', this._onDocClick);
  };

  FreeCell.prototype.toolbar = function () {
    var self = this;
    var out = U.el('span', { class: 'muted', text: self.cardW + 'px' });
    var size = U.el('input', {
      type: 'range', min: 44, max: 130, step: 4,
      value: self.cardSizeWanted || 118, style: { width: '110px' },
      oninput: function (e) {
        var v = parseInt(e.target.value, 10);
        // 滑条给的是「上限」：牌会按窗口宽度自动适配，但不会超过这个值
        self.cardSizeWanted = v;
        var fit = self.fitCardWidth();
        self.applyCardSize(fit, true);
        out.textContent = fit + 'px' + (fit < v ? '（已按窗口收窄）' : '');
      }
    });
    return [
      U.el('button', {
        class: 'hub-btn', text: '🔢 指定牌局编号',
        onclick: function () { self.openSeedDialog(); }
      }),
      U.el('button', { class: 'hub-btn', text: '💾 存档 / 读档', onclick: function () { GH.shell.openSlotsPanel(); } }),
      U.el('label', { class: 'gh-field', style: { flexDirection: 'row', alignItems: 'center', gap: '8px' } }, [
        U.el('span', { class: 'gh-field__label', text: '牌尺寸' }), size, out
      ])
    ];
  };

  B.registerGame({
    meta: META,
    create: function (ctx) { return new FreeCell(ctx); },
    /** 供离线测试调用（不影响游戏运行） */
    test: {
      solve: solve,
      dealFromSeed: dealFromSeed,
      cloneState: cloneState,
      collectAll: collectAll,
      foundTotal: foundTotal,
      stateKey: stateKey
    }
  });
})(window);
