/* ============================================================================
 * noguess.js —— 扫雷「无死亡二选一」生成器
 *
 * 目标：生成一块从第一次点开开始，**每一步都存在纯逻辑可解的格子**的棋盘，
 *      永远不需要靠运气蒙。
 *
 * 做法：
 *   1. 随机布雷（避开首点 3×3 安全区）
 *   2. 用「人类式推理模拟器」从首点开始推演整局
 *   3. 推演过程如果卡住（出现无法确定的前沿格子）→ 判定为需要猜 → 重来
 *   4. 通过后还可以按「需要的高级技巧层数 / 逻辑步数」来标定难度
 *
 * 推理器覆盖的技巧（由弱到强，全部是确定性推理）：
 *   T1 单格计数       某数字周围剩余未开格数 == 剩余雷数 → 全是雷；== 0 → 全安全
 *   T2 约束组消减     两个约束 A⊂B，且雷数差可确定 → 推出差值集合的属性
 *   T3 全局剩余雷数   所有前沿约束合并后，剩余雷数 == 未开格数 → 全是雷
 *   T4 概率边界       对每个未知格取各约束的下界/上界，下界=1 或 上界=0 时确定
 *                     （纯逻辑上属于"必然"，不是猜）
 *
 * 若 T1~T4 推完全图仍卡住，则认为该局面存在二选一，重新生成。
 * ==========================================================================*/
