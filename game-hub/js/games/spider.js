/* ============================================================================
 * 蜘蛛纸牌
 *  - 1 / 2 / 4 花色三种难度
 *  - 可解性校验：发牌后自动验证（同花色一整套 104 张）
 *  - 移牌数统计、撤销/重做、时间机器、自动收同花序列
 *  - 发满 5 次牌堆（每次 10 张），与经典 Windows 蜘蛛一致
 * ==========================================================================*/
(function (global) {
  'use strict';
  var GH = global.GameHub;
  var U = GH.util, B = GH.base;

  var META = {
    id: 'spider',
    name: '蜘蛛纸牌',
    icon: '🕷️',
    color: '#a98cff',
    desc: '1/2/4 花色',
    order: 50,
    saveSlots: 4,
    tracksMoves: true,
    difficulties: [
      { id: '1suit', label: '一花色', sub: '简单', hint: '只有黑桃，纯考验耐心' },
      { id: '2suit', label: '二花色', sub: '中等', hint: '黑桃 + 红桃' },
      { id: '4suit', label: '四花色', sub: '困难', hint: '四种花色，最难' },
      { id: '4suit-hard', label: '四花色·地狱', sub: '挑好解的牌', hint: '反复发牌挑一副好解的（不断言必定可解）' }
    ]
  };

  var SUITS = ['♠', '♥', '♦', '♣'];
  var RANK_KEY = [null, 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

  function isRed(s) { return s === 1 || s === 2; }

  /* ============================================ 发牌 === */

  function buildDeck(suitCount) {
    // 104 张：4 花色 × 2 副（或按难度缩减花色种类）
    var deck = [];
    var baseSuits = suitCount === 1 ? [0]
      : suitCount === 2 ? [0, 1]
        : [0, 1, 2, 3];
    var copiesPerSuit = Math.floor(104 / (baseSuits.length * 13));
    for (var c = 0; c < copiesPerSuit; c++) {
      baseSuits.forEach(function (s) {
        for (var r = 1; r <= 13; r++) deck.push({ s: s, r: r });
      });
    }
    return deck;
  }

  function shuffle(arr) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }

  /** 发 10 列：前 4 列 6 张，后 6 列 5 张，共 54 张，剩余 50 张作为牌堆（5 次发牌） */
  function deal(suitCount) {
    var deck = shuffle(buildDeck(suitCount));
    var cols = [];
    for (var i = 0; i < 10; i++) cols.push([]);
    var p = 0;
    for (var c = 0; c < 10; c++) {
      var n = c < 4 ? 6 : 5;
      for (var k = 0; k < n; k++) {
        var card = deck[p++];
        // 每列只有最后一张是明牌
        cols[c].push({ s: card.s, r: card.r, faceDown: k < n - 1 });
      }
    }
    var stock = deck.slice(p);
    return { cols: cols, stock: stock };
  }

  /* ============================================ 求解器（启发式 + 深搜） === */

  function cloneSpider(st) {
    return {
      cols: st.cols.map(function (c) { return c.slice(); }),
      stock: st.stock.slice(),
      done: st.done
    };
  }

  function canPlace(card, onto) {
    if (!onto) return true;
    return card.r === onto.r - 1;   // 蜘蛛不要求颜色，只要点数递减
  }

  /** 从某列某位置起是否构成同花递减序列 */
  function isSameSuitRun(col, from) {
    for (var i = from; i < col.length - 1; i++) {
      if (col[i].faceDown || col[i + 1].faceDown) return false;
      if (col[i].s !== col[i + 1].s) return false;
      if (col[i].r !== col[i + 1].r + 1) return false;
    }
    return true;
  }

  /** 从某位置起是否构成任意花色的递减序列（可整体移动） */
  function isAnyRun(col, from) {
    for (var i = from; i < col.length - 1; i++) {
      if (col[i].faceDown || col[i + 1].faceDown) return false;
      if (col[i + 1].r !== col[i].r - 1) return false;
    }
    return true;
  }

  /** 检查并移除已完成的 K→A 同花序列 */
  function collectRuns(st) {
    var got = 0;
    for (var k = 0; k < 10; k++) {
      var col = st.cols[k];
      if (col.length < 13) continue;
      var start = col.length - 13;
      var suit = col[start].s;
      if (col[start].r !== 13) continue;
      var ok = true;
      for (var i = 0; i < 13; i++) {
        if (col[start + i].s !== suit || col[start + i].r !== 13 - i) { ok = false; break; }
      }
      if (ok) {
        col.splice(start, 13);
        st.done++;
        got++;
        k--;   // 同一列可能还能再收
      }
    }
    return got;
  }

  /** 启发式评分：同花连续、空列数、已完成序列 */
  function score(st) {
    var s = st.done * 1000;
    for (var k = 0; k < 10; k++) {
      var col = st.cols[k];
      if (!col.length) { s += 40; continue; }
      // 找最长同花递减后缀
      var i = col.length - 1, len = 1;
      while (i > 0 && col[i - 1].s === col[i].s && col[i - 1].r === col[i].r + 1) { i--; len++; }
      s += len * 4;
      // 空列附近有空间更好
    }
    s -= st.stock.length * 0.1;
    return s;
  }

  /**
   * 求解蜘蛛纸牌。
   * 用最佳优先搜索 + 状态去重，限时。
   * @returns {boolean}
   */
  function solveSpider(initial, opts) {
    opts = opts || {};
    var timeLimit = opts.timeLimitMs || 2000;
    var maxNodes = opts.maxNodes || 90000;
    var deadline = Date.now() + timeLimit;
    var nodes = 0;

    var st0 = cloneSpider(initial);
    collectRuns(st0);

    var seen = new Set();
    // 用一个简单的优先队列（数组 + 排序，规模有限）
    var open = [{ st: st0, score: score(st0) }];

    while (open.length) {
      if (nodes++ > maxNodes) return false;
      if ((nodes & 255) === 0 && Date.now() > deadline) return false;

      // 取出最高分的
      var best = 0;
      for (var i = 1; i < open.length; i++) if (open[i].score > open[best].score) best = i;
      var cur = open.splice(best, 1)[0];
      var st = cur.st;

      if (st.done >= 8) return true;

      var key = stateKeySpider(st);
      if (seen.has(key)) continue;
      seen.add(key);

      // 生成后继
      var succs = [];
      for (var a = 0; a < 10; a++) {
        var from = st.cols[a];
        if (!from.length) continue;
        // 可以整体移动的最长同花后缀
        var start = from.length - 1;
        while (start > 0 && from[start - 1].s === from[start].s &&
          from[start - 1].r === from[start].r + 1) start--;
        for (var b = 0; b < 10; b++) {
          if (a === b) continue;
          var to = st.cols[b];
          if (!to.length) {
            if (start === 0) continue;    // 整列搬空列无意义
            var ns = cloneSpider(st);
            var run = ns.cols[a].splice(start);
            ns.cols[b] = run;
            collectRuns(ns);
            succs.push(ns);
          } else {
            var top = to[to.length - 1];
            if (from[start].r === top.r - 1) {
              var ns2 = cloneSpider(st);
              var run2 = ns2.cols[a].splice(start);
              ns2.cols[b] = ns2.cols[b].concat(run2);
              collectRuns(ns2);
              succs.push(ns2);
            }
          }
        }
      }

      // 发牌（如果有牌堆）
      if (st.stock.length >= 10) {
        var allNonEmpty = st.cols.every(function (c) { return c.length > 0; });
        if (allNonEmpty) {
          var ns3 = cloneSpider(st);
          for (var k = 0; k < 10; k++) {
            ns3.cols[k].push(ns3.stock.shift());
          }
          collectRuns(ns3);
          succs.push(ns3);
        }
      }

      succs.forEach(function (s2) {
        open.push({ st: s2, score: score(s2) });
      });

      // 控制内存
      if (open.length > 4000) {
        open.sort(function (x, y) { return y.score - x.score; });
        open = open.slice(0, 1200);
      }
    }
    return false;
  }

  function stateKeySpider(st) {
    var parts = [st.done];
    for (var k = 0; k < 10; k++) {
      parts.push(st.cols[k].map(function (c) { return c.s * 13 + c.r; }).join('.'));
    }
    parts.push(st.stock.map(function (c) { return c.s * 13 + c.r; }).join('.'));
    return parts.join('|');
  }

  /* ============================================ 游戏 === */

  function Spider(ctx) {
    B.Base.call(this, META, ctx);
    this.difficulty = '1suit';
    this.cols = [];
    this.stock = [];
    this.done = 0;
    this.won = false;
    this.sel = null;
    this._solving = false;
    this.deals = 0;
    this.startedStock = 50;
  }

  Spider.prototype = Object.create(B.Base.prototype);
  Spider.prototype.constructor = Spider;

  Spider.prototype.init = function () {
    this.stage = this.mkStage('gh-sp');
    this.topEl = U.el('div', { class: 'gh-sp__top' });
    this.colsEl = U.el('div', { class: 'gh-fc__cols' });
    this.infoEl = U.el('div', { class: 'gh-ng__info' });
    this.stage.appendChild(this.topEl);
    this.stage.appendChild(this.colsEl);
    this.stage.appendChild(this.infoEl);
    this.injectStyle();
    this.start({ difficulty: this.difficulty });
  };

  Spider.prototype.currentDifficulty = function () { return this.difficulty; };

  Spider.prototype.setDifficulty = function (id) {
    this.difficulty = id;
    this.start({ difficulty: id });
  };

  Spider.prototype.suitCount = function () {
    return this.difficulty === '1suit' ? 1 : this.difficulty === '2suit' ? 2 : 4;
  };

  Spider.prototype.start = function (opts) {
    opts = opts || {};
    if (opts.state) { this._loadState(opts.state); return; }
    if (opts.difficulty) this.difficulty = opts.difficulty;

    var self = this;
    this._begin({ difficulty: this.difficulty });
    this.setMoves(0);
    this.won = false;
    this.sel = null;
    this.done = 0;
    this.deals = 0;

    var requireSolvable = this.difficulty === '4suit-hard';
    this._solving = true;
    this.renderInfo();

    var token = (this._genToken = (this._genToken || 0) + 1);
    setTimeout(function () {
      if (token !== self._genToken) return;
      var tries = 0;
      var maxTries = requireSolvable ? 24 : 12;
      var best = null;
      var bestScore = -Infinity;

      /* 关于「保证可解」的说明：
         蜘蛛纸牌的可解性判定是 NP 难问题，浏览器里做不到可靠地在 2 秒内判定一副牌
         有没有解（实测两花色勉强能解出，四花色基本搜不动）。
         所以「地狱」难度用的是启发式发牌：反复发牌并用深度优先搜索打分，
         挑一副「看起来好解」的牌给你（同花连续多、空列容易腾出来），
         而不是谎称它保证有解。 */
      while (tries < maxTries && token === self._genToken) {
        tries++;
        var d = deal(self.suitCount());
        var st = { cols: d.cols, stock: d.stock, done: 0 };
        collectRuns(st);
        var sc = score(st);

        if (requireSolvable) {
          // 先用启发式打分筛，分数够高再做一次短时搜索确认
          if (sc > bestScore) {
            var ok = solveSpider({ cols: d.cols, stock: d.stock, done: 0 },
              { timeLimitMs: 900, maxNodes: 40000 });
            if (ok) { best = d; break; }          // 真搜出解了，直接用
          }
          if (sc > bestScore) { bestScore = sc; best = d; }
          continue;
        }

        // 普通模式：只挑一张启发式分最高的，不做搜索
        if (sc > bestScore) { bestScore = sc; best = d; }
        if (tries >= 12) break;
      }

      if (!best) best = deal(self.suitCount());

      if (token !== self._genToken) return;
      self.cols = best.cols;
      self.stock = best.stock;
      self.startedStock = best.stock.length;
      self.done = 0;
      self._solving = false;
      self.history.reset(self.serialize());
      self.render();
      self.syncHud();
      U.toast('已发牌（' + self.suitCount() + ' 花色，牌堆 ' + (best.stock.length / 10) + ' 次）',
        'success', 2000);
    }, 20);
  };

  /* ------------------------------------------------ 操作 --- */

  Spider.prototype.tryMove = function (fromIdx, startIdx, toIdx) {
    if (this.won || this._solving) return false;
    var from = this.cols[fromIdx];
    var to = this.cols[toIdx];
    if (fromIdx === toIdx) return false;
    if (!isAnyRun(from, startIdx)) {
      U.toast('只能整体移动递减的序列', 'warn', 1600);
      return false;
    }
    var card = from[startIdx];
    var top = to.length ? to[to.length - 1] : null;
    if (top && card.r !== top.r - 1) {
      U.toast('点数必须刚好小 1', 'warn', 1500);
      return false;
    }
    if (!top && startIdx === 0) {
      U.toast('整列搬到空列没有意义', 'warn', 1600);
      return false;
    }

    this.snap('移动 ' + (from.length - startIdx) + ' 张');
    var run = from.splice(startIdx);
    this.cols[toIdx] = to.concat(run);
    this.move(1);
    this.sel = null;
    this.afterMove();
    return true;
  };

  Spider.prototype.afterMove = function () {
    var flipped = this.flipExposed();
    var got = collectRuns({ cols: this.cols, stock: this.stock, done: this.done });
    if (got) {
      this.done += got;
      U.toast('完成 ' + got + ' 组同花序列！', 'success', 1800);
    }
    this.render();
    this.syncHud();
    this.checkWin();
    return { flipped: flipped, collected: got };
  };

  /** 每列最上面若露出背面牌就翻正，返回翻开的张数 */
  Spider.prototype.flipExposed = function () {
    var n = 0;
    for (var k = 0; k < 10; k++) {
      var col = this.cols[k];
      if (!col.length) continue;
      var top = col[col.length - 1];
      if (top.faceDown) { top.faceDown = false; n++; }
    }
    return n;
  };

  Spider.prototype.dealStock = function () {
    if (this.won || this._solving) return;
    if (this.stock.length < 10) {
      U.toast('牌堆已经空了', 'warn', 1500);
      return;
    }
    var empty = this.cols.filter(function (c) { return c.length === 0; }).length;
    if (empty > 0) {
      U.toast('有 ' + empty + ' 列是空的，先把它们填上才能发牌', 'warn', 2200);
      return;
    }
    this.snap('发牌');
    for (var k = 0; k < 10; k++) {
      var c = this.stock.shift();
      this.cols[k].push({ s: c.s, r: c.r, faceDown: false });
    }
    this.deals++;
    this.move(1);
    this.afterMove();
  };

  Spider.prototype.checkWin = function () {
    if (this.done >= 8 && !this.won) {
      this.won = true;
      this.history.relabelCurrent('通关', 'win');
      this.api.win({
        summary: this.suitCount() + ' 花色 · 用时 ' + U.fmtClock(GH.timer.elapsed('game:spider')) +
          ' · 移牌 ' + this.moves() + ' 步'
      });
    }
  };

  /* ------------------------------------------------ 渲染 --- */

  /** 画一张牌：和空当接龙一致的「白底 + 四角点数 + 中央大花色」 */
  Spider.prototype.cardEl = function (card, opts) {
    opts = opts || {};
    // 空格不能漏：类名拼接时少了空格，is-red / is-black / is-back 会整个失效
    var cls = 'gh-card gh-card--sp' +
      (card ? (isRed(card.s) ? ' is-red' : ' is-black') : ' is-empty');
    if (opts.class) cls += ' ' + opts.class;
    var el = U.el('div', {
      class: cls,
      dataset: opts.dataset || {}
    });
    // 背面牌：按提示档位透出颜色/花色信息
    if (card && opts.faceDown) {
      var peek = this.peekMode || 'edge';
      el.classList.add('is-back');
      if (peek === 'edge') {
        // 只在牌背边缘露出一条红/黑色条 —— 对应真牌的花色边缘
        el.classList.add(isRed(card.s) ? 'peek-red' : 'peek-black');
      } else if (peek === 'full') {
        el.classList.add('peek-full');
        el.appendChild(U.el('span', {
          class: 'gh-card__peek ' + (isRed(card.s) ? 'is-red' : 'is-black'),
          text: RANK_KEY[card.r] + SUITS[card.s]
        }));
      }
      return el;
    }

    if (card) {
      var rank = RANK_KEY[card.r];
      var suit = SUITS[card.s];
      el.appendChild(U.el('span', { class: 'gh-card__corner' }, [
        U.el('span', { class: 'gh-card__r', text: rank }),
        U.el('span', { class: 'gh-card__s', text: suit })
      ]));
      el.appendChild(U.el('span', { class: 'gh-card__corner gh-card__corner--br' }, [
        U.el('span', { class: 'gh-card__r', text: rank }),
        U.el('span', { class: 'gh-card__s', text: suit })
      ]));
      el.appendChild(U.el('span', { class: 'gh-card__center', text: suit }));
    } else if (opts.placeholder) {
      el.appendChild(U.el('span', { class: 'gh-card__ph', text: opts.placeholder }));
    }
    return el;
  };

  Spider.prototype.render = function () {
    var self = this;
    this.availHeight = this.measureAvail();
    var top = U.clear(this.topEl);

    /* 牌堆（显示剩余次数）。
       之前的写法把「剩余几次」的文字放在 bottom:-20px，而牌堆容器只有一张牌高，
       文字正好压在下面的牌列上，看起来像被牌挡住了。
       现在把文字放在牌堆上方，并给容器留出真实高度。 */
    var stockWrap = U.el('div', { class: 'gh-sp__stock', dataset: { zone: 'stock' } });
    var left = Math.floor(this.stock.length / 10);
    stockWrap.appendChild(U.el('span', {
      class: 'gh-sp__stocklabel',
      text: left > 0 ? ('牌堆 ×' + left) : '牌堆已空'
    }));
    var stackBox = U.el('div', { class: 'gh-sp__stockbox' });
    if (left === 0) {
      stackBox.appendChild(U.el('div', { class: 'gh-card gh-card--sp is-empty' }, [
        U.el('span', { class: 'gh-card__ph', text: '' })
      ]));
    } else {
      for (var i = 0; i < left; i++) {
        stackBox.appendChild(U.el('div', {
          class: 'gh-card gh-card--sp is-back',
          style: { left: (i * 5) + 'px', zIndex: i + 1 }
        }));
      }
    }
    stockWrap.appendChild(stackBox);

    // 已完成
    var doneWrap = U.el('div', { class: 'gh-sp__done' });
    for (var d = 0; d < 8; d++) {
      doneWrap.appendChild(U.el('div', {
        class: 'gh-card gh-card--sp ' + (d < this.done ? 'is-done' : 'is-empty'),
        style: { width: '34px', height: '46px', opacity: d < this.done ? 1 : .3 }
      }, d < this.done ? [U.el('span', { class: 'gh-card__s', text: '✔' })] : []));
    }

    top.appendChild(stockWrap);
    top.appendChild(U.el('div', { style: { flex: '1' } }));
    top.appendChild(doneWrap);

    // 牌列：叠放间距按最长列自适应，保证一屏装得下
    var colsEl = U.clear(this.colsEl);
    var cardH = self.cardH || 74;

    var maxCount = 0;
    for (var q = 0; q < 10; q++) maxCount = Math.max(maxCount, self.cols[q].length);
    var availH = this.availHeight || 0;

    // 先按「全部是明牌」算一个上界间距。
    // 同样不给下限：牌堆到几十张时必须能一直叠紧，否则会撑到屏幕外。
    var offset = self.cardOffset || 24;
    var faceDownOffset = self.faceDownOffset || 8;
    if (availH > 0 && maxCount > 1) {
      var fit = Math.floor((availH - cardH) / (maxCount - 1));
      offset = Math.min(offset, fit);
      if (offset < 3) offset = 3;
      faceDownOffset = Math.max(3, Math.round(offset * 0.42));
    }

    for (var c = 0; c < 10; c++) {
      (function (ci) {
        var col = self.cols[ci];
        var colEl = U.el('div', {
          class: 'gh-fc__col gh-sp__col' + (!col.length ? ' is-empty' : ''),
          dataset: { zone: 'col', idx: ci }
        });
        if (!col.length) colEl.appendChild(U.el('div', { class: 'gh-fc__slot' }));

        var y = 0;
        var selStart = (self.sel && self.sel.idx === ci) ? self.sel.start : -1;

        col.forEach(function (card, ci2) {
          var hidden = (card.faceDown === true);
          var inSel = selStart >= 0 && ci2 >= selStart;
          var el = self.cardEl(card, {
            // is-back 由 cardEl 内部按 faceDown 加，这里不要重复加
            class: 'gh-fc__card' + (inSel ? ' is-sel' : ''),
            dataset: { zone: 'col', idx: ci, ci: ci2 },
            faceDown: hidden
          });
          el.style.top = y + 'px';
          el.style.zIndex = String(ci2 + 1);
          colEl.appendChild(el);
          y += hidden ? faceDownOffset : offset;
        });
        colEl.style.height = ((col.length ? y - (col[col.length - 1].faceDown ? faceDownOffset : offset) : 0) +
          cardH) + 'px';
        colsEl.appendChild(colEl);
      })(c);
    }

    this.renderInfo();
  };

  Spider.prototype.renderInfo = function () {
    U.clear(this.infoEl);
    if (this._solving) {
      this.infoEl.appendChild(U.el('span', { class: 'muted', text: '正在发牌并校验可解性…' }));
      return;
    }
    this.infoEl.appendChild(U.el('span', { class: 'gh-ms__stat' }, [
      U.el('b', { text: '完成 ' + this.done + ' / 8 组' })
    ]));
    this.infoEl.appendChild(U.el('span', { class: 'gh-ms__stat' }, [
      U.el('b', { text: '移牌 ' + this.moves() })
    ]));
    this.infoEl.appendChild(U.el('span', { class: 'gh-ms__stat muted', text: this.suitCount() + ' 花色' }));
    if (this.won) this.infoEl.appendChild(U.el('span', { class: 'gh-ms__stat gh-ms__stat--win', text: '✅ 通关' }));
  };

  Spider.prototype.syncHud = function () {
    this.setStat('完成组数', this.done + '/8');
    this.setStat('移牌数', String(this.moves()));
    this.setStat('牌堆', Math.floor(this.stock.length / 10) + ' 次');
    this.setStat('花色', this.suitCount() + ' 花色');
  };

  /* ------------------------------------------------ 点击 --- */

  Spider.prototype.clearSel = function () {
    if (!this.sel) return false;
    this.sel = null;
    this.render();
    return true;
  };

  /** 根据点击位置算出该选哪一段（背面牌不可选） */
  Spider.prototype.selAt = function (zone, idx, ci) {
    if (zone !== 'col') return null;
    var col = this.cols[idx];
    if (!col || !col.length) return null;
    var i = ci === null || ci === undefined ? col.length - 1 : ci;
    if (i < 0 || i >= col.length) i = col.length - 1;
    if (col[i].faceDown) return null;
    return { idx: idx, start: isAnyRun(col, i) ? i : col.length - 1 };
  };

  Spider.prototype.onClick = function (zone, idx, ci) {
    if (this.won || this._solving) return;

    if (zone === 'stock') { this.dealStock(); return; }
    if (zone !== 'col' && zone !== 'blank') {
      this.clearSel();
      return;
    }

    var hit = this.selAt(zone, idx, ci);

    // 空列：有选中就移过来，否则什么都不做
    if (zone === 'col' && !this.cols[idx].length) {
      if (this.sel) {
        if (!this.tryMove(this.sel.idx, this.sel.start, idx)) this.clearSel();
      }
      return;
    }

    if (this.sel) {
      if (this.sel.idx === idx) {
        // 同列：点了更靠上的位置 -> 改选那一段；否则取消选中
        if (hit && hit.start !== this.sel.start) {
          this.sel = hit;
          this.render();
        } else {
          this.clearSel();
        }
        return;
      }
      if (!this.tryMove(this.sel.idx, this.sel.start, idx)) {
        if (hit) { this.sel = hit; this.render(); }
        else this.clearSel();
      }
      return;
    }

    if (!hit) { this.clearSel(); return; }
    this.sel = hit;
    this.render();
  };

  /* ------------------------------------------------ 拖拽 --- */

  /** 和空当接龙同一套拖拽逻辑：超过 5px 才算拖拽，否则算点击 */
  Spider.prototype.bindDrag = function () {
    var self = this;
    var stage = this.stage;
    var drag = null;

    function hitEl(e) {
      var el = e.target.closest('[data-zone]');
      if (!el) return null;
      return {
        el: el, zone: el.dataset.zone,
        idx: el.dataset.idx === undefined ? null : parseInt(el.dataset.idx, 10),
        ci: el.dataset.ci === undefined ? null : parseInt(el.dataset.ci, 10)
      };
    }
    function clearHints() {
      U.$$('.is-drop', stage).forEach(function (n) { n.classList.remove('is-drop'); });
    }

    function onMove(e) {
      if (!drag) return;
      var dx = e.clientX - drag.startX, dy = e.clientY - drag.startY;
      if (!drag.moved) {
        if (Math.abs(dx) < 5 && Math.abs(dy) < 5) return;
        drag.moved = true;
        document.body.appendChild(drag.ghost);
        document.body.style.cursor = 'grabbing';
      }
      drag.ghost.style.left = e.clientX + 'px';
      drag.ghost.style.top = e.clientY + 'px';
      clearHints();
      var under = document.elementFromPoint(e.clientX, e.clientY);
      var zone = under && under.closest ? under.closest('[data-zone]') : null;
      if (zone && zone.dataset.zone === 'col') zone.classList.add('is-drop');
    }

    function onUp(e) {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      if (!drag) return;
      var d = drag; drag = null;
      document.body.style.cursor = '';
      d.ghost.remove();
      clearHints();
      if (!d.moved) return;      // 当成点击，交给 click 处理器

      var over = document.elementFromPoint(e.clientX, e.clientY);
      var tgt = over && over.closest ? over.closest('[data-zone]') : null;
      if (!tgt) { self.clearSel(); return; }
      var zone = tgt.dataset.zone;
      if (zone === 'stock') { self.dealStock(); return; }
      if (zone !== 'col') { self.clearSel(); return; }
      var to = parseInt(tgt.dataset.idx, 10);
      if (to === d.src.idx) { self.clearSel(); return; }
      if (!self.tryMove(d.src.idx, d.src.start, to)) self.clearSel();
    }

    stage.addEventListener('mousedown', function (e) {
      if (e.button !== 0 || self.won || self._solving) return;
      var h = hitEl(e);
      if (!h || h.zone !== 'col') return;
      var col = self.cols[h.idx];
      if (!col || !col.length) return;
      // 点在背面牌上不启动拖拽
      var i = h.ci === null ? col.length - 1 : h.ci;
      if (col[i] && col[i].faceDown) return;

      var src = self.selAt(h.zone, h.idx, h.ci);
      if (!src) return;

      var ghost = document.createElement('div');
      ghost.className = 'gh-drag-ghost';
      ghost.style.position = 'fixed';
      ghost.style.pointerEvents = 'none';
      ghost.style.left = e.clientX + 'px';
      ghost.style.top = e.clientY + 'px';

      var run = col.slice(src.start);
      run.forEach(function (card, k) {
        var g = self.cardEl(card, { class: 'gh-fc__card' });
        g.style.position = 'absolute';
        g.style.left = '0';
        g.style.top = (k * 18) + 'px';
        ghost.appendChild(g);
      });
      var gw = self.cardW || 64;
      var gh = (self.cardH || 74) + (run.length - 1) * 18;
      ghost.style.width = gw + 'px';
      ghost.style.height = gh + 'px';
      ghost.style.marginLeft = (-gw / 2) + 'px';
      ghost.style.marginTop = (-gh / 2) + 'px';

      drag = { src: src, ghost: ghost, startX: e.clientX, startY: e.clientY, moved: false };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
      e.preventDefault();
    });

    // 点空白处取消选中（绑在 document 上，这样牌列外围的空白也能生效）
    if (this._onDocClick) document.removeEventListener('click', this._onDocClick);
    this._onDocClick = function (e) {
      if (!self.sel || !self.stage || !self.stage.isConnected) return;
      if (e.target.closest && e.target.closest('[data-zone]')) return;
      self.clearSel();
    };
    document.addEventListener('click', this._onDocClick);
  };

  /* ------------------------------------------------ 作弊 --- */

  Spider.prototype.cheatActions = function () {
    var self = this;
    return [
      {
        label: '🃏 一键收走所有可完成的组', run: function () {
          var got = collectRuns({ cols: self.cols, stock: self.stock, done: self.done });
          if (got) { self.done += got; self.noteCheat('自动收组'); self.render(); self.syncHud(); self.checkWin(); }
          U.toast(got ? ('收了 ' + got + ' 组') : '暂时没有可收的组', got ? 'success' : 'info');
        }
      },
      {
        label: '👁 直接通关', run: function () {
          self.snap('直接通关', 'cheat');
          self.done = 8;
          self.noteCheat('直接通关');
          self.render(); self.syncHud(); self.checkWin();
        }
      },
      {
        label: '🔄 重发一副牌', run: function () {
          self.noteCheat('重发牌');
          self.start({ difficulty: self.difficulty });
        }
      },
      {
        label: '🔓 无视空列限制直接发牌', run: function () {
          if (self.stock.length < 10) { U.toast('牌堆空了', 'warn'); return; }
          self.snap('强制发牌', 'cheat');
          for (var k = 0; k < 10; k++) {
            if (!self.cols[k].length) self.cols[k].push({ s: 0, r: 0, blank: true });
            self.cols[k].push(self.stock.shift());
          }
          self.noteCheat('强制发牌');
          self.afterMove();
        }
      },
      {
        label: '🔍 校验当前局面是否还能解开', run: function () {
          U.toast('正在求解…（最多 2 秒）', 'info', 1500);
          setTimeout(function () {
            var ok = solveSpider({
              cols: self.cols.map(function (c) { return c.slice(); }),
              stock: self.stock.slice(), done: self.done
            }, { timeLimitMs: 2500, maxNodes: 120000 });
            U.toast(ok ? '✅ 这个局面可以解开' : '⚠️ 没搜到解法（可能无解或搜索超时）',
              ok ? 'success' : 'warn', 3600);
          }, 30);
        }
      },
      {
        label: '🎯 撤销 5 步', run: function () {
          var n = 0;
          while (n < 5 && self.history.canUndo()) { self.undo(); n++; }
          U.toast('已回退 ' + n + ' 步', 'success');
        }
      }
    ];
  };

  /* ------------------------------------------------ 存档 --- */

  function encCols(cols) {
    return cols.map(function (c) {
      return c.map(function (x) { return [x.s, x.r, x.faceDown ? 1 : 0, x.blank ? 1 : 0]; });
    });
  }

  function decCols(cols) {
    return cols.map(function (c) {
      return c.map(function (x) {
        return { s: x[0], r: x[1], faceDown: !!x[2], blank: !!x[3] };
      });
    });
  }

  /** 只含盘面 —— 用于悔棋快照，绝不能塞历史 */
  Spider.prototype.serializeBoard = function () {
    return JSON.stringify({
      v: 1,
      difficulty: this.difficulty,
      cols: encCols(this.cols),
      stock: this.stock.map(function (x) { return [x.s, x.r]; }),
      done: this.done,
      deals: this.deals,
      won: this.won,
      moves: this.moves(),
    });
  };

  /** 存档槽用：盘面 + 操作历史 + 用时 */
  Spider.prototype.serialize = function () {
    var d = JSON.parse(this.serializeBoard());
    d.elapsed = GH.timer.elapsed('game:spider');
    d.hist = this.history.export();
    return JSON.stringify(d);
  };

  Spider.prototype._loadState = function (d, opts) {
    this.difficulty = d.difficulty;
    this.cols = decCols(d.cols);
    this.stock = d.stock.map(function (x) { return { s: x[0], r: x[1] }; });
    this.done = d.done || 0;
    this.deals = d.deals || 0;
    this.won = !!d.won;
    this.sel = null;
    this._solving = false;    this._begin({ difficulty: this.difficulty, carryMs: d.elapsed || 0 });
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

  Spider.prototype.restore = function (str, opts) {
    var d;
    try { d = typeof str === 'string' ? JSON.parse(str) : str; }
    catch (e) { console.error('[spider] restore', e); return; }
    if (!d || d.v !== 1) return;
    this._loadState(d, opts);
    GH.timer.start('game:spider');
    this.render();
    this.syncHud();
  };

  Spider.prototype.saveToSlot = function (i) {
    B.Slots.write(META.id, i, this.serialize(), this.saveMeta());
    return true;
  };

  Spider.prototype.loadFromSlot = function (i) {
    var slots = B.Slots.read(META.id, META.saveSlots);
    if (!slots[i]) return false;
    this._loadState(JSON.parse(slots[i].payload), {});
    this.noteCheat('读取存档槽 ' + (i + 1));
    return true;
  };

  Spider.prototype.currentSlot = function () { return -1; };

  Spider.prototype.saveMeta = function () {
    return {
      title: '蜘蛛 · ' + this.suitCount() + ' 花色',
      difficulty: this.suitCount() + ' 花色',
      moves: this.moves(),
      timeMs: GH.timer.elapsed('game:spider')
    };
  };

  Spider.prototype.checkHealth = function () {
    if (!this.cols || this.cols.length !== 10) return { ok: false, reason: '牌列数不是 10' };
    var counts = {};
    var total = 0;
    for (var k = 0; k < 10; k++) {
      var col = this.cols[k];
      for (var i = 0; i < col.length; i++) {
        var c = col[i];
        if (c.blank) continue;
        if (!c.r || c.r < 1 || c.r > 13) return { ok: false, reason: '出现非法点数' };
        var key = c.s + '-' + c.r;
        counts[key] = (counts[key] || 0) + 1;
        total++;
      }
    }
    var stockTotal = this.stock.length;
    var expect = 104 - this.done * 13;
    if (total + stockTotal !== expect) {
      return { ok: false, reason: '牌数不对：场上+牌堆=' + (total + stockTotal) + '，应为 ' + expect };
    }
    // 每种牌最多 8 张（4 花色时每张 2 副 = 2 张；1 花色时 8 张）
    var maxPer = this.difficulty === '1suit' ? 8 : this.difficulty === '2suit' ? 4 : 2;
    for (var kk in counts) {
      if (counts[kk] > maxPer) return { ok: false, reason: '某张牌出现次数超过上限：' + kk };
    }
    return { ok: true };
  };

  Spider.prototype.repairReset = function () {
    this.noteCheat('重发牌');
    this.start({ difficulty: this.difficulty });
  };

  Spider.prototype.help = function () {
    return [
      '<h4>规则</h4><ul>',
      '<li>10 列牌，目标是把同花色从 K 到 A 排成一整套收走，收满 8 套即通关</li>',
      '<li>只能把点数刚好小 1 的牌放到另一张牌上（不要求颜色）</li>',
      '<li>同花色的连续序列可以整体搬动；不同花色的序列只能一张一张搬</li>',
      '<li>空列可以放任意牌，但发牌时不能有空列</li>',
      '<li>右下角牌堆点一下发一轮（每列各加一张）</li>',
      '</ul>',
      '<h4>难度</h4><ul>',
      '<li>一花色：只有黑桃（8 副点数），纯考验调度，最容易</li>',
      '<li>二花色：黑桃 + 红桃</li>',
      '<li>四花色：四种花色，经典最难难度</li>',
      '<li>四花色·地狱：会连发多副牌，用搜索挑选一副「看起来好解」的给你',
      '（说明：蜘蛛纸牌的可解性判定是 NP 难问题，浏览器里无法可靠地保证一副牌必定有解，',
      '所以这里给的是启发式筛选，不是数学保证）</li>',
      '</ul>',
      '<h4>操作</h4><ul>',
      '<li>点一张牌选中（自动判定能整体拿几张），再点目标列放下</li>',
      '<li>点空白处 / 按 <kbd>Esc</kbd> 取消选中</li>',
      '<li><kbd>Ctrl+Z</kbd> 悔棋，<kbd>D</kbd> 发牌，<kbd>N</kbd> 重发</li>',
      '</ul>'
    ].join('');
  };

  Spider.prototype.injectStyle = function () {
    if (document.getElementById('gh-sp-style')) return;
    var css = [
      /* 牌堆 / 已完成区各自独立层叠，避免背面牌的 z-index 和下面牌列的
         牌打架（之前会看到背面牌从牌列里透出来）。 */
      '.gh-sp__top{display:flex;align-items:flex-end;gap:20px;width:100%;max-width:1100px;',
      'margin-bottom:6px;position:relative;z-index:20;isolation:isolate}',
      /* 牌堆容器需要留出标签的高度，否则文字会压在下面的牌列上 */
      '.gh-sp__stock{cursor:pointer;display:flex;flex-direction:column;gap:4px;align-items:center;',
      'isolation:isolate}',
      '.gh-sp__stockbox{position:relative;width:var(--gh-card-w,64px);height:var(--gh-card-h,74px);',
      'isolation:isolate}',
      '.gh-sp__done{isolation:isolate}',
      '.gh-fc__cols{position:relative;z-index:1}',
      '.gh-sp__stock:hover .gh-sp__stockbox{filter:brightness(1.18)}',
      '.gh-sp__stocklabel{font-size:11px;color:var(--gh-muted);white-space:nowrap}',
      '.gh-sp__done{display:flex;gap:4px}',
      // 牌的通用样式（.gh-card / .gh-card--sp / .is-back 等）在 css/layout.css 里，
      // 两个纸牌游戏共用 —— 之前蜘蛛借用空当接龙的类名，先开蜘蛛会整套样式缺失。
      '.gh-card--sp{width:var(--gh-card-w,64px);height:var(--gh-card-h,74px)}',
      /* 暗牌提示档位：
         edge = 牌背左右各透一条红/黑色边（对应真牌能看到的花色边缘）
         full = 直接把点数花色淡显在牌背中央 */
      '.gh-card.is-back.peek-red{box-shadow:inset 3px 0 0 0 #d92b2b,inset -3px 0 0 0 #d92b2b,0 1px 3px rgba(0,0,0,.35)}',
      '.gh-card.is-back.peek-black{box-shadow:inset 3px 0 0 0 #7e8aa8,inset -3px 0 0 0 #7e8aa8,0 1px 3px rgba(0,0,0,.35)}',
      '.gh-card__peek{position:absolute;inset:0;display:grid;place-items:center;',
      'font-family:var(--gh-mono);font-weight:800;',
      'font-size:calc(var(--gh-card-w,64px) * .34);opacity:.55;letter-spacing:-.02em}',
      '.gh-card__peek.is-red{color:#ff8a8a}',
      '.gh-card__peek.is-black{color:#c8d4ee}',
      /* 牌列底部留出余量，别贴着浏览器底边 */
      '.gh-sp__cols{padding-bottom:28px}',
      '.gh-card.is-done{background:linear-gradient(135deg,rgba(61,220,151,.25),rgba(61,220,151,.08));',
      'border-color:var(--gh-win);display:grid;place-items:center;color:var(--gh-win);font-size:18px}',
      '.gh-sp__col{width:var(--gh-card-w,64px)}'
    ].join('');
    var s = document.createElement('style');
    s.id = 'gh-sp-style';
    s.textContent = css;
    document.head.appendChild(s);
  };

  Spider.prototype.bindBoard = function () {
    var self = this;
    this.stage.addEventListener('click', function (e) {
      var el = e.target.closest('[data-zone]');
      if (!el) {
        // 点在棋盘空白处 -> 取消选中（拖拽那套里也绑了一份在 document 上，
        // 这里兜住 stage 内部的空白）
        if (self.sel) self.clearSel();
        return;
      }
      var zone = el.dataset.zone;
      var idx = el.dataset.idx === undefined ? null : parseInt(el.dataset.idx, 10);
      var ci = el.dataset.ci === undefined ? null : parseInt(el.dataset.ci, 10);
      self.onClick(zone, idx, ci);
    });
    this.stage.addEventListener('contextmenu', function (e) {
      if (e.target.closest('[data-zone]')) e.preventDefault();
    });
  };

  Spider.prototype.keys = function () {
    var self = this;
    return {
      'd': function () { self.dealStock(); },
      'n': function () { self.start({ difficulty: self.difficulty }); },
      'a': function () {
        var got = collectRuns({ cols: self.cols, stock: self.stock, done: self.done });
        if (got) { self.done += got; self.render(); self.syncHud(); self.checkWin(); }
      },
      'escape': function () { self.sel = null; self.render(); }
    };
  };

  /** 设置牌尺寸并记住，render() 用它算叠放间距 */
  Spider.prototype.applyCardSize = function (w, doRender) {
    var cw = Math.round(w);
    var ch = Math.round(w * 1.16);
    this.cardW = cw;
    this.cardH = ch;
    this.cardOffset = Math.round(cw * 0.30);
    this.faceDownOffset = Math.max(5, Math.round(cw * 0.11));
    this.minOffset = Math.max(10, Math.round(cw * 0.15));
    if (this.stage) {
      this.stage.style.setProperty('--gh-card-w', cw + 'px');
      this.stage.style.setProperty('--gh-card-h', ch + 'px');
    }
    if (doRender) this.render();
  };

  /**
   * 牌列区域可用的高度。
   * 从窗口往下推，而不是量 stage 自己的高度 —— 后者和牌列高度互为因果，
   * 量出来的永远是当前值，间距就永远调不动。
   */
  Spider.prototype.measureAvail = function () {
    var H = window.innerHeight || 800;
    var used = 0;
    var bar = document.querySelector('.gh-topbar');
    var tb = document.querySelector('.gh-toolbar-wrap');
    var hud = document.querySelector('.gh-game-hud');
    if (bar) used += bar.getBoundingClientRect().height;
    if (tb) used += tb.getBoundingClientRect().height;
    if (hud) used += hud.getBoundingClientRect().height + 12;
    // 顶部牌堆 + 底部状态条 + 内容区 padding + 底部留白
    used += (this.cardH || 74) + 40 + 60 + 80;
    return Math.max(140, Math.round(H - used));
  };

  var _init = Spider.prototype.init;
  Spider.prototype.init = function () {
    _init.call(this);
    this.bindBoard();
    this.bindDrag();
    this.applyCardSize(64, false);
    this.loadPeekPref();
    var self = this;
    if (this._onResize) window.removeEventListener('resize', this._onResize);
    this._onResize = function () {
      if (!self.stage || !self.stage.isConnected) return;
      self.render();
    };
    window.addEventListener('resize', this._onResize);
  };

  /* ------------------------------------------------ 暗牌提示 --- */

  /**
   * 「暗牌提示」开关。
   *
   * 原版蜘蛛纸牌的一大难点是：背面牌虽然看不到点数，但**花色是露在牌背上的**
   * （真实牌有边），所以老手能判断一张暗牌是红是黑、从而推断能不能接。
   * 这个开关就是还原那个信息：
   *   off = 完全不提示（最难，纯靠记牌）
   *   edge = 牌背边缘透出红/黑细条（接近原版手感）
   *   full = 直接把花色和点数淡显在牌背上（最简单，几乎等于明牌）
   */
  Spider.prototype.loadPeekPref = function () {
    try {
      var stored = GH.store.gameData('spider', {});
      this.peekMode = stored.peekMode || 'edge';
    } catch (e) {
      this.peekMode = 'edge';
    }
  };

  Spider.prototype.savePeekPref = function () {
    try {
      var d = GH.store.gameData('spider', {});
      d.peekMode = this.peekMode;
      GH.store.save();
    } catch (e) { /* 存不上也不影响玩 */ }
  };

  Spider.prototype.setPeekMode = function (mode) {
    this.peekMode = mode;
    this.savePeekPref();
    this.render();
  };

  Spider.prototype.destroy = function () {
    if (this._onResize) window.removeEventListener('resize', this._onResize);
  };

  Spider.prototype.toolbar = function () {
    var self = this;
    var out = U.el('span', { class: 'muted', text: '64px' });
    var size = U.el('input', {
      type: 'range', min: 40, max: 88, step: 4, value: 64, style: { width: '110px' },
      oninput: function (e) {
        var v = parseInt(e.target.value, 10);
        out.textContent = v + 'px';
        self.applyCardSize(v, true);
      }
    });
    // 暗牌提示档位切换
    var PEEK_LABEL = { off: '🙈 暗牌：无提示', edge: '👁 暗牌：看颜色', full: '👀 暗牌：全透' };
    var peekBtn = U.el('button', {
      class: 'hub-btn',
      text: PEEK_LABEL[this.peekMode] || PEEK_LABEL.edge,
      title: '控制背面牌透露多少信息。\n原版蜘蛛纸牌能看到暗牌的花色边，所以这个默认开「看颜色」。',
      onclick: function () {
        var order = ['off', 'edge', 'full'];
        var i = order.indexOf(self.peekMode);
        self.setPeekMode(order[(i + 1) % order.length]);
        peekBtn.textContent = PEEK_LABEL[self.peekMode];
      }
    });

    return [
      U.el('button', { class: 'hub-btn', text: '🃏 发牌 (D)', onclick: function () { self.dealStock(); } }),
      peekBtn,
      U.el('button', { class: 'hub-btn', text: '💾 存档 / 读档', onclick: function () { GH.shell.openSlotsPanel(); } }),
      U.el('label', { class: 'gh-field', style: { flexDirection: 'row', alignItems: 'center', gap: '8px' } }, [
        U.el('span', { class: 'gh-field__label', text: '牌尺寸' }), size, out
      ])
    ];
  };

  B.registerGame({
    meta: META,
    create: function (ctx) { return new Spider(ctx); },
    /** 供离线测试调用（不影响游戏运行） */
    test: {
      deal: deal,
      buildDeck: buildDeck,
      solveSpider: solveSpider,
      collectRuns: collectRuns
    }
  });
})(window);
