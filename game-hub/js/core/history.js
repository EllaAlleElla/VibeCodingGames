/* ============================================================================
 * history.js —— 悔棋 / 重做 / 时间旅行 / BUG 修复引擎
 *
 * 三层结构：
 *   普通层  undo/redo 栈，长度有限（默认 400），供 Ctrl+Z / Ctrl+Y。
 *   深潜层  「时间机器」，每个关键节点都留快照，无上限（内存有软上限），
 *           可以跳回任意一步，包括回到输掉之前 —— 这就是作弊级悔棋。
 *   修复层  发现状态错乱时，按 check -> rollback -> solver 顺序尝试自救。
 *
 * 快照策略：state 由游戏提供 serialize()/restore()，快照存序列化字符串，
 * 紧凑、可去重、可持久化到存档里。
 * ==========================================================================*/
(function (global) {
  'use strict';
  var GH = (global.GameHub = global.GameHub || {});
  var U = GH.util;

  var DEEP_LIMIT = 4000;      // 深潜层软上限，超出后从头部丢弃（仍远大于正常一局）

  function Stack(opts) {
    this.opts = opts || {};
    this.limit = this.opts.limit || 400;
    this.entries = [];       // {state, ts, label, moves, meta, tag}
    this.pointer = -1;       // 当前所处的位置
    this.deepLimit = this.opts.deepLimit || DEEP_LIMIT;
    this.onChange = null;
    this.truncated = 0;      // 被丢弃的头部条数（用于显示"已裁剪 N 步"）
  }

  Stack.prototype = {
    constructor: Stack,

    /** 压入一个新状态（会截断当前位置之后的重做分支） */
    push: function (state, info) {
      info = info || {};
      var entry = {
        state: state,
        ts: Date.now(),
        label: info.label || '',
        moves: info.moves === undefined ? null : info.moves,
        meta: info.meta || null,
        tag: info.tag || 'move',
        seq: (this.entries.length ? this.entries[this.entries.length - 1].seq : 0) + 1
      };

      /* 截断 redo 分支 —— 必须放在去重之前。
         撤销之后再做新动作，说明玩家放弃了原来那条重做分支，
         这时即使新状态碰巧和当前条目相同，也要把后面丢掉。
         （放在去重之后的话，那条陈旧的重做分支会残留下来，
          之后按 Ctrl+Y 会跳到一个跟当前局面无关的状态。） */
      if (this.pointer < this.entries.length - 1) {
        this.entries = this.entries.slice(0, this.pointer + 1);
      }

      // 去重：与当前状态完全相同则忽略（避免无效步占位）。
      //
      // 这里只允许「结果类」标签改写当前条目 —— 比如最后一步把局面标记成
      // "通关" / "失败"。普通操作标签不能改写，原因：
      // 每次操作都是先 snap() 再改盘面，第一次操作时盘面还没变，快照和
      // 初始局面完全相同，于是会走进这个分支、把"开局"那条改写成"旋转 (1,1)"，
      // 历史列表的第一条就永远显示成第一次操作了。
      if (this.pointer >= 0 && this.entries[this.pointer] &&
        this.entries[this.pointer].state === state) {
        var OUTCOME_TAGS = { win: 1, loss: 1, cheat: 1, repair: 1 };
        if (info.tag && OUTCOME_TAGS[info.tag]) {
          if (info.label) this.entries[this.pointer].label = info.label;
          this.entries[this.pointer].tag = info.tag;
        }
        return this;
      }

      this.entries.push(entry);

      // 普通层裁剪
      if (this.entries.length > this.limit) {
        var drop = this.entries.length - this.limit;
        // 但深潜层要保住，所以改存到 deep 数组
        this._deep = this._deep || [];
        for (var i = 0; i < drop; i++) this._deep.push(this.entries[i]);
        this.entries = this.entries.slice(drop);
        this.truncated += drop;
        if (this._deep.length > this.deepLimit) {
          this._deep = this._deep.slice(this._deep.length - this.deepLimit);
        }
      }

      this.pointer = this.entries.length - 1;
      this._emit();
      return this;
    },

    canUndo: function () { return this.pointer > 0 || (this._deep && this._deep.length > 0); },
    canRedo: function () { return this.pointer >= 0 && this.pointer < this.entries.length - 1; },

    /** 当前状态 */
    current: function () {
      return this.pointer >= 0 ? this.entries[this.pointer] : null;
    },

    /** 当前状态字符串 */
    currentState: function () {
      var c = this.current();
      return c ? c.state : null;
    },

    /** 回退 n 步，返回要恢复的状态字符串；不能回退时返回 null */
    undo: function (n) {
      n = n || 1;
      var target = this.pointer - n;
      if (target < 0) {
        // 尝试从深潜层补回
        if (!this._reshuffle(target)) return null;
        target = this.pointer - n;
        if (target < 0) return null;
      }
      this.pointer = target;
      this._emit();
      return this.entries[this.pointer].state;
    },

    redo: function (n) {
      n = n || 1;
      var target = this.pointer + n;
      if (target > this.entries.length - 1) return null;
      this.pointer = target;
      this._emit();
      return this.entries[this.pointer].state;
    },

    /**
     * 时间旅行：跳到绝对序号。
     * 序号空间 = 被裁剪的 truncated 条数 + 当前 entries 下标。
     */
    jumpTo: function (absIndex) {
      var target = absIndex - this.truncated;
      var missed = 0;
      while (target < 0) {
        if (!this._reshuffle(target)) return null;
        target = absIndex - this.truncated;
        if (missed++ > 50) return null;
      }
      if (target > this.entries.length - 1) target = this.entries.length - 1;
      this.pointer = target;
      this._emit();
      return this.entries[this.pointer].state;
    },

    /** 把深潜层的尾部移回主数组，使 target 下标可用 */
    _reshuffle: function (target) {
      if (!this._deep || !this._deep.length) return false;
      var need = -target;
      var take = Math.min(need + 50, this._deep.length);
      var moved = this._deep.slice(this._deep.length - take);
      this._deep = this._deep.slice(0, this._deep.length - take);
      this.entries = moved.concat(this.entries);
      this.pointer += moved.length;
      this.truncated -= moved.length;
      return true;
    },

    /** 时间轴列表（从旧到新），用于时间机器面板 */
    timeline: function () {
      var out = [];
      if (this._deep) {
        this._deep.forEach(function (e, i) {
          out.push({ index: i, entry: e, active: false, ghost: true });
        });
      }
      var base = this.truncated;
      var self = this;
      this.entries.forEach(function (e, i) {
        out.push({
          index: base + i, entry: e,
          active: i === self.pointer, ghost: false
        });
      });
      return out;
    },

    length: function () { return this.truncated + this.entries.length; },

    /** 回到最早 */
    toStart: function () {
      while (this._reshuffle(-1)) { /* 拉到不能拉 */ }
      if (!this.entries.length) return null;
      this.pointer = 0;
      this._emit();
      return this.entries[0].state;
    },

    reset: function (initialState, info) {
      this.entries = [];
      this._deep = [];
      this.pointer = -1;
      this.truncated = 0;
      if (initialState !== undefined && initialState !== null) {
        this.push(initialState, Object.assign({ tag: 'init', label: '开局' }, info || {}));
      }
      this._emit();
      return this;
    },

    /** 修改当前条目的标签（例如把最后一步标记为"失败"） */
    relabelCurrent: function (label, tag) {
      var c = this.current();
      if (!c) return;
      if (label) c.label = label;
      if (tag) c.tag = tag;
      this._emit();
    },

    /** 导出全部历史（用于存档） */
    export: function () {
      return {
        entries: this.entries,
        deepTail: (this._deep || []).slice(-200),
        pointer: this.pointer,
        truncated: this.truncated
      };
    },

    import: function (obj) {
      if (!obj) return this;
      this.entries = obj.entries || [];
      this._deep = obj.deepTail || [];
      this.pointer = typeof obj.pointer === 'number' ? obj.pointer : this.entries.length - 1;
      this.truncated = obj.truncated || 0;
      this._emit();
      return this;
    },

    _emit: function () {
      if (this.onChange) {
        try { this.onChange(this); } catch (e) { console.error('[history]', e); }
      }
    }
  };

  /* ======================================================== 管理器 === */

  var History = {
    Stack: Stack,
    _stacks: {},

    /**
     * 为某个游戏创建一个历史栈
     * opts: { limit, deepLimit, onChange }
     */
    create: function (gameId, opts) {
      var s = new Stack(opts);
      History._stacks[gameId] = s;
      return s;
    },

    get: function (gameId) { return History._stacks[gameId] || null; },

    destroy: function (gameId) { delete History._stacks[gameId]; },

    /* ------------------------------------------------ BUG 修复流程 --- */

    /**
     * 尝试修复当前对局。
     * @param {Object} game  游戏模块（需实现可选方法）
     * @returns {{ok:boolean, action:string, message:string}}
     */
    repair: function (game, ctx) {
      var id = game && game.meta ? game.meta.id : 'unknown';
      var stack = History._stacks[id];
      var report = { ok: false, action: 'none', message: '', steps: [] };

      function step(action, ok, message) {
        report.steps.push({ action: action, ok: !!ok, message: message });
        if (ok) { report.ok = true; report.action = action; report.message = message; }
      }

      // 1) 自检：让游戏自己报告状态是否健康
      if (typeof game.checkHealth === 'function') {
        var health;
        try { health = game.checkHealth(); }
        catch (e) { health = { ok: false, reason: 'checkHealth 抛出异常：' + e.message }; }
        step('check', health && health.ok, health && health.ok
          ? '自检通过' : ('自检发现问题：' + ((health && health.reason) || '未知')));
        if (health && health.ok) {
          return report;   // 没病不吃药
        }
        if (health && typeof health.fix === 'function') {
          try {
            var r = health.fix();
            step('selfFix', r !== false, '游戏自带修复流程已执行');
            if (r !== false) return report;
          } catch (e) {
            step('selfFix', false, '自修失败：' + e.message);
          }
        }
      }

      // 2) 回退一步：绝大多数逻辑错乱都是最后一步没清理干净
      if (stack && stack.canUndo() && typeof game.restore === 'function') {
        var prev = stack.current();
        var state = stack.undo(1);
        if (state !== null) {
          try {
            game.restore(state, { fromRepair: true, preserveHistory: true });
            step('rollback1', true, '已回退 1 步并重建状态' + (prev && prev.label ? '（撤销「' + prev.label + '」）' : ''));
            return report;
          } catch (e) {
            step('rollback1', false, '回退后重建失败：' + e.message);
          }
        }
      }

      // 3) 回退到更早的稳定点
      if (stack && stack.length && typeof game.restore === 'function') {
        var tl = stack.timeline();
        for (var i = tl.length - 2; i >= 0 && i > tl.length - 12; i--) {
          var st = stack.jumpTo(tl[i].index);
          if (st === null) continue;
          try {
            game.restore(st, { fromRepair: true, preserveHistory: true });
            var healthy = typeof game.checkHealth !== 'function' || (game.checkHealth() || {}).ok;
            if (healthy) {
              step('rollbackN', true, '已回退到第 ' + (tl[i].index + 1) + ' 步的稳定状态');
              return report;
            }
          } catch (e) { /* 继续往前找 */ }
        }
        step('rollbackN', false, '未找到可用的稳定状态');
      }

      // 4) 重置本局：保底方案，只重建棋盘不清空统计
      if (typeof game.repairReset === 'function') {
        try {
          game.repairReset(ctx);
          step('reset', true, '已重置本局棋盘（统计记录保留）');
          return report;
        } catch (e) {
          step('reset', false, '重置失败：' + e.message);
        }
      }

      report.message = report.steps.length
        ? '自动修复未能解决，建议重开本局。诊断：' +
          report.steps.map(function (s) { return s.action + (s.ok ? '✓' : '✗'); }).join(' → ')
        : '该游戏未提供修复接口';
      return report;
    }
  };

  GH.history = History;
})(window);
