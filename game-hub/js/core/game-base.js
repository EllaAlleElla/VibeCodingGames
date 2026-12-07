/* ============================================================================
 * game-base.js —— 游戏模块契约与公共基类
 *
 * 每个游戏模块最终导出成：
 *   GH.games.minesweeper = {
 *     meta: { id, name, icon, color, desc, difficulties:[], tracksMoves:true, ... },
 *     create(ctx) -> instance
 *   }
 *
 * instance 需要实现（除 init 外都可选）：
 *   init()                     创建 DOM，挂到 ctx.root
 *   onEnter() / onLeave()      进入/离开该游戏
 *   start(opts)                开新局（opts 含 difficulty / 自定义参数）
 *   serialize()  -> string     把当前局面变成字符串（快照 / 存档用）
 *   restore(str)               从字符串恢复局面
 *   checkHealth() -> {ok, reason, fix}
 *   repairReset(ctx)           保底修复：重开本局棋盘
 *   cheatActions() -> [{id,label,hint,run}]   作弊面板里的按钮
 *   toolbar() -> [DOM]         游戏自己的工具栏按钮
 *   keys() -> { 'KeyR': fn }   游戏自己的快捷键（小写 e.key 或 e.code）
 *   help() -> HTML             玩法说明
 *   destroy()                  清理
 *
 * ctx 提供：
 *   root        游戏内容容器
 *   hud         顶部状态栏容器（可往里塞自定义状态）
 *   api         见下方 Base.createApi 返回值
 * ==========================================================================*/