(function (global) {
  'use strict';
  var GH = (global.GameHub = global.GameHub || {});
  var NoGuess = {};

  var NEI8 = [[-1,-1],[0,-1],[1,-1],[-1,0],[1,0],[-1,1],[0,1],[1,1]];

  function idx(x, y, w) { return y * w + x; }

  function neighbors(x, y, w, h) {
    var out = [];
    for (var i = 0; i < 8; i++) {
      var nx = x + NEI8[i][0], ny = y + NEI8[i][1];
      if (nx >= 0 && ny >= 0 && nx < w && ny < h) out.push(nx + ny * w);
    }
    return out;
  }

  /** 预计算邻域表，避免重复计算 */
  function buildNeighborTable(w, h) {
    var table = new Array(w * h);
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        table[idx(x, y, w)] = neighbors(x, y, w, h);
      }
    }
    return table;
  }

  /* ================================================== 推理模拟器 === */

  /**
   * 从 startCell 开始，模拟一个完美玩家用确定性推理能否推完全图。
   * @param {Uint8Array} mines  1 = 有雷
   * @param {number} w,h
   * @param {number} start     首点索引（该点必须无雷）
   * @returns {{solved:boolean, opened:number, needed:number, maxTier:number, stuckAt:number}}
   */
  NoGuess.simulate = function (mines, w, h, start, opts) {
    opts = opts || {};
    var total = w * h;
    var nb = buildNeighborTable(w, h);

    // 预先算好每个格子的数字
    var nums = new Uint8Array(total);
    for (var i = 0; i < total; i++) {
      if (mines[i]) { nums[i] = 0; continue; }
      var c = 0, list = nb[i];
      for (var k = 0; k < list.length; k++) if (mines[list[k]]) c++;
      nums[i] = c;
    }

    var state = new Uint8Array(total);   // 0 未知 1 已开 2 已插旗
    var mineCount = 0;
    for (var m = 0; m < total; m++) if (mines[m]) mineCount++;

    var openedCount = 0;
    var steps = 0;
    var maxTier = 0;

    function openFlood(startIdx) {
      var stack = [startIdx];
      while (stack.length) {
        var c = stack.pop();
        if (state[c] !== 0) continue;
        state[c] = 1;
        openedCount++;
        if (nums[c] === 0) {
          var l = nb[c];
          for (var z = 0; z < l.length; z++) {
            if (state[l[z]] === 0 && !mines[l[z]]) stack.push(l[z]);
          }
        }
      }
    }

    // 首点必开，且 3×3 区域因 flood 会连带展开
    if (mines[start]) return { solved: false, opened: 0, needed: total, maxTier: 0, stuckAt: start, invalid: true };
    openFlood(start);
    var flags = 0;

    var maxIter = total * 4 + 200;

    while (openedCount + flags < total && steps < maxIter) {
      steps++;

      // ---------- 构造前沿约束 ----------
      // 约束 = { cells:[未知格索引], n: 剩余雷数 }
      var constraints = [];
      var frontier = new Set();
      var seen = new Set();
      for (var p = 0; p < total; p++) {
        if (state[p] !== 1 || nums[p] === 0) continue;
        var unknown = [], f = 0;
        var ls = nb[p];
        for (var q = 0; q < ls.length; q++) {
          var t = ls[q];
          if (state[t] === 2) f++;
          else if (state[t] === 0) unknown.push(t);
        }
        if (!unknown.length) continue;
        var rem = nums[p] - f;
        var key = unknown.join(',') + '|' + rem;
        if (seen.has(key)) continue;
        seen.add(key);
        constraints.push({ cells: unknown, n: rem });
        for (var u = 0; u < unknown.length; u++) frontier.add(unknown[u]);
      }

      if (!frontier.size) break;

      var assignments = [];   // {cell, type:'mine'|'safe', tier}

      // ---------- T1：单格计数 ----------
      constraints.forEach(function (c) {
        if (c.n === 0) {
          c.cells.forEach(function (cell) { assignments.push({ cell: cell, type: 'safe', tier: 1 }); });
        } else if (c.n === c.cells.length) {
          c.cells.forEach(function (cell) { assignments.push({ cell: cell, type: 'mine', tier: 1 }); });
        }
      });

      // ---------- T2：子集消减 ----------
      if (!assignments.length) {
        for (var a = 0; a < constraints.length; a++) {
          var A = constraints[a];
          var setA = new Set(A.cells);
          for (var b = 0; b < constraints.length; b++) {
            if (a === b) continue;
            var Bf = constraints[b];
            if (Bf.cells.length <= A.cells.length) continue;
            // A ⊆ B ?
            var sub = true;
            for (var c1 = 0; c1 < A.cells.length; c1++) {
              if (!Bf.cells.includes(A.cells[c1])) { sub = false; break; }
            }
            if (!sub) continue;
            var diff = Bf.cells.filter(function (c) { return !setA.has(c); });
            var dn = Bf.n - A.n;
            if (dn === 0) {
              diff.forEach(function (cell) { assignments.push({ cell: cell, type: 'safe', tier: 2 }); });
            } else if (dn === diff.length) {
              diff.forEach(function (cell) { assignments.push({ cell: cell, type: 'mine', tier: 2 }); });
            }
            if (assignments.length) break;
          }
          if (assignments.length) break;
        }
      }

      // ---------- T4：概率边界（必然性，非猜测） ----------
      if (!assignments.length) {
        var lo = {}, hi = {};
        frontier.forEach(function (cell) { lo[cell] = 0; hi[cell] = Infinity; });
        constraints.forEach(function (c) {
          var len = c.cells.length, n = c.n;
          // 每格的下界：假设其它格全是雷，本格至少是雷
          c.cells.forEach(function (cell) {
            lo[cell] = Math.max(lo[cell], n - (len - 1));
            hi[cell] = Math.min(hi[cell], n);
          });
        });
        frontier.forEach(function (cell) {
          if (lo[cell] >= 1) assignments.push({ cell: cell, type: 'mine', tier: 4 });
          else if (hi[cell] <= 0) assignments.push({ cell: cell, type: 'safe', tier: 4 });
        });
      }

      // ---------- T3：全局剩余雷数 ----------
      if (!assignments.length) {
        var union = [];
        var umax = 0;
        frontier.forEach(function (cell) {
          union.push(cell);
          var m = 0;
          constraints.forEach(function (c) {
            if (c.cells.indexOf(cell) >= 0) m = Math.max(m, c.n);
          });
          umax += m;
        });
        var flagsLeft = mineCount - flags;
        // 若所有约束合并后，某格在"最强约束"下必然为雷
        union.forEach(function (cell) {
          var m = 0;
          constraints.forEach(function (c) {
            if (c.cells.indexOf(cell) >= 0) m = Math.max(m, c.n);
          });
          if (m >= union.length && flagsLeft >= union.length) {
            assignments.push({ cell: cell, type: 'mine', tier: 3 });
          }
        });
      }

      if (!assignments.length) {
        // 卡住了 —— 存在无法纯逻辑确定的前沿格
        return {
          solved: false, opened: openedCount, needed: total,
          maxTier: maxTier, stuckAt: frontier.size, steps: steps
        };
      }

      // 去重后应用
      var applied = new Set();
      var progressed = false;
      // 先插旗再开格，避免同批次里先开格拿不到旗数信息
      assignments.sort(function (x, y) { return (x.type === 'mine' ? 0 : 1) - (y.type === 'mine' ? 0 : 1); });
      assignments.forEach(function (as) {
        if (applied.has(as.cell)) return;
        applied.add(as.cell);
        if (as.type === 'mine') {
          if (state[as.cell] === 0) { state[as.cell] = 2; flags++; progressed = true; }
          if (as.tier > maxTier) maxTier = as.tier;
        } else {
          if (state[as.cell] === 0) { openFlood(as.cell); progressed = true; }
          if (as.tier > maxTier) maxTier = as.tier;
        }
      });

      if (!progressed) {
        return {
          solved: false, opened: openedCount, needed: total,
          maxTier: maxTier, stuckAt: frontier.size, steps: steps
        };
      }
    }

    // 所有非雷格都开完了 = 逻辑通关（不需要给所有雷插旗）
    var safeTotal = total - mineCount;
    var solved = openedCount >= safeTotal;

    return {
      solved: solved,
      opened: openedCount,
      safeTotal: safeTotal,
      needed: total,
      maxTier: maxTier,
      steps: steps,
      stuckAt: 0
    };
  };

  /* ==================================================== 生成器 === */

  /**
   * 生成一块无猜棋盘。
   * @param {Object} cfg
   *   w,h,mines        尺寸与雷数
   *   startIndex       首点索引（null 则用中心）
   *   minTier          要求使用的最高技巧层级（1..4），越高越难
   *   minSteps         要求的最少逻辑步数
   *   maxTries         最大尝试次数
   *   allowFallback    true 时若始终找不到无猜局，返回最接近的一块并标记 fallback
   * @returns {{mines:Uint8Array, info:Object}}
   */
  NoGuess.generate = function (cfg) {
    var w = cfg.w, h = cfg.h, mineCount = cfg.mines;
    var total = w * h;
    var start = cfg.startIndex === null || cfg.startIndex === undefined
      ? idx(Math.floor(w / 2), Math.floor(h / 2), w)
      : cfg.startIndex;
    var maxTries = cfg.maxTries || 800;
    var minTier = cfg.minTier || 1;
    var minSteps = cfg.minSteps || 1;

    var bestFallback = null;

    for (var t = 0; t < maxTries; t++) {
      var mines = randomMines(w, h, mineCount, start);
      var res = NoGuess.simulate(mines, w, h, start);

      if (res.solved && res.maxTier >= minTier && res.steps >= minSteps) {
        return {
          mines: mines,
          info: {
            noGuess: true, tries: t + 1, tier: res.maxTier,
            steps: res.steps, opened: res.opened
          }
        };
      }

      // 记录"最接近成功"的一块作为兜底
      var anti = res.opened || 0;
      if (!bestFallback || anti > bestFallback.res.opened) {
        bestFallback = { mines: mines, res: res };
      }
    }

    if (cfg.allowFallback !== false && bestFallback) {
      return {
        mines: bestFallback.mines,
        info: {
          noGuess: false, tries: maxTries, tier: bestFallback.res.maxTier,
          steps: bestFallback.res.steps, opened: bestFallback.res.opened,
          fallback: true
        }
      };
    }
    return { mines: null, info: { noGuess: false, failed: true, tries: maxTries } };
  };

  /** 随机布雷，保证 start 及其 8 邻域无雷 */
  function randomMines(w, h, mineCount, start) {
    var total = w * h;
    var mines = new Uint8Array(total);
    var safeZone = new Set(NoGuess.safeZone(start, w, h));
    var pool = [];
    for (var i = 0; i < total; i++) {
      if (!safeZone.has(i)) pool.push(i);
    }
    if (pool.length < mineCount) {
      throw new Error('雷数超过可用格数（首点安全区太大）');
    }
    // Fisher-Yates 部分洗牌
    for (var k = 0; k < mineCount; k++) {
      var j = k + Math.floor(Math.random() * (pool.length - k));
      var tmp = pool[k]; pool[k] = pool[j]; pool[j] = tmp;
      mines[pool[k]] = 1;
    }
    return mines;
  }

  NoGuess.safeZone = function (start, w, h) {
    if (start === null || start === undefined) return [];
    var y = Math.floor(start / w), x = start % w;
    var out = [];
    for (var dy = -1; dy <= 1; dy++) {
      for (var dx = -1; dx <= 1; dx++) {
        var nx = x + dx, ny = y + dy;
        if (nx >= 0 && ny >= 0 && nx < w && ny < h) out.push(nx + ny * w);
      }
    }
    return out;
  };

  /**
   * 把棋盘变成人类可读的字符串（调试 / 存档校验用）
   */
  NoGuess.toText = function (mines, w, h, state) {
    var lines = [];
    for (var y = 0; y < h; y++) {
      var row = '';
      for (var x = 0; x < w; x++) {
        var i = idx(x, y, w);
        if (mines[i]) row += '*';
        else {
          var c = 0;
          var l = neighbors(x, y, w, h);
          for (var k = 0; k < l.length; k++) if (mines[l[k]]) c++;
          row += c === 0 ? '.' : String(c);
        }
      }
      lines.push(row);
    }
    return lines.join('\n');
  };

  /** 校验一块棋盘是否满足尺寸/雷数约束 */
  NoGuess.validate = function (mines, w, h, mineCount) {
    if (!mines || mines.length !== w * h) return { ok: false, reason: '尺寸不符' };
    var n = 0;
    for (var i = 0; i < mines.length; i++) if (mines[i]) n++;
    if (n !== mineCount) return { ok: false, reason: '雷数不符：期望 ' + mineCount + '，实际 ' + n };
    return { ok: true };
  };

  GH.noguess = NoGuess;
})(window);
