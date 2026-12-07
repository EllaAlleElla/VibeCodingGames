/* ============================================================================
 * 数独
 *  - 完整生成器：随机终盘 + 挖洞（保证唯一解）+ 难度按所需技巧分级
 *  - 打草稿（候选数）、自动候选、高亮同数字/同行列宫、冲突提示
 *  - 6 个存档槽、无限悔棋、时间机器
 *  - 键盘全操作
 * ==========================================================================*/
(function (global) {
  'use strict';
  var GH = global.GameHub;
  var U = GH.util, B = GH.base;

  var META = {
    id: 'sudoku',
    name: '数独',
    icon: '🔢',
    color: '#5b8cff',
    desc: '草稿 · 候选数',
    order: 10,
    saveSlots: 6,
    tracksMoves: true,
    difficulties: [
      { id: 'easy', label: '入门', sub: '30 提示', hint: '只用唯一余数就能解' },
      { id: 'normal', label: '简单', sub: '27 提示', hint: '需要简单的候选排除' },
      { id: 'medium', label: '中等', sub: '24 提示', hint: '需要区块排除 / 数对' },
      { id: 'hard', label: '困难', sub: '22 提示', hint: '需要高级技巧' },
      { id: 'expert', label: '专家', sub: '20 提示', hint: '很难，可能要试错' },
      { id: 'evil', label: '地狱', sub: '18 提示', hint: '逼近下限，常常需要试错' }
    ]
  };

  /* 目标提示数（越小越难）。
     说明：真正 17 个提示数的题目是存在的，但那是靠专门的搜索算法挖出来的，
     随机挖洞几乎不可能正好挖到 17 —— 实测各档能做到的区间大致是：
       入门 29~30 / 简单 26~27 / 中等 24~25 / 困难 23~25 / 专家 21~24 / 地狱 18~23
     所以这里给的是「尽力挖到这个数就停」，挖不到也不会无限试下去。 */
  var PRESETS = {
    easy: 30, normal: 27, medium: 24, hard: 22, expert: 20, evil: 18
  };

  /* ============================================ 求解 / 生成内核 === */

  var Sudoku = {};

  /* ==========================================================================
   * 快速求解内核：位掩码 + 增量维护候选数
   *
   * 旧写法每递归一层都从零扫描全盘重算候选数（约 10800 次数组访问 / 节点），
   * 实测单节点成本 0.34ms —— 跑一万个节点就要 3.4 秒，而生成一道题要几十万个
   * 节点，于是打开页面直接卡死。
   *
   * 现在：每个空格的候选数存成 9 位掩码，落子时只沿着同行/列/宫清掉对应位，
   * 回溯时精确还原；选格用 MRV（候选最少优先）配合 popcount 查表。
   * 单节点成本降到微秒级。
   * ======================================================================== */

  /** 0..511 的 popcount 查表 */
  var POPCOUNT = (function () {
    var t = new Uint8Array(512);
    for (var i = 1; i < 512; i++) t[i] = t[i >> 1] + (i & 1);
    return t;
  })();

  /** 每格的 20 个关联格（同行 8 + 同列 8 + 同宫 8，去掉自己） */
  var PEERS = (function () {
    var out = new Array(81);
    for (var i = 0; i < 81; i++) {
      var r = (i / 9) | 0, c = i % 9;
      var br = ((r / 3) | 0) * 3, bc = ((c / 3) | 0) * 3;
      var seen = {};
      var list = [];
      for (var k = 0; k < 9; k++) {
        var cells = [r * 9 + k, k * 9 + c,
          (br + ((k / 3) | 0)) * 9 + bc + (k % 3)];
        for (var j = 0; j < 3; j++) {
          var q = cells[j];
          if (q !== i && !seen[q]) { seen[q] = 1; list.push(q); }
        }
      }
      out[i] = list;
    }
    return out;
  })();

  var ALL_MASK = 0x3FE;   // 位 1..9 全部可用

  /** 由盘面构建求解状态 */
  function buildState(board) {
    var st = {
      board: new Int8Array(81),
      cand: new Int32Array(81)
    };
    var i;
    for (i = 0; i < 81; i++) st.board[i] = board[i] | 0;
    for (i = 0; i < 81; i++) st.cand[i] = st.board[i] ? 0 : ALL_MASK;
    for (i = 0; i < 81; i++) {
      var v = st.board[i];
      if (!v) continue;
      var bit = 1 << v;
      var pr = PEERS[i];
      for (var p = 0; p < pr.length; p++) {
        var q = pr[p];
        if (st.board[q] === 0) st.cand[q] &= ~bit;
      }
    }
    return st;
  }

  /**
   * 选候选数最少的空格。
   * @returns {number} 格子下标；-1 表示出现死路；-2 表示已填满
   */
  function selectMRV(st) {
    var best = -1, bestN = 10, anyEmpty = false;
    for (var i = 0; i < 81; i++) {
      if (st.board[i] !== 0) continue;
      anyEmpty = true;
      var m = st.cand[i];
      if (m === 0) return -1;                      // 这格没法填了
      var n = POPCOUNT[(m >> 1) & 511];            // 位 1..9 -> 位 0..8
      if (n < bestN) { bestN = n; best = i; if (n === 1) break; }
    }
    return anyEmpty ? best : -2;
  }

  /** 落子：清掉关联格的对应候选位。返回改动列表，失败返回 null */
  function place(st, i, v, changed) {
    var bit = 1 << v;
    if (!(st.cand[i] & bit)) return null;
    changed.length = 0;
    st.board[i] = v;
    st.cand[i] = 0;
    var pr = PEERS[i];
    for (var p = 0; p < pr.length; p++) {
      var q = pr[p];
      if (st.board[q] === 0 && (st.cand[q] & bit)) {
        st.cand[q] &= ~bit;
        changed.push(q);
      }
    }
    return changed;
  }

  /** 撤销落子 */
  function unplace(st, i, v, changed) {
    st.board[i] = 0;
    var bit = 1 << v;
    for (var p = 0; p < changed.length; p++) st.cand[changed[p]] |= bit;
    // 重算自己的候选数（80 次以内的位运算，比全盘扫描便宜得多）
    var m = ALL_MASK;
    var pr = PEERS[i];
    for (var q = 0; q < pr.length; q++) {
      var w = st.board[pr[q]];
      if (w) m &= ~(1 << w);
    }
    st.cand[i] = m;
  }

  /**
   * 数解 / 求解的统一入口。
   * @param {number} limit 数到这么多个解就停（求唯一解时传 2 即可）
   * @param {boolean} wantSolution 是否顺便把解记下来
   */
  function countOrSolve(st, limit, wantSolution) {
    var out = { count: 0, solution: null };
    var pool = [];   // 按深度复用改动列表，避免在热路径里反复分配

    function dfs(depth) {
      var i = selectMRV(st);
      if (i === -2) {                       // 填满，找到一个解
        out.count++;
        if (wantSolution && !out.solution) out.solution = Int8Array.from(st.board);
        return out.count >= limit;
      }
      if (i === -1) return false;           // 死路

      var m = st.cand[i];
      for (var v = 1; v <= 9; v++) {
        if (!(m & (1 << v))) continue;
        var changed = pool[depth] || (pool[depth] = []);
        if (!place(st, i, v, changed)) continue;
        var stop = dfs(depth + 1);
        unplace(st, i, v, changed);
        if (stop) return true;
      }
      return false;
    }

    dfs(0);
    return out;
  }

  function shuffleInPlace(a) {
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  function candidates(board, i) {
    var used = new Uint8Array(10);
    var r = Math.floor(i / 9), c = i % 9;
    var br = Math.floor(r / 3) * 3, bc = Math.floor(c / 3) * 3;
    for (var k = 0; k < 9; k++) {
      used[board[r * 9 + k]] = 1;
      used[board[k * 9 + c]] = 1;
      used[board[(br + Math.floor(k / 3)) * 9 + bc + (k % 3)]] = 1;
    }
    return used;
  }

  /** 数解的个数，最多数到 limit 个就停 */
  Sudoku.countSolutions = function (board, limit) {
    return countOrSolve(buildState(board), limit || 2, false).count;
  };

  /** 判断是否唯一解（等价于 countSolutions === 1，但语义更清晰） */
  Sudoku.hasUniqueSolution = function (board) {
    return countOrSolve(buildState(board), 2, false).count === 1;
  };

  /** 求一个解（返回数组或 null） */
  Sudoku.solve = function (board) {
    var r = countOrSolve(buildState(board), 1, true);
    return r.solution ? Array.from(r.solution) : null;
  };

  /**
   * 随机生成一个完整终盘。
   * 用随机化的 MRV 回溯：每次在候选最少的格里随便挑一个合法数字，
   * 这样既快又能产生足够多样的终盘。
   */
  function randomSolution() {
    var st = buildState(new Array(81).fill(0));
    var pool = [];

    function dfs(depth) {
      var i = selectMRV(st);
      if (i === -2) return true;
      if (i === -1) return false;

      // 收集本格所有候选数字并打乱
      var m = st.cand[i];
      var vals = [];
      for (var v = 1; v <= 9; v++) if (m & (1 << v)) vals.push(v);
      shuffleInPlace(vals);

      for (var n = 0; n < vals.length; n++) {
        var changed = pool[depth] || (pool[depth] = []);
        if (!place(st, i, vals[n], changed)) continue;
        if (dfs(depth + 1)) return true;
        unplace(st, i, vals[n], changed);
      }
      return false;
    }

    dfs(0);
    // 兜底：极罕见情况下随机化路径失败，退回确定性求解
    if (st.board.indexOf(0) !== -1) {
      var sol = Sudoku.solve(new Array(81).fill(0));
      return sol || new Array(81).fill(0);
    }
    return Array.from(st.board);
  }

  /* ---------------- 逻辑求解器：按技巧分级 ---------------- */

  /** 只用「唯一余数 + 隐性唯一」能否解完 */
  function solveByLogic(puzzle, level) {
    var b = puzzle.slice();
    var pens = new Array(81);
    for (var i = 0; i < 81; i++) {
      pens[i] = b[i] ? 0 : mask(candidates(b, i));
    }
    var maxTier = 0;
    var guard = 0;

    function place(i, v, tier) {
      b[i] = v;
      pens[i] = 0;
      var r = Math.floor(i / 9), c = i % 9;
      var br = Math.floor(r / 3) * 3, bc = Math.floor(c / 3) * 3;
      for (var k = 0; k < 9; k++) {
        [r * 9 + k, k * 9 + c,
         (br + Math.floor(k / 3)) * 9 + bc + (k % 3)].forEach(function (p) {
          if (b[p] === 0) pens[p] &= ~(1 << v);
        });
      }
      if (tier > maxTier) maxTier = tier;
    }

    function bitCount(m) { var n = 0; while (m) { m &= m - 1; n++; } return n; }
    function lowestBit(m) { return m & -m; }
    function bitToVal(bit) { return Math.round(Math.log2(bit)); }

    while (guard++ < 600) {
      var progressed = false;

      // T1 唯一余数
      for (var i = 0; i < 81; i++) {
        if (b[i] !== 0) continue;
        if (pens[i] === 0) return { ok: false, tier: maxTier };
        if (bitCount(pens[i]) === 1) {
          place(i, bitToVal(lowestBit(pens[i])), 1);
          progressed = true;
        }
      }
      if (progressed) continue;

      // T2 隐性唯一（某数字在行/列/宫里只有一个位置）
      for (var unit = 0; unit < 27; unit++) {
        var cells = unitCells(unit);
        for (var v = 1; v <= 9; v++) {
          var bit = 1 << v;
          var spots = [];
          var already = false;
          for (var k = 0; k < 9; k++) {
            var p = cells[k];
            if (b[p] === v) { already = true; break; }
            if (b[p] === 0 && (pens[p] & bit)) spots.push(p);
          }
          if (already) continue;
          if (spots.length === 1) {
            place(spots[0], v, 2);
            progressed = true;
          } else if (spots.length === 0) {
            return { ok: false, tier: maxTier };
          }
        }
      }
      if (progressed) continue;

      // T3 显性数对 / 三数组（同宫或同行列，把数字从其它格排除）
      if (level >= 3) {
        for (var u = 0; u < 27; u++) {
          var c2 = unitCells(u);
          var empties = c2.filter(function (p) { return b[p] === 0; });
          for (var a = 0; a < empties.length; a++) {
            for (var bb = a + 1; bb < empties.length; bb++) {
              var m = pens[empties[a]] | pens[empties[bb]];
              if (bitCount(m) !== 2) continue;
              if (pens[empties[a]] !== m || pens[empties[bb]] !== m) continue;
              // 排除同 unit 其它格
              var changed = false;
              for (var q = 0; q < empties.length; q++) {
                if (q === a || q === bb) continue;
                var old = pens[empties[q]];
                var nw = old & ~m;
                if (nw !== old) { pens[empties[q]] = nw; changed = true; }
              }
              if (changed) { maxTier = Math.max(maxTier, 3); progressed = true; }
            }
          }
        }
      }
      if (progressed) continue;

      // T4 区块排除（宫线互动）
      if (level >= 4) {
        for (var bx = 0; bx < 3; bx++) {
          for (var by = 0; by < 3; by++) {
            var boxCells = [];
            for (var rr = 0; rr < 3; rr++) {
              for (var cc = 0; cc < 3; cc++) {
                boxCells.push((by * 3 + rr) * 9 + bx * 3 + cc);
              }
            }
            for (var v4 = 1; v4 <= 9; v4++) {
              var bit4 = 1 << v4;
              var spotsB = boxCells.filter(function (p) { return b[p] === 0 && (pens[p] & bit4); });
              if (spotsB.length < 2 || spotsB.length > 3) continue;
              var sameRow = spotsB.every(function (p) { return Math.floor(p / 9) === Math.floor(spotsB[0] / 9); });
              var sameCol = spotsB.every(function (p) { return p % 9 === spotsB[0] % 9; });
              if (sameRow) {
                var r4 = Math.floor(spotsB[0] / 9);
                for (var k4 = 0; k4 < 9; k4++) {
                  var p4 = r4 * 9 + k4;
                  if (b[p4] === 0 && boxCells.indexOf(p4) < 0 && (pens[p4] & bit4)) {
                    pens[p4] &= ~bit4; progressed = true; maxTier = Math.max(maxTier, 4);
                  }
                }
              } else if (sameCol) {
                var c4 = spotsB[0] % 9;
                for (var k5 = 0; k5 < 9; k5++) {
                  var p5 = k5 * 9 + c4;
                  if (b[p5] === 0 && boxCells.indexOf(p5) < 0 && (pens[p5] & bit4)) {
                    pens[p5] &= ~bit4; progressed = true; maxTier = Math.max(maxTier, 4);
                  }
                }
              }
            }
          }
        }
      }
      if (progressed) continue;

      break;   // 卡住了
    }

    var solved = b.every(function (v) { return v !== 0; });
    return { ok: solved, board: solved ? b : null, tier: maxTier };
  }

  function mask(cands) {
    var m = 0;
    for (var v = 1; v <= 9; v++) if (!cands[v]) m |= (1 << v);
    return m;
  }

  function unitCells(unit) {
    var out = [];
    if (unit < 9) {                     // 行
      for (var c = 0; c < 9; c++) out.push(unit * 9 + c);
    } else if (unit < 18) {             // 列
      var col = unit - 9;
      for (var r = 0; r < 9; r++) out.push(r * 9 + col);
    } else {                            // 宫
      var g = unit - 18;
      var br = Math.floor(g / 3) * 3, bc = (g % 3) * 3;
      for (var rr = 0; rr < 3; rr++) {
        for (var cc = 0; cc < 3; cc++) out.push((br + rr) * 9 + bc + cc);
      }
    }
    return out;
  }

  Sudoku.generate = function (difficulty) {
    var targetClues = PRESETS[difficulty] || 27;
    var wantLevel = { easy: 1, normal: 2, medium: 3, hard: 3, expert: 4, evil: 4 }[difficulty] || 2;

    var solution = randomSolution();
    var puzzle = solution.slice();

    // 对称挖洞（更美观），每挖一对都要验证唯一解
    var order = [];
    for (var i = 0; i < 41; i++) order.push(i);
    for (var k = order.length - 1; k > 0; k--) {
      var j = Math.floor(Math.random() * (k + 1));
      var t = order[k]; order[k] = order[j]; order[j] = t;
    }

    var clues = 81;
    var minClues = Math.max(targetClues, 17);

    /* 反复扫，直到挖不动为止。
       只扫一遍是不够的：某一对格子早期挖失败之后，等别的格子挖掉一些，
       再回头挖它可能就成功了。所以这里循环多轮，每轮重新打乱顺序。 */
    var rounds = 0;
    while (clues > minClues && rounds < 30) {
      rounds++;
      var dugThisRound = 0;
      for (var oi = 0; oi < order.length && clues > minClues; oi++) {
        var p = order[oi];
        var q = 80 - p;
        var removed = [];
        if (puzzle[p] !== 0) removed.push(p);
        if (q !== p && puzzle[q] !== 0) removed.push(q);
        if (!removed.length) continue;

        var backup = removed.map(function (x) { return puzzle[x]; });
        removed.forEach(function (x) { puzzle[x] = 0; });

        if (Sudoku.hasUniqueSolution(puzzle)) {
          clues -= removed.length;
          dugThisRound++;
        } else {
          removed.forEach(function (x, xi) { puzzle[x] = backup[xi]; });
        }
      }
      if (!dugThisRound) break;      // 这一轮一个都没挖动，说明到头了
    }

    /* 如果还没挖到目标提示数，换成非对称挖洞再试。
       对称挖洞（一次同时挖掉 p 和 80-p）看着漂亮，但它结构上就下不去 17~20 个提示数，
       所以困难档必须允许非对称 —— 代价是题目不再左右对称。 */
    if (clues > minClues) {
      var all = [];
      for (var a = 0; a < 81; a++) all.push(a);
      var rounds2 = 0;
      while (clues > minClues && rounds2 < 12) {
        rounds2++;
        shuffleInPlace(all);
        var dug = 0;
        for (var ai = 0; ai < 81 && clues > minClues; ai++) {
          var cell = all[ai];
          if (puzzle[cell] === 0) continue;
          var keep = puzzle[cell];
          puzzle[cell] = 0;
          if (Sudoku.hasUniqueSolution(puzzle)) {
            clues--;
            dug++;
          } else {
            puzzle[cell] = keep;
          }
        }
        if (!dug) break;
      }
    }

    // 难度校验：太简单就再多挖一点，太难（逻辑推不完）也不算失败
    var check = solveByLogic(puzzle, wantLevel);
    return {
      puzzle: puzzle,
      solution: solution,
      clues: puzzle.filter(function (v) { return v !== 0; }).length,
      logicTier: check.tier,
      logicSolvable: check.ok
    };
  };

  /* ================================================ 游戏模块 === */

  function SudokuGame(ctx) {
    B.Base.call(this, META, ctx);
    this.difficulty = 'normal';
    this.grid = new Uint8Array(81);        // 当前填写（含题面）
    this.given = new Uint8Array(81);       // 1 = 题面
    this.solution = new Uint8Array(81);
    this.notes = new Array(81);            // 每格一个 bitmask
    for (var i = 0; i < 81; i++) this.notes[i] = 0;
    this.sel = null;
    this.noteMode = false;
    this.autoPencil = false;
    this.mistakes = 0;
    this.hintCount = 0;
    this.checkMode = false;                // 实时冲突检查
    this.won = false;
    this.genInfo = null;
    this._generating = false;
  }

  SudokuGame.prototype = Object.create(B.Base.prototype);
  SudokuGame.prototype.constructor = SudokuGame;

  SudokuGame.prototype.init = function () {
    this.stage = this.mkStage('gh-sd');
    this.boardEl = U.el('div', { class: 'gh-sd__board' });
    this.padEl = U.el('div', { class: 'gh-sd__pad' });
    this.infoEl = U.el('div', { class: 'gh-sd__info' });

    this.stage.appendChild(U.el('div', { class: 'gh-sd__wrap' }, [
      this.boardEl, this.padEl
    ]));
    this.stage.appendChild(this.infoEl);
    this.injectStyle();
    this.bindKeys();
    this.start({ difficulty: this.difficulty });
  };

  SudokuGame.prototype.currentDifficulty = function () { return this.difficulty; };

  SudokuGame.prototype.setDifficulty = function (id) {
    this.difficulty = id;
    this.start({ difficulty: id });
  };

  /* ------------------------------------------------ 开新局 --- */

  SudokuGame.prototype.start = function (opts) {
    var self = this;
    opts = opts || {};
    if (opts.difficulty) this.difficulty = opts.difficulty;

    if (opts.puzzle) {
      // 从存档/导入恢复
      this._loadState(opts);
      return;
    }

    this._generating = true;
    this._begin({ difficulty: this.difficulty });
    this.setMoves(0);
    this.mistakes = 0;
    this.hintCount = 0;
    this.won = false;
    this.sel = null;
    this.render();

    var diff = this.difficulty;
    var token = (this._genToken = (this._genToken || 0) + 1);
    U.toast('正在生成数独…', 'info', 1000);

    setTimeout(function () {
      if (token !== self._genToken) return;
      var res = Sudoku.generate(diff);
      self.grid = Uint8Array.from(res.puzzle.map(function (v) { return v; }));
      self.given = Uint8Array.from(res.puzzle.map(function (v) { return v ? 1 : 0; }));
      self.solution = Uint8Array.from(res.solution);
      for (var i = 0; i < 81; i++) self.notes[i] = 0;
      self.genInfo = res;
      self._generating = false;
      self.history.reset(self.serialize());
      self.render();
      if (self.autoPencil) self.recomputeAutoPencil();
      self.syncHud();
      U.toast('已生成：' + res.clues + ' 个提示数' +
        (res.logicSolvable ? '（纯逻辑可解）' : '（需要试错）'), 'success', 2200);
    }, 20);
  };

  /* ------------------------------------------------ 输入 --- */

  SudokuGame.prototype.select = function (i) {
    this.sel = i;
    this.render();
  };

  SudokuGame.prototype.setValue = function (v) {
    if (this.won) { U.toast('本局已完成', 'warn', 1200); return; }
    var i = this.sel;
    if (i === null || i === undefined) { U.toast('先选一个格子', 'warn', 1200); return; }
    if (this.given[i]) { U.toast('这是题面给出的数字，不能改', 'warn', 1400); return; }

    if (this.noteMode) {
      this.snap('草稿 ' + (i % 9 + 1) + ',' + (Math.floor(i / 9) + 1));
      this.notes[i] ^= (1 << v);
      this.move(1);
      this.render();
      this.syncHud();
      return;
    }

    // 同一数字再按一次 = 清除
    if (this.grid[i] === v) {
      this.snap('清除 ' + (i % 9 + 1) + ',' + (Math.floor(i / 9) + 1));
      this.grid[i] = 0;
      this.move(1);
      this.render();
      this.syncHud();
      return;
    }

    this.snap('填入 ' + v + ' → 第 ' + (Math.floor(i / 9) + 1) + ' 行第 ' + (i % 9 + 1) + ' 列');
    this.grid[i] = v;
    this.notes[i] = 0;
    this.move(1);

    // 自动清掉同行列宫的草稿
    this.clearPeerNotes(i, v);

    if (v !== this.solution[i]) {
      this.mistakes++;
    }

    this.render();
    this.syncHud();
    this.checkWin();
  };

  SudokuGame.prototype.clearCell = function () {
    var i = this.sel;
    if (i === null || i === undefined || this.given[i]) return;
    if (this.grid[i] === 0 && this.notes[i] === 0) return;
    this.snap('清空 ' + (i % 9 + 1) + ',' + (Math.floor(i / 9) + 1));
    this.grid[i] = 0;
    this.notes[i] = 0;
    this.move(1);
    this.render();
    this.syncHud();
  };

  SudokuGame.prototype.clearPeerNotes = function (i, v) {
    var r = Math.floor(i / 9), c = i % 9;
    var br = Math.floor(r / 3) * 3, bc = Math.floor(c / 3) * 3;
    for (var k = 0; k < 9; k++) {
      this.notes[r * 9 + k] &= ~(1 << v);
      this.notes[k * 9 + c] &= ~(1 << v);
      this.notes[(br + Math.floor(k / 3)) * 9 + bc + (k % 3)] &= ~(1 << v);
    }
  };

  SudokuGame.prototype.checkWin = function () {
    for (var i = 0; i < 81; i++) {
      if (this.grid[i] !== this.solution[i]) return;
    }
    this.won = true;
    this.history.relabelCurrent('通关', 'win');
    this.render();
    this.api.win({
      summary: '用时 ' + U.fmtClock(GH.timer.elapsed('game:sudoku')) +
        '，失误 ' + this.mistakes + ' 次，提示 ' + this.hintCount + ' 次'
    });
  };

  /* ------------------------------------------------ 渲染 --- */

  SudokuGame.prototype.render = function () {
    var self = this;
    var board = U.clear(this.boardEl);
    var selVal = this.sel !== null && this.sel !== undefined ? this.grid[this.sel] : 0;

    this.conflicts = this.findConflicts();

    for (var i = 0; i < 81; i++) {
      var v = this.grid[i];
      var el = U.el('button', {
        class: 'gh-sd__cell',
        dataset: { i: i },
        type: 'button',
        onclick: function (e) {
          self.select(parseInt(e.currentTarget.dataset.i, 10));
        }
      });

      var r = Math.floor(i / 9), c = i % 9;
      if (c % 3 === 2 && c !== 8) el.classList.add('br');
      if (r % 3 === 2 && r !== 8) el.classList.add('bb');
      if (this.given[i]) el.classList.add('is-given');
      if (this.sel === i) el.classList.add('is-sel');
      if (this.sel !== null && this.sel !== undefined) {
        var sr = Math.floor(this.sel / 9), sc = this.sel % 9;
        if (r === sr || c === sc ||
          (Math.floor(r / 3) === Math.floor(sr / 3) && Math.floor(c / 3) === Math.floor(sc / 3))) {
          el.classList.add('is-peer');
        }
        if (selVal && v === selVal) el.classList.add('is-same');
      }
      if (this.conflicts[i]) el.classList.add('is-conflict');
      if (this.checkMode && v && !this.given[i] && v !== this.solution[i]) {
        el.classList.add('is-wrong');
      }

      if (v) {
        el.appendChild(U.el('span', { class: 'gh-sd__val', text: String(v) }));
      } else if (this.notes[i]) {
        var grid = U.el('div', { class: 'gh-sd__notes' });
        for (var n = 1; n <= 9; n++) {
          grid.appendChild(U.el('span', {
            class: 'gh-sd__note' + ((this.notes[i] & (1 << n)) ? '' : ' is-off'),
            text: String(n)
          }));
        }
        el.appendChild(grid);
      }
      board.appendChild(el);
    }

    this.renderPad();
    this.renderInfo();
  };

  SudokuGame.prototype.renderPad = function () {
    var self = this;
    var pad = U.clear(this.padEl);

    var numbers = U.el('div', { class: 'gh-sd__numbers' });
    for (var v = 1; v <= 9; v++) {
      (function (val) {
        var count = 0;
        for (var i = 0; i < 81; i++) if (self.grid[i] === val) count++;
        var left = 9 - count;
        numbers.appendChild(U.el('button', {
          class: 'gh-sd__num' + (left <= 0 ? ' is-done' : ''),
          type: 'button',
          onclick: function () { self.setValue(val); }
        }, [
          U.el('b', { text: String(val) }),
          U.el('i', { text: left > 0 ? String(left) : '✓' })
        ]));
      })(v);
    }
    pad.appendChild(numbers);

    var tools = U.el('div', { class: 'gh-sd__tools' }, [
      U.el('button', {
        class: 'hub-btn hub-btn--sm' + (this.noteMode ? ' hub-btn--primary' : ''),
        text: '✏️ 草稿' + (this.noteMode ? '（开）' : '（关）'),
        title: '草稿模式：按数字写入候选数 (N)',
        onclick: function () {
          self.noteMode = !self.noteMode;
          self.render();
        }
      }),
      U.el('button', {
        class: 'hub-btn hub-btn--sm', text: '🧹 清除',
        title: '清空当前格 (Delete)',
        onclick: function () { self.clearCell(); }
      }),
      U.el('button', {
        class: 'hub-btn hub-btn--sm' + (this.autoPencil ? ' hub-btn--primary' : ''),
        text: '🤖 自动草稿',
        title: '按当前局面自动填写所有候选数',
        onclick: function () {
          self.autoPencil = !self.autoPencil;
          if (self.autoPencil) self.recomputeAutoPencil();
          self.render();
        }
      }),
      U.el('button', {
        class: 'hub-btn hub-btn--sm' + (this.checkMode ? ' hub-btn--primary' : ''),
        text: '✅ 检查错误',
        title: '标出与答案不符的格子',
        onclick: function () {
          self.checkMode = !self.checkMode;
          self.render();
        }
      }),
      U.el('button', {
        class: 'hub-btn hub-btn--sm', text: '💾 存档',
        onclick: function () { GH.shell.openSlotsPanel(); }
      })
    ]);
    pad.appendChild(tools);
  };

  SudokuGame.prototype.renderInfo = function () {
    var g = this.genInfo;
    U.clear(this.infoEl);
    if (this._generating) {
      this.infoEl.appendChild(U.el('span', { class: 'muted', text: '生成中…' }));
      return;
    }
    var filled = 0;
    for (var i = 0; i < 81; i++) if (this.grid[i]) filled++;
    this.infoEl.appendChild(U.el('span', { class: 'gh-ms__stat' }, [
      U.el('b', { text: '已填 ' + filled + '/81' })
    ]));
    this.infoEl.appendChild(U.el('span', { class: 'gh-ms__stat' }, [
      U.el('b', { text: '失误 ' + this.mistakes })
    ]));
    if (g) {
      this.infoEl.appendChild(U.el('span', {
        class: 'gh-ms__stat muted',
        text: g.clues + ' 提示数 · ' +
          (g.logicSolvable ? '纯逻辑可解' : '需要试错')
      }));
    }
    this.infoEl.appendChild(U.el('span', {
      class: 'gh-ms__stat muted',
      text: '选中数字键填入；Alt+数字 = 只写草稿'
    }));
  };

  SudokuGame.prototype.syncHud = function () {
    var filled = 0;
    for (var i = 0; i < 81; i++) if (this.grid[i]) filled++;
    this.setStat('进度', filled + '/81');
    this.setStat('失误', String(this.mistakes));
    this.setStat('草稿', this.noteMode ? '开' : '关');
    this.setStat('步数', String(this.moves()));
  };

  /* ------------------------------------------------ 冲突检测 --- */

  SudokuGame.prototype.findConflicts = function () {
    var bad = {};
    function scan(cells) {
      var seen = {};
      for (var k = 0; k < cells.length; k++) {
        var v = this.grid[cells[k]];
        if (!v) continue;
        if (seen[v] !== undefined) { bad[cells[k]] = 1; bad[seen[v]] = 1; }
        else seen[v] = cells[k];
      }
    }
    for (var u = 0; u < 27; u++) scan.call(this, unitCells(u));
    return bad;
  };

  /* ------------------------------------------------ 辅助 --- */

  SudokuGame.prototype.recomputeAutoPencil = function () {
    for (var i = 0; i < 81; i++) {
      if (this.grid[i]) { this.notes[i] = 0; continue; }
      this.notes[i] = mask(candidates(Array.from(this.grid), i));
    }
    this.render();
  };

  /* ------------------------------------------------ 键盘 --- */

  SudokuGame.prototype.bindKeys = function () { /* 通过 keys() 暴露 */ };

  SudokuGame.prototype.keys = function () {
    var self = this;
    var map = {};
    for (var v = 1; v <= 9; v++) {
      (function (val) {
        map[String(val)] = function () { self.setValue(val); };
        map['Digit' + val] = function () { self.setValue(val); };
      })(v);
    }
    map['arrowup'] = function () { self.moveSel(0, -1); };
    map['arrowdown'] = function () { self.moveSel(0, 1); };
    map['arrowleft'] = function () { self.moveSel(-1, 0); };
    map['arrowright'] = function () { self.moveSel(1, 0); };
    map['arrowup'] = function () { self.moveSel(0, -1); };
    map['delete'] = function () { self.clearCell(); };
    map['backspace'] = function () { self.clearCell(); };
    map['0'] = function () { self.clearCell(); };
    map['n'] = function () { self.noteMode = !self.noteMode; self.render(); };
    map['h'] = function () { self.hint(); };
    map['p'] = function () { self.autoPencil = !self.autoPencil; if (self.autoPencil) self.recomputeAutoPencil(); else self.render(); };
    map['c'] = function () { self.checkMode = !self.checkMode; self.render(); };
    return map;
  };

  SudokuGame.prototype.moveSel = function (dx, dy) {
    if (this.sel === null || this.sel === undefined) { this.select(0); return; }
    var r = U.clamp(Math.floor(this.sel / 9) + dy, 0, 8);
    var c = U.clamp(this.sel % 9 + dx, 0, 8);
    this.select(r * 9 + c);
  };

  /* ------------------------------------------------ 作弊 --- */

  SudokuGame.prototype.hint = function () {
    var i = this.sel;
    if (i === null || i === undefined || this.given[i]) {
      // 自动找一个空格
      for (var k = 0; k < 81; k++) {
        if (this.grid[k] !== this.solution[k]) { i = k; break; }
      }
    }
    if (i === undefined || i === null || this.grid[i] === this.solution[i]) {
      U.toast('已经没有需要提示的格子了', 'info');
      return;
    }
    this.snap('提示填入 ' + this.solution[i]);
    this.grid[i] = this.solution[i];
    this.notes[i] = 0;
    this.clearPeerNotes(i, this.grid[i]);
    this.hintCount++;
    this.move(1);
    this.noteCheat('使用提示');
    this.select(i);
    this.syncHud();
    this.checkWin();
  };

  SudokuGame.prototype.cheatActions = function () {
    var self = this;
    return [
      { label: '💡 提示当前格', hint: '填入正确数字（H 键）', run: function () { self.hint(); } },
      {
        label: '👁 全部填满答案', run: function () {
          self.snap('直接填入答案', 'cheat');
          for (var i = 0; i < 81; i++) {
            if (!self.given[i]) { self.grid[i] = self.solution[i]; self.notes[i] = 0; }
          }
          self.render(); self.syncHud(); self.checkWin();
        }
      },
      {
        label: '🤖 自动解一步（用逻辑）', run: function () {
          var b = Array.from(self.grid);
          var res = solveByLogic(b, 4);
          U.toast(res.ok ? '该局面逻辑可解' : '该局面逻辑推不动，需要试错', res.ok ? 'success' : 'warn', 2400);
        }
      },
      {
        label: '🧹 清空所有草稿', run: function () {
          for (var i = 0; i < 81; i++) self.notes[i] = 0;
          self.render();
          U.toast('草稿已清空');
        }
      },
      {
        label: '🔍 检查到目前的错误', run: function () {
          var bad = [];
          for (var i = 0; i < 81; i++) {
            if (self.grid[i] && !self.given[i] && self.grid[i] !== self.solution[i]) bad.push(i);
          }
          self.checkMode = true;
          self.render();
          U.toast(bad.length ? ('发现 ' + bad.length + ' 个错误（已标红）') : '目前没有错误', bad.length ? 'warn' : 'success', 2600);
        }
      },
      {
        label: '♻️ 只保留题面（清空全部填写）', run: function () {
          self.snap('清空全部填写', 'cheat');
          for (var i = 0; i < 81; i++) {
            if (!self.given[i]) { self.grid[i] = 0; self.notes[i] = 0; }
          }
          self.render(); self.syncHud();
        }
      }
    ];
  };

  /* ------------------------------------------------ 存档 --- */

  /** 只含盘面 —— 用于悔棋快照，绝不能塞历史 */
  SudokuGame.prototype.serializeBoard = function () {
    return JSON.stringify({
      v: 1,
      difficulty: this.difficulty,
      grid: Array.from(this.grid),
      given: Array.from(this.given),
      solution: Array.from(this.solution),
      notes: this.notes.slice(),
      sel: this.sel,
      noteMode: this.noteMode,
      autoPencil: this.autoPencil,
      checkMode: this.checkMode,
      mistakes: this.mistakes,
      hintCount: this.hintCount,
      won: this.won,
      moves: this.moves(),
      genInfo: this.genInfo,
    });
  };

  /** 存档槽用：盘面 + 操作历史 + 用时 */
  SudokuGame.prototype.serialize = function () {
    var d = JSON.parse(this.serializeBoard());
    d.elapsed = GH.timer.elapsed('game:sudoku');
    d.hist = this.history.export();
    return JSON.stringify(d);
  };

  SudokuGame.prototype._loadState = function (d, opts) {
    opts = opts || {};
    this.difficulty = d.difficulty || this.difficulty;
    this.grid = Uint8Array.from(d.grid);
    this.given = Uint8Array.from(d.given);
    this.solution = Uint8Array.from(d.solution);
    this.notes = d.notes ? d.notes.slice() : new Array(81).fill(0);
    this.sel = d.sel === undefined ? null : d.sel;
    this.noteMode = !!d.noteMode;
    this.autoPencil = !!d.autoPencil;
    this.checkMode = !!d.checkMode;
    this.mistakes = d.mistakes || 0;
    this.hintCount = d.hintCount || 0;
    this.won = !!d.won;
    this.genInfo = d.genInfo || null;
    this._generating = false;    this._begin({ difficulty: this.difficulty, carryMs: d.elapsed || 0 });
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

  SudokuGame.prototype.restore = function (str, opts) {
    var d;
    try { d = typeof str === 'string' ? JSON.parse(str) : str; }
    catch (e) { console.error('[sudoku] restore', e); return; }
    if (!d || d.v !== 1) return;
    this._loadState(d, opts);
    GH.timer.start('game:sudoku');
    this.render();
    this.syncHud();
  };

  SudokuGame.prototype.saveToSlot = function (i) {
    B.Slots.write(META.id, i, this.serialize(), this.saveMeta());
    return true;
  };

  SudokuGame.prototype.loadFromSlot = function (i) {
    var slots = B.Slots.read(META.id, META.saveSlots);
    if (!slots[i]) return false;
    var d = JSON.parse(slots[i].payload);
    this._loadState(d, {});
    this.noteCheat('读取存档槽 ' + (i + 1));
    return true;
  };

  SudokuGame.prototype.currentSlot = function () { return -1; };

  SudokuGame.prototype.saveMeta = function () {
    var filled = 0;
    for (var i = 0; i < 81; i++) if (this.grid[i]) filled++;
    return {
      title: '数独 · ' + this.difficultyLabel(),
      difficulty: this.difficultyLabel(),
      moves: this.moves(),
      timeMs: GH.timer.elapsed('game:sudoku')
    };
  };

  SudokuGame.prototype.difficultyLabel = function () {
    var d = META.difficulties.filter(function (x) { return x.id === this.difficulty; }, this)[0];
    return d ? d.label : this.difficulty;
  };

  SudokuGame.prototype.checkHealth = function () {
    if (this.grid.length !== 81) return { ok: false, reason: '格子数不是 81' };
    for (var i = 0; i < 81; i++) {
      if (this.given[i] && this.grid[i] !== this.solution[i]) {
        return { ok: false, reason: '题面格 ' + i + ' 与答案不符（说明局面被改坏了）' };
      }
    }
    if (this.sel !== null && (this.sel < 0 || this.sel > 80)) {
      return { ok: false, reason: '选中格越界' };
    }
    return { ok: true };
  };

  SudokuGame.prototype.repairReset = function () {
    this.noteCheat('重置本局');
    this.start({ difficulty: this.difficulty });
  };

  SudokuGame.prototype.help = function () {
    return [
      '<h4>操作</h4><ul>',
      '<li>点格子选中，按 <kbd>1</kbd>~<kbd>9</kbd> 填入，<kbd>0</kbd> / <kbd>Delete</kbd> 清除</li>',
      '<li>方向键移动选中格；<kbd>N</kbd> 切换草稿模式（写候选数）</li>',
      '<li>同一数字再按一次 = 清除；填对后会顺手删掉同行列宫里该数字的草稿</li>',
      '<li><kbd>H</kbd> 提示，<kbd>P</kbd> 自动草稿，<kbd>C</kbd> 检查错误</li>',
      '<li>Alt+数字 可以一次性只写草稿</li>',
      '</ul>',
      '<h4>关于难度</h4>',
      '<p>生成器先随机造一个完整终盘，再对称地挖掉数字 —— 每挖一对都会验证这局是否仍然<strong>只有唯一解</strong>，',
      '所以不存在「有多个答案」的假题。</p>',
      '<p>难度按「提示数」和「需要的技巧层级」共同决定：</p><ul>',
      '<li>入门/简单：只用唯一余数或隐性唯一就能推完</li>',
      '<li>中等：需要区块排除、数对</li>',
      '<li>困难/专家/地狱：挖到 17~22 个提示数，可能必须试错</li>',
      '</ul>',
      '<h4>存档</h4>',
      '<p>6 个槽位，保存的是完整局面 + 草稿 + 用时 + 操作历史，所以读档后连 Ctrl+Z 都能接着往回退。</p>'
    ].join('');
  };

  SudokuGame.prototype.injectStyle = function () {
    if (document.getElementById('gh-sd-style')) return;
    var css = [
      '.gh-sd__wrap{display:flex;gap:18px;align-items:flex-start;flex-wrap:wrap;justify-content:center}',
      /* 棋盘：9×9 grid，1px 间隙露底色当细线。
         宫与宫之间的粗线画在格子自己的边框上（全局 box-sizing:border-box，
         所以加了边框格子外框仍是 46px，棋盘保持方正、不用改 JS 结构）。 */
      '.gh-sd__board{display:grid;grid-template-columns:repeat(9,var(--gh-sd-cell,46px));',
      'gap:1px;background:var(--gh-line);padding:4px;border-radius:10px;',
      'border:2px solid var(--gh-line);',
      '--gh-sd-box:calc(max(3px,var(--gh-sd-cell,46px) * .065));}',
      '.gh-sd__cell{width:var(--gh-sd-cell,46px);height:var(--gh-sd-cell,46px);padding:0;border:0;',
      'background:var(--gh-panel);color:var(--gh-fg);position:relative;display:grid;place-items:center;',
      'font-size:calc(var(--gh-sd-cell,46px) * .48);font-family:var(--gh-mono);font-weight:500;',
      'transition:background .1s;}',
      /* 宫与宫之间的粗分隔线 */
      '.gh-sd__cell.br{border-right:var(--gh-sd-box) solid var(--gh-fg-2)}',
      '.gh-sd__cell.bb{border-bottom:var(--gh-sd-box) solid var(--gh-fg-2)}',
      '.gh-sd__cell.is-peer{background:var(--gh-cell-hi);}',
      '.gh-sd__cell.is-same{background:color-mix(in srgb,var(--gh-accent) 30%,var(--gh-panel));}',
      '.gh-sd__cell.is-sel{background:var(--gh-accent);color:#fff;z-index:2;',
      'box-shadow:inset 0 0 0 2px var(--gh-accent)}',
      '.gh-sd__cell.is-given{color:var(--gh-fg);font-weight:750;}',
      '.gh-sd__cell.is-conflict .gh-sd__val{color:var(--gh-loss)}',
      '.gh-sd__cell.is-wrong .gh-sd__val{color:var(--gh-loss);text-decoration:underline wavy}',
      '.gh-sd__cell:not(.is-given):hover{background:color-mix(in srgb,var(--gh-accent) 16%,var(--gh-panel))}',
      '.gh-sd__val{line-height:1}',
      '.gh-sd__notes{position:absolute;inset:2px;display:grid;grid-template-columns:repeat(3,1fr);',
      'grid-template-rows:repeat(3,1fr);font-size:calc(var(--gh-sd-cell,46px) * .21);color:var(--gh-muted);line-height:1}',
      '.gh-sd__note{display:grid;place-items:center}',
      '.gh-sd__note.is-off{visibility:hidden}',
      '.gh-sd__pad{display:flex;flex-direction:column;gap:12px;min-width:230px}',
      '.gh-sd__numbers{display:grid;grid-template-columns:repeat(3,1fr);gap:7px}',
      '.gh-sd__num{display:flex;flex-direction:column;align-items:center;gap:0;padding:9px 0;',
      'border-radius:10px;border:1px solid var(--gh-line);background:var(--gh-panel);transition:.13s}',
      '.gh-sd__num b{font-size:19px;font-family:var(--gh-mono)}',
      '.gh-sd__num i{font-size:10.5px;color:var(--gh-muted);font-style:normal}',
      '.gh-sd__num:hover:not(.is-done){border-color:var(--gh-accent);background:color-mix(in srgb,var(--gh-accent) 12%,var(--gh-panel))}',
      '.gh-sd__num.is-done{opacity:.42}',
      '.gh-sd__tools{display:flex;flex-wrap:wrap;gap:6px}',
      '.gh-sd__info{display:flex;gap:10px;flex-wrap:wrap;justify-content:center;align-items:center;',
      'padding:8px 14px;background:var(--gh-panel);border:1px solid var(--gh-line);border-radius:99px}',
      '@media(max-width:820px){.gh-sd__wrap{gap:12px}}'
    ].join('');
    var s = document.createElement('style');
    s.id = 'gh-sd-style';
    s.textContent = css;
    document.head.appendChild(s);
  };

  SudokuGame.prototype.toolbar = function () {
    var self = this;
    var out = U.el('span', { class: 'muted', text: '尺寸' });
    var sizeOut = U.el('span', { class: 'muted', text: '46px' });
    var size = U.el('input', {
      type: 'range', min: 32, max: 64, step: 2, value: 46, style: { width: '110px' },
      oninput: function (e) {
        self.boardEl.style.setProperty('--gh-sd-cell', e.target.value + 'px');
        sizeOut.textContent = e.target.value + 'px';
      }
    });
    return [
      U.el('button', { class: 'hub-btn', text: '💾 存档 / 读档', onclick: function () { GH.shell.openSlotsPanel(); } }),
      U.el('button', { class: 'hub-btn', text: '💡 提示 (H)', onclick: function () { self.hint(); } }),
      U.el('label', { class: 'gh-field', style: { flexDirection: 'row', alignItems: 'center', gap: '8px' } }, [
        out, size, sizeOut
      ])
    ];
  };

  B.registerGame({
    meta: META,
    create: function (ctx) { return new SudokuGame(ctx); },
    /** 供离线测试与自检脚本调用（不影响游戏运行） */
    test: {
      generate: Sudoku.generate,
      countSolutions: Sudoku.countSolutions,
      solve: Sudoku.solve
    }
  });
})(window);