(function (global) {
  'use strict';
  var GH = (global.GameHub = global.GameHub || {});
  var U = GH.util;
  var Store = GH.store;
  var Timer = GH.timer;
  var History = GH.history;
  var Stats = GH.stats;

  var games = (GH.games = GH.games || {});

  /* ==================================================== 公共基类 === */

  function Base(meta, ctx) {
    this.meta = meta;
    this.ctx = ctx;
    this.root = ctx.root;
    this.hud = ctx.hud;
    this.api = ctx.api;
    this.history = History.create(meta.id, {
      limit: 500,
      onChange: function () { ctx.api.emit('history-changed'); }
    });
    this.startedAt = 0;
    this.sessionTimerId = 'game:' + meta.id;
    this._cheats = [];
    this._moves = 0;
    this._finished = false;
    this._dead = false;        // 本局已失败（允许悔棋复活）
    this._startedFlag = false;
  }

  Base.prototype = {
    constructor: Base,

    /* ---------------- 生命周期 ---------------- */

    _begin: function (opts) {
      opts = opts || {};
      this._finished = false;
      this._dead = false;
      this._moves = 0;
      this.startedAt = Date.now();
      this.difficulty = opts.difficulty || (this.meta.difficulties && this.meta.difficulties[0]
        ? (this.meta.difficulties[0].id || this.meta.difficulties[0].label) : 'standard');
      Timer.create(this.sessionTimerId, {
        label: this.meta.name,
        carryMs: opts.carryMs || 0
      });
      Timer.start(this.sessionTimerId);
      this._startedFlag = true;
    },

    /** 一局结束 */
    finish: function (result, extra) {
      if (this._finished) return null;
      this._finished = true;
      Timer.stop(this.sessionTimerId);
      var dur = Timer.elapsed(this.sessionTimerId);
      var rec = Store.addRecord({
        gameId: this.meta.id,
        gameName: this.meta.name,
        startedAt: this.startedAt,
        endedAt: Date.now(),
        durationMs: dur,
        result: result,
        difficulty: this.difficultyLabel ? this.difficultyLabel() : (this.difficulty || ''),
        moves: this.meta.tracksMoves === false ? 0 : this._moves,
        cheated: this._cheats.length > 0,
        cheatsUsed: this._cheats.slice(),
        extra: extra || {}
      });
      Stats.invalidate();
      this.api.emit('session-end', rec);
      this._dead = result === 'loss';
      return rec;
    },

    /** 撤销一次结束（作弊悔棋用）：把记录撤掉、计时恢复 */
    unfinish: function () {
      if (!this._finished) return false;
      var recs = Store.records();
      for (var i = recs.length - 1; i >= 0; i--) {
        if (recs[i].gameId === this.meta.id && recs[i].endedAt >= this.startedAt) {
          recs.splice(i, 1);
          break;
        }
      }
      Store.saveNow();
      Stats.invalidate();
      this._finished = false;
      this._dead = false;
      Timer.resume(this.sessionTimerId);
      this.noteCheat('撤销本局结果');
      return true;
    },

    /* ---------------- 快照 ---------------- */

    /** 记录一步：先写快照，再改盘面。返回 snapshot 字符串 */
    /**
     * 记录一步（在改动盘面之前调用）。
     *
     * 注意这里存的是 serializeBoard()，不含操作历史。
     * 历史里绝不能塞历史 —— 早期版本把 history.export() 放进 serialize()，
     * 而 snap() 又调 serialize()，于是每存一步快照体积就翻一倍：
     * 20 步时单次快照 7MB，50 步就爆内存，表现为「玩一会儿就卡死」。
     */
    snap: function (label, tag) {
      var s = this.serializeBoard ? this.serializeBoard() : null;
      if (s !== null && s !== undefined) {
        this.history.push(s, {
          label: label,
          tag: tag,
          moves: this._moves
        });
      }
      return s;
    },

    /** 统计一步 */
    move: function (n) {
      this._moves += (n === undefined ? 1 : n);
      this.api.emit('moves-changed', this._moves);
      return this._moves;
    },

    setMoves: function (n) {
      this._moves = n;
      this.api.emit('moves-changed', this._moves);
      return n;
    },

    moves: function () { return this._moves; },

    /* ---------------- 悔棋 ---------------- */

    /**
     * 把「当前真实盘面」同步进历史栈顶部。
     *
     * 为什么需要：各游戏都是「先 snap() 记录改动前的局面，再改盘面」，
     * 所以历史栈里最新的一条存的是**上一步之前**的样子，
     * 永远比真实盘面落后一步。直接 undo 会跳过一步、退过头。
     * 这里在撤销前先把真实盘面补记一条，指针语义就和盘面一致了。
     */
    syncHistory: function () {
      if (!this.serializeBoard || !this.history) return;
      var cur = this.serializeBoard();
      if (cur === null || cur === undefined) return;
      var top = this.history.current();
      if (!top || top.state !== cur) {
        this.history.push(cur, { label: '（当前）', tag: 'auto', moves: this._moves });
      }
    },

    undo: function () {
      if (!this.restore) { U.toast('该游戏暂不支持悔棋', 'warn'); return false; }
      this.syncHistory();
      var st = this.history.undo(1);
      if (st === null) { U.toast('已经到最开始了', 'warn', 1200); return false; }
      // preserveHistory：历史栈已经由 undo() 调好指针，restore 只管重建盘面，
      // 不能再动栈 —— 否则每悔一步栈就被清空一次。
      this.restore(st, { fromUndo: true, preserveHistory: true });
      return true;
    },

    redo: function () {
      if (!this.restore) return false;
      this.syncHistory();
      var st = this.history.redo(1);
      if (st === null) { U.toast('没有可重做的步骤', 'warn', 1200); return false; }
      this.restore(st, { fromRedo: true, preserveHistory: true });
      return true;
    },

    /* ---------------- 作弊 ---------------- */

    noteCheat: function (what) {
      this._cheats.push(what);
      this.api.emit('cheat-used', what);
      Store.save();
    },

    /** 子类覆盖：返回 [{id,label,hint,run}] */
    cheatActions: function () { return []; },

    /* ---------------- 存档槽 ---------------- */

    /** 子类可覆盖，返回额外的存档元信息 */
    saveMeta: function () {
      return {
        difficulty: this.difficultyLabel ? this.difficultyLabel() : this.difficulty,
        moves: this._moves,
        timeMs: Timer.elapsed(this.sessionTimerId)
      };
    },

    /* ---------------- 工具 ---------------- */

    /** 在 root 里放一块内容区的标准容器 */
    mkStage: function (cls) {
      var s = U.el('div', { class: 'gh-stage ' + (cls || '') });
      this.root.appendChild(s);
      this.stage = s;
      return s;
    },

    /** 更新 HUD 里一个自定义字段 */
    setStat: function (key, value) {
      var node = this.hud.querySelector('[data-stat="' + key + '"]');
      if (!node) {
        node = U.el('span', { class: 'gh-chip gh-chip--stat', dataset: { stat: key } }, [
          U.el('i', { class: 'gh-chip__k' }),
          U.el('b', { class: 'gh-chip__v' })
        ]);
        this.hud.appendChild(node);
      }
      node.querySelector('.gh-chip__k').textContent = key;
      node.querySelector('.gh-chip__v').textContent = value;
      return node;
    },

    /** 生成一个带标题的面板（数独草稿区之类） */
    mkPanel: function (title, attrs) {
      var body = U.el('div', { class: 'gh-panel__body' });
      var p = U.el('div', Object.assign({ class: 'gh-panel' }, attrs || {}), [
        title ? U.el('div', { class: 'gh-panel__title', text: title }) : null,
        body
      ]);
      p.body = body;
      return p;
    }
  };

  function meta0(b, key) { return b.meta[key]; }

  /* ==================================================== 存档槽工具 === */

  /**
   * 多槽位存档。游戏在 meta.saveSlots 里给出槽数。
   * 数据落在 Store.gameData(gameId).slots[]，与 HTML 文件解耦。
   */
  var Slots = {
    defaults: function (n) {
      var arr = [];
      for (var i = 0; i < n; i++) arr.push(null);
      return { slots: arr };
    },

    read: function (gameId, n) {
      var d = Store.gameData(gameId, Slots.defaults(n));
      if (!Array.isArray(d.slots)) d.slots = Slots.defaults(n).slots;
      while (d.slots.length < n) d.slots.push(null);
      return d.slots;
    },

    write: function (gameId, index, payload, meta) {
      var d = Store.gameData(gameId, Slots.defaults(index + 1));
      while (d.slots.length <= index) d.slots.push(null);
      d.slots[index] = {
        savedAt: Date.now(),
        payload: payload,
        meta: meta || {}
      };
      Store.saveWithBackup();
      return d.slots[index];
    },

    clear: function (gameId, index) {
      var d = Store.gameData(gameId, Slots.defaults(index + 1));
      if (d.slots[index]) d.slots[index] = null;
      Store.saveNow();
    },

    /** 渲染一个标准存档面板。onSave(i) / onLoad(i) / onClear(i) 由游戏提供 */
    renderPanel: function (opts) {
      var slots = Slots.read(opts.gameId, opts.count);
      var grid = U.el('div', { class: 'gh-slots' });
      for (var i = 0; i < opts.count; i++) {
        (function (idx) {
          var s = slots[idx];
          var item = U.el('div', {
            class: 'gh-slot ' + (s ? 'is-filled' : 'is-empty') +
              (opts.currentIndex === idx ? ' is-current' : '')
          }, [
            U.el('div', { class: 'gh-slot__no', text: '槽 ' + (idx + 1) }),
            U.el('div', { class: 'gh-slot__body' }, [
              U.el('div', { class: 'gh-slot__main', text: s ? (s.meta.title || '存档') : '空槽位' }),
              U.el('div', {
                class: 'gh-slot__sub muted',
                text: s ? (U.fmtDateTime(s.savedAt) + (s.meta.difficulty ? ' · ' + s.meta.difficulty : '') +
                  (s.meta.moves !== undefined ? ' · ' + s.meta.moves + ' 步' : '')) : '点击保存当前进度'
              })
            ]),
            U.el('div', { class: 'gh-slot__act' }, [
              U.el('button', {
                class: 'hub-btn hub-btn--sm', text: '存', title: '保存到该槽位',
                onclick: function () { opts.onSave(idx); opts.rerender(); }
              }),
              U.el('button', {
                class: 'hub-btn hub-btn--sm', text: '读', disabled: !s,
                onclick: function () {
                  if (opts.onLoad(idx) !== false) {
                    if (opts.closeModal) opts.closeModal();
                  }
                }
              }),
              U.el('button', {
                class: 'hub-btn hub-btn--sm hub-btn--danger', text: '删', disabled: !s,
                onclick: function () {
                  Slots.clear(opts.gameId, idx);
                  opts.rerender();
                }
              })
            ])
          ]);
          grid.appendChild(item);
        })(i);
      }
      return grid;
    }
  };

  /* ==================================================== 通用小工具 === */

  /** 难度选择条 */
  function difficultyBar(diffs, current, onPick, opts) {
    opts = opts || {};
    var bar = U.el('div', { class: 'gh-diffbar' });
    diffs.forEach(function (d) {
      var active = (d.id || d.label) === current;
      bar.appendChild(U.el('button', {
        class: 'gh-diff ' + (active ? 'is-active' : ''),
        title: d.hint || '',
        dataset: { id: d.id || d.label },
        onclick: function () { onPick(d); }
      }, [
        U.el('span', { class: 'gh-diff__name', text: d.label }),
        d.sub ? U.el('span', { class: 'gh-diff__sub', text: d.sub }) : null
      ]));
    });
    return bar;
  }

  /** 数字输入 */
  function numberField(label, value, opts) {
    opts = opts || {};
    var input = U.el('input', {
      class: 'hub-input hub-input--num',
      type: 'number',
      value: value,
      min: opts.min,
      max: opts.max,
      step: opts.step || 1
    });
    return {
      el: U.el('label', { class: 'gh-field' }, [
        U.el('span', { class: 'gh-field__label', text: label }),
        input
      ]),
      input: input,
      value: function () {
        var v = parseFloat(input.value);
        if (isNaN(v)) v = opts.default !== undefined ? opts.default : 0;
        if (opts.min !== undefined) v = Math.max(opts.min, v);
        if (opts.max !== undefined) v = Math.min(opts.max, v);
        return v;
      }
    };
  }

  /** 一个可拖拽/可缩放的画布容器（扫雷、接水管等用） */
  function gridHost(className) {
    return U.el('div', { class: 'gh-grid ' + (className || '') });
  }

  GH.base = {
    Base: Base,
    Slots: Slots,
    difficultyBar: difficultyBar,
    numberField: numberField,
    gridHost: gridHost,
    games: games,
    /** 注册游戏 */
    registerGame: function (mod) {
      if (!mod || !mod.meta || !mod.meta.id) {
        console.error('[gamehub] registerGame 收到无效模块', mod);
        return;
      }
      games[mod.meta.id] = mod;
      Stats.register(mod.meta);
    }
  };
})(window);
