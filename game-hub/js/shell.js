/* ============================================================================
 * shell.js —— 应用外壳
 *
 * 职责：
 *   1. 侧边栏 / 顶栏 / 内容区骨架，切换游戏
 *   2. HUD 实时显示：本局计时、连胜、总场次、胜率……
 *   3. 全局快捷键：Ctrl+Z / Ctrl+Y / Ctrl+R 修复 / Ctrl+K 作弊面板……
 *   4. 对局结算浮层（含「悔棋复活」）
 *   5. 统计 / 设置 / 数据 / 帮助 四个页面
 *   6. 导出单文件 HTML
 * ==========================================================================*/
(function (global) {
  'use strict';
  var GH = (global.GameHub = global.GameHub || {});
  var U = GH.util;
  var Store = GH.store;
  var Timer = GH.timer;
  var Stats = GH.stats;
  var Report = GH.report;
  var B = GH.base;

  var current = null;        // { meta, module, instance }
  var shellEls = {};
  var keyHandlers = [];

  /* ==================================================== 顶栏 HUD === */

  function chip(key, label, value, cls) {
    return U.el('span', {
      class: 'gh-chip ' + (cls || ''),
      dataset: { hud: key }
    }, [
      U.el('i', { class: 'gh-chip__k', text: label }),
      U.el('b', { class: 'gh-chip__v', text: value })
    ]);
  }

  function updateHud() {
    var el = shellEls;
    if (!el.chips) return;

    // 本局计时
    var gameId = current ? current.meta.id : null;
    var timerId = gameId ? 'game:' + gameId : null;
    var running = timerId ? Timer.isStarted(timerId) : false;
    var hidden = timerId ? Timer.isHiddenPaused(timerId) : false;

    if (el.timerChip) {
      var label = hidden ? '已暂停 · 切换回来继续' : (running ? '本局' : '本局');
      el.timerChip.querySelector('.gh-chip__k').textContent =
        hidden ? '⏸ 本局' : '● 本局';
      el.timerChip.querySelector('.gh-chip__v').textContent =
        timerId ? U.fmtClock(Timer.elapsed(timerId)) : '00:00:00';
      el.timerChip.classList.toggle('gh-chip--running', running && !hidden);
      el.timerChip.classList.toggle('gh-chip--paused', !running || hidden);
      el.timerChip.title = hidden
        ? '页面未激活，计时已自动停止'
        : (running ? '正在计时' : '未开始');
    }

    // 全局统计
    var ov = Stats.overall();
    var s = Stats.forGame(gameId);
    setChip('streak', '连胜', s.currentStreak + (s.bestStreak ? ' / 最高 ' + s.bestStreak : ''));
    setChip('sessions', '总场次', String(ov.sessions));
    setChip('winrate', '总胜率', ov.wins + ov.losses ? U.fmtPct(ov.winRate, 1) : '—');
    setChip('total', '总时长', U.fmtDuration(ov.totalMs));
    setChip('moves', '步数', current && current.meta.tracksMoves === false
      ? '—' : String(s.sessions || current ? stats_moves() : 0));
    setChip('session', '本局平均', s.avgMs ? U.fmtTime(s.avgMs) : '—');
  }

  function stats_moves() {
    if (current && current.instance && current.instance.moves) return current.instance.moves();
    return 0;
  }

  function setChip(key, label, value) {
    var node = shellEls.chips.querySelector('[data-hud="' + key + '"]');
    if (!node) return;
    node.querySelector('.gh-chip__k').textContent = label;
    node.querySelector('.gh-chip__v').textContent = value;
  }

  /* ==================================================== 侧边栏 === */

  function renderNav() {
    var nav = shellEls.nav;
    U.clear(nav);

    var mods = Stats.list();
    var unreg = Stats.unregistered();

    nav.appendChild(U.el('div', { class: 'gh-side__group', text: '游戏' }));
    mods.forEach(function (meta) {
      nav.appendChild(navItem(meta, function () { openGame(meta.id); }));
    });

    if (unreg.length) {
      nav.appendChild(U.el('div', { class: 'gh-side__group', text: '历史数据' }));
      unreg.forEach(function (meta) {
        nav.appendChild(navItem(meta, function () {
          U.toast('该游戏模块未加载，仅保留历史数据（可在统计页查看）', 'warn', 2600);
        }, true));
      });
    }

    nav.appendChild(U.el('div', { class: 'gh-side__group', text: '面板' }));
    [
      { id: 'stats', name: '数据统计', icon: '📊', color: '#5b8cff' },
      { id: 'report', name: '数据报告', icon: '🧾', color: '#8f6bff' },
      { id: 'data', name: '数据管理', icon: '💾', color: '#3ddc97' },
      { id: 'settings', name: '设置', icon: '⚙️', color: '#f5a524' },
      { id: 'help', name: '帮助', icon: '❓', color: '#79839a' }
    ].forEach(function (p) {
      nav.appendChild(navItem(p, function () { openPanel(p.id); }));
    });
  }

  function navItem(meta, onClick, dim) {
    var s = Stats.get(meta.id) ? Stats.forGame(meta.id) : null;
    var badge = null;
    if (s && s.sessions) badge = s.wins + '/' + s.sessions;
    var btn = U.el('button', {
      class: 'gh-navitem',
      dataset: { nav: meta.id },
      style: { '--gh-nav-color': meta.color },
      onclick: onClick
    }, [
      U.el('span', { class: 'gh-navitem__icon', text: meta.icon || '🎲' }),
      U.el('span', { class: 'gh-navitem__text' }, [
        U.el('span', { class: 'gh-navitem__name', text: meta.name }),
        meta.desc ? U.el('span', { class: 'gh-navitem__meta', text: meta.desc }) : null
      ]),
      badge ? U.el('span', { class: 'gh-navitem__badge', text: badge }) : null
    ]);
    if (dim) btn.style.opacity = '.72';
    return btn;
  }

  function markNav(id) {
    U.$$('.gh-navitem', shellEls.nav).forEach(function (n) {
      n.classList.toggle('is-active', n.dataset.nav === id);
    });
  }

  /* ==================================================== 游戏切换 === */

  function leaveCurrent() {
    if (!current) return;
    // 自动存档
    if (Store.settings().autoSaveSlots && current.module.meta.saveSlots &&
      current.instance && current.instance.serialize && current.instance._startedFlag &&
      !current.instance._finished) {
      try {
        Store.setGameData(current.meta.id + ':autosave', {
          payload: current.instance.serialize(),
          savedAt: Date.now(),
          meta: current.instance.saveMeta ? current.instance.saveMeta() : {}
        });
      } catch (e) { console.warn('[autosave]', e); }
    }
    if (typeof current.instance.onLeave === 'function') {
      try { current.instance.onLeave(); } catch (e) { console.error(e); }
    }
    if (typeof current.instance.destroy === 'function') {
      try { current.instance.destroy(); } catch (e) { console.error(e); }
    }
    Timer.destroy('game:' + current.meta.id);
    Timer.create('game:' + current.meta.id, { label: current.meta.name });
    current = null;
  }

  function openGame(id, opts) {
    opts = opts || {};
    var mod = B.games[id];
    var meta = Stats.get(id);
    if (!mod) { U.toast('游戏模块未找到：' + id, 'error'); return; }
    if (current && current.meta.id === id && !opts.force) return;

    leaveCurrent();

    shellEls.title.textContent = meta.icon + '  ' + meta.name;
    shellEls.subtitle.textContent = meta.desc || '';
    markNav(id);

    var container = U.clear(shellEls.content);
    var root = U.el('div', { class: 'gh-root' });
    var hud = U.el('div', { class: 'gh-chips gh-game-hud' });
    container.appendChild(hud);
    container.appendChild(root);

    var ctx = {
      root: root,
      hud: hud,
      meta: meta,
      api: makeApi(meta)
    };

    var inst;
    try {
      inst = mod.create(ctx);
      // init 负责建 DOM 和开第一局，必须在这里调用
      if (typeof inst.init === 'function') inst.init();
    } catch (e) {
      console.error('[gamehub] 初始化 ' + id + ' 失败', e);
      U.clear(root);
      root.appendChild(U.el('div', { class: 'gh-empty' }, [
        U.el('span', { class: 'gh-empty__icon', text: '⚠️' }),
        U.el('p', { text: '游戏初始化失败：' + e.message }),
        U.el('p', { class: 'muted', text: '可以按 Ctrl+R 尝试修复，或切换到其它游戏。' })
      ]));
      return;
    }
    current = { meta: meta, module: mod, instance: inst };

    if (typeof inst.onEnter === 'function') inst.onEnter();

    renderGameToolbar();
    updateHud();
    renderNav();
  }

  /* -------------------------------------------------- 游戏工具栏 --- */

  function renderGameToolbar() {
    var bar = U.clear(shellEls.toolbar);
    if (!current) return;
    var meta = current.meta, inst = current.instance;

    bar.appendChild(U.el('button', {
      class: 'hub-btn hub-btn--primary gh-toolbar__new',
      text: '↻ 新的一局',
      title: '开新的一局 (Ctrl+N)',
      onclick: function () { newGame(); }
    }));

    if (meta.difficulties && meta.difficulties.length && inst.setDifficulty) {
      bar.appendChild(B.difficultyBar(meta.difficulties,
        inst.currentDifficulty ? inst.currentDifficulty() : meta.difficulties[0].id,
        function (d) {
          inst.setDifficulty(d.id || d.label);
          renderGameToolbar();
          newGame();
        }));
    }

    bar.appendChild(U.el('span', { class: 'gh-spacer', style: { flex: '1' } }));

    if (inst.toolbar) {
      var extra = inst.toolbar();
      (extra || []).forEach(function (n) { if (n) bar.appendChild(n); });
    }

    bar.appendChild(U.el('button', {
      class: 'hub-btn hub-btn--cheat',
      text: '✨ 作弊',
      title: '打开作弊 / BUG 修复面板 (Ctrl+K)',
      onclick: openCheatPanel
    }));
  }

  /* ==================================================== 游戏 API === */

  function makeApi(meta) {
    return {
      /* --- 状态上报 --- */
      setMoves: function (n) {
        if (current && current.instance) current.instance._moves = n;
        updateHud();
      },
      move: function (n) {
        if (current && current.instance) current.instance.move(n);
        updateHud();
      },
      moves: function () { return stats_moves(); },

      /* --- 结束一局 --- */
      win: function (extra, opts) {
        endSession('win', extra, opts);
      },
      lose: function (extra, opts) {
        endSession('loss', extra, opts);
      },
      abandon: function (extra) {
        endSession('abandon', extra, { silent: true });
      },

      /* --- 快照 --- */
      snap: function (label, tag) {
        return current && current.instance ? current.instance.snap(label, tag) : null;
      },
      history: function () { return current ? current.instance.history : null; },

      /* --- 存档 --- */
      slots: function () {
        return B.Slots.read(meta.id, meta.saveSlots || 0);
      },
      saveSlot: function (i, payload, metaInfo) {
        return B.Slots.write(meta.id, i, payload, metaInfo);
      },

      /* --- UI --- */
      toast: U.toast,
      modal: U.modal,
      confirm: U.confirm,
      prompt: U.prompt,

      /** 让游戏在自己的 root 里显示一个操作条 */
      setToolbar: function (nodes) {
        if (!shellEls.toolbar) return;
        U.$$('[data-game-tool]', shellEls.toolbar).forEach(function (n) { n.remove(); });
        (nodes || []).forEach(function (n) {
          if (n) { n.dataset.gameTool = '1'; shellEls.toolbar.appendChild(n); }
        });
      },

      /** 游戏自定义状态上报到 HUD */
      setHud: function (k, v) {
        if (current && current.instance) current.instance.setStat(k, v);
      },

      /* --- 数据 --- */
      store: Store,
      stats: Stats,
      timer: Timer,
      util: U,

      /** 打开「时间机器」 */
      openTimeMachine: openTimeMachine,

      emit: function (name, payload) { emit(name, payload); }
    };
  }

  /* ---------------------------------------------- 对局结束浮层 --- */

  function endSession(result, extra, opts) {
    opts = opts || {};
    if (!current) return;
    var inst = current.instance;
    var rec = inst.finish(result, extra);
    updateHud();
    renderNav();
    if (rec) emit('session-end', rec);
    if (opts.silent) return;
    showResultOverlay(result, rec, extra);
  }

  function showResultOverlay(result, rec, extra) {
    if (!current) return;
    var meta = current.meta;
    var s = Stats.forGame(meta.id);
    var isWin = result === 'win';

    var title = isWin ? '🎉 通关！' : '💥 本局失败';
    var stats = U.el('div', { class: 'gh-kpis', style: { marginTop: '4px' } }, [
      kpi('本局用时', U.fmtTime(rec.durationMs), ''),
      kpi('本局步数', meta.tracksMoves === false ? '—' : String(rec.moves), ''),
      kpi('当前连胜', String(s.currentStreak), '最高 ' + s.bestStreak),
      kpi('本游戏胜率', U.fmtPct(s.winRate), s.wins + ' 胜 / ' + s.losses + ' 负'),
      kpi('新纪录', s.bestMs && rec.durationMs <= s.bestMs ? '是' : '否',
        s.bestMs ? '最快 ' + U.fmtTime(s.bestMs) : '')
    ]);

    var body = U.el('div', {}, [stats]);
    if (extra && extra.summary) {
      body.appendChild(U.el('p', { class: 'muted', style: { marginTop: '12px' }, text: extra.summary }));
    }

    var actions = [
      {
        label: '↩ 悔棋复活（作弊）', kind: 'cheat',
        onClick: function () {
          reviveFromOverlay();
        }
      },
      { label: '再来一局', kind: 'primary', onClick: function () { newGame(); } }
    ];

    U.modal({
      title: title,
      width: '560px',
      body: body,
      actions: actions
    });
  }

  function reviveFromOverlay() {
    if (!current) return;
    var inst = current.instance;
    // 1) 撤销这条记录
    if (typeof inst.unfinish === 'function') inst.unfinish();
    // 2) 回退一步（通常是那步致命操作）
    if (typeof inst.revive === 'function') {
      inst.revive();
    } else if (inst.history && inst.history.canUndo()) {
      inst.undo();
    }
    Timer.start('game:' + current.meta.id);
    updateHud();
    renderNav();
    U.toast('已复活并回到上一步（本局已标记为作弊）', 'success', 2600);
  }

  function kpi(label, value, sub) {
    return U.el('div', { class: 'gh-kpi' }, [
      U.el('span', { class: 'gh-kpi__label', text: label }),
      U.el('b', { class: 'gh-kpi__value', text: value }),
      sub ? U.el('span', { class: 'gh-kpi__sub', text: sub }) : null
    ]);
  }

  function newGame(opts) {
    if (!current) return;
    var inst = current.instance;
    var root = current.module;
    // 没打完的一局记为「弃局」
    if (inst._startedFlag && !inst._finished && (inst._moves > 0 || Timer.elapsed('game:' + current.meta.id) > 30000)) {
      inst.finish('abandon');
    } else if (inst._startedFlag && !inst._finished) {
      // 开局不到 30 秒且没动过，直接丢弃不记录
      inst._finished = true;
      Timer.stop('game:' + current.meta.id);
    }
    var keepDiff = inst.currentDifficulty ? inst.currentDifficulty() : null;
    inst.start(Object.assign({ difficulty: keepDiff }, opts || {}));
    updateHud();
    renderNav();
  }

  /* ==================================================== 作弊面板 === */

  function openCheatPanel() {
    if (!current) { U.toast('先打开一个游戏', 'warn'); return; }
    var inst = current.instance;
    var meta = current.meta;

    var body = U.el('div', { class: 'gh-help' });

    body.appendChild(U.el('p', { class: 'muted' }, [
      U.el('span', {
        text: '以下操作都会把本局标记为「作弊局」。可在「设置 → 统计口径」里决定是否计入统计。'
      })
    ]));

    // 通用区
    var generic = U.el('div', { class: 'gh-form--row', style: { marginTop: '14px', display: 'flex', gap: '8px', flexWrap: 'wrap' } }, [
      U.el('button', {
        class: 'hub-btn', text: '↩ 悔棋一步',
        onclick: function () { doCheat('悔棋一步', function () { inst.undo(); }); }
      }),
      U.el('button', {
        class: 'hub-btn', text: '↪ 重做一步',
        onclick: function () { doCheat('重做一步', function () { inst.redo(); }); }
      }),
      U.el('button', {
        class: 'hub-btn', text: '⏱ 时间机器（任意回退）',
        onclick: function () { openTimeMachine(); }
      }),
      U.el('button', {
        class: 'hub-btn', text: '🩹 修复本局 BUG',
        title: 'Ctrl+R',
        onclick: function () { runRepair(); }
      }),
      U.el('button', {
        class: 'hub-btn hub-btn--cheat', text: '♻️ 本局不计入统计',
        onclick: function () {
          inst.noteCheat('标记为不计入统计');
          U.toast('本局已标记为作弊局', 'success');
        }
      })
    ]);
    body.appendChild(generic);

    // 游戏自己的作弊项
    var custom = [];
    try { custom = inst.cheatActions() || []; } catch (e) { console.error(e); }
    if (custom.length) {
      body.appendChild(U.el('h4', { text: meta.name + ' · 专属作弊' }));
      var grid = U.el('div', { style: { display: 'grid', gap: '8px', gridTemplateColumns: 'repeat(auto-fill,minmax(200px,1fr))' } });
      custom.forEach(function (c) {
        grid.appendChild(U.el('button', {
          class: 'hub-btn', text: c.label, title: c.hint || '',
          onclick: function () { doCheat(c.label, c.run, true); }
        }));
      });
      body.appendChild(grid);
    }

    // 本局信息
    body.appendChild(U.el('h4', { text: '本局诊断' }));
    var diag;
    try { diag = typeof inst.checkHealth === 'function' ? inst.checkHealth() : { ok: true, reason: '该游戏未提供自检' }; }
    catch (e) { diag = { ok: false, reason: '自检异常：' + e.message }; }
    body.appendChild(U.el('p', { class: 'muted' }, [
      U.el('span', { text: diag && diag.ok ? '✅ 状态检查通过' : ('⚠️ ' + ((diag && diag.reason) || '未知问题')) })
    ]));
    body.appendChild(U.el('p', { class: 'muted' }, [
      U.el('span', {
        text: '历史步数：' + (inst.history ? inst.history.length() : 0) +
          '　已用时长：' + U.fmtClock(Timer.elapsed('game:' + meta.id)) +
          '　步数：' + inst.moves()
      })
    ]));

    function doCheat(label, fn, closeAfter) {
      try {
        fn();
        inst.noteCheat(label);
        updateHud();
        U.toast('已执行：' + label, 'success', 1500);
        if (closeAfter) modal.close();
      } catch (e) {
        console.error(e);
        U.toast('执行失败：' + e.message, 'error', 3000);
      }
    }

    var modal = U.modal({
      title: '✨ 作弊 / 修复面板',
      width: '680px',
      body: body,
      actions: [{ label: '关闭', kind: 'primary' }]
    });
  }

  function runRepair() {
    if (!current) return;
    var inst = current.instance;
    var res = GH.history.repair(inst, {});
    var lines = res.steps.map(function (s) {
      return (s.ok ? '✓ ' : '✗ ') + s.action + '：' + s.message;
    }).join('\n');
    if (res.ok) {
      U.toast('修复成功：' + res.message, 'success', 3200);
    } else {
      U.toast('修复未成功', 'error', 2600);
    }
    U.modal({
      title: res.ok ? '🩹 修复结果' : '⚠️ 修复诊断',
      width: '560px',
      body: U.el('pre', {
        style: { whiteSpace: 'pre-wrap', fontSize: '12.5px', margin: '0', fontFamily: 'var(--gh-mono)' },
        text: lines || '（无诊断信息）'
      }),
      actions: res.ok ? [{ label: '好的', kind: 'primary' }] : [
        { label: '重开本局', kind: 'danger', onClick: function () { hardReset(); } },
        { label: '关闭' }
      ]
    });
    updateHud();
  }

  function hardReset() {
    if (!current) return;
    try {
      if (typeof current.instance.repairReset === 'function') current.instance.repairReset({});
      else current.instance.start({ difficulty: current.instance.currentDifficulty && current.instance.currentDifficulty() });
      U.toast('本局已重置', 'success');
    } catch (e) { U.toast('重置失败：' + e.message, 'error'); }
    updateHud();
  }

  /* ==================================================== 时间机器 === */

  function openTimeMachine() {
    if (!current) return;
    var inst = current.instance;
    if (!inst.history || !inst.restore) {
      U.toast('该游戏不支持时间旅行', 'warn');
      return;
    }
    var list = U.el('div', { class: 'gh-timeline' });

    function render() {
      U.clear(list);
      var tl = inst.history.timeline();
      if (!tl.length) {
        list.appendChild(U.el('p', { class: 'muted', text: '暂无历史记录' }));
        return;
      }
      tl.slice().reverse().forEach(function (item) {
        var e = item.entry;
        list.appendChild(U.el('button', {
          class: 'gh-tl-item ' + (item.active ? 'is-active' : '') + (item.ghost ? ' is-ghost' : ''),
          onclick: function () {
            // 先把当前真实盘面补记一条，否则跳转的序号会和盘面对不上
            // （历史里最新一条存的是上一步之前的局面）。
            if (typeof inst.syncHistory === 'function') inst.syncHistory();
            var st = inst.history.jumpTo(item.index);
            if (st === null) { U.toast('无法跳转到该状态', 'warn'); return; }
            inst.restore(st, { fromTimeMachine: true, preserveHistory: true });
            inst.noteCheat('时间机器跳转到第 ' + (item.index + 1) + ' 步');
            render();
            updateHud();
          }
        }, [
          U.el('span', { class: 'gh-tl-item__no', text: '#' + (item.index + 1) }),
          U.el('span', { class: 'gh-tl-item__label', text: e.label || '—' }),
          e.tag ? U.el('span', { class: 'gh-tl-tag', dataset: { tag: e.tag }, text: tagName(e.tag) }) : null,
          U.el('span', { class: 'gh-tl-item__time', text: U.fmtDateTime(e.ts).slice(5) })
        ]));
      });
      // 滚到当前
      var act = list.querySelector('.is-active');
      if (act) act.scrollIntoView({ block: 'center' });
    }

    render();
    U.modal({
      title: '⏱ 时间机器 · 可跳回任意一步（含失败前）',
      width: '620px',
      body: U.el('div', {}, [
        U.el('p', { class: 'muted', text: '点任意一步即可回到那一刻。这是一条作弊记录，但仍可继续打完这局。' }),
        list
      ]),
      actions: [{ label: '关闭', kind: 'primary' }]
    });
  }

  function tagName(t) {
    return ({
      init: '开局', move: '操作', win: '完成', loss: '失败',
      cheat: '作弊', auto: '自动', repair: '修复'
    })[t] || t;
  }

  /* ==================================================== 各面板 === */

  function openPanel(id) {
    if (current) leaveCurrent();
    markNav(id);
    renderGameToolbar();
    U.clear(shellEls.toolbar);
    shellEls.title.textContent = ({
      stats: '📊  数据统计', report: '🧾  数据报告',
      data: '💾  数据管理', settings: '⚙️  设置', help: '❓  帮助'
    })[id] || '';
    shellEls.subtitle.textContent = '';
    var root = U.clear(shellEls.content);
    ({
      stats: renderStatsPage,
      report: renderReportPage,
      data: renderDataPage,
      settings: renderSettingsPage,
      help: renderHelpPage
    })[id](root);
    updateHud();
  }

  /* ---------------------------------------------------- 统计页 --- */

  function renderStatsPage(root) {
    var wrap = U.el('div', {});
    root.appendChild(wrap);

    function draw() {
      U.clear(wrap);
      var ov = Stats.overall();
      var lv = Stats.level();

      wrap.appendChild(U.el('div', { class: 'hub-card' }, [
        U.el('h2', { text: '总览' }),
        U.el('div', { class: 'gh-kpis' }, [
          kpi('总游戏时长', U.fmtDuration(ov.totalMs), 'Lv.' + lv.level + ' · 进度 ' + U.fmtPct(lv.progress, 0)),
          kpi('总场次', String(ov.sessions), '共 ' + Stats.list().length + ' 种游戏'),
          kpi('总胜场', String(ov.wins), '负 ' + ov.losses + ' · 弃 ' + ov.abandons),
          kpi('总胜率', U.fmtPct(ov.winRate), ov.wins + ' / ' + (ov.wins + ov.losses) + ' 已决'),
          kpi('最高连胜', String(ov.bestStreak), '当前连胜 ' + ov.currentStreak),
          kpi('平均每局', U.fmtTime(ov.avgMs), '中位数 ' + (ov.medianMs ? U.fmtTime(ov.medianMs) : '—')),
          kpi('最快通关', ov.bestMs ? U.fmtTime(ov.bestMs) : '—', ''),
          kpi('连续打卡', Stats.streakDays() + ' 天', ov.excludedCheated ? ('已排除 ' + ov.excludedCheated + ' 局作弊') : '')
        ])
      ]));

      // 占比
      var rows = Stats.shareBreakdown();
      var share = U.el('div', { class: 'gh-share' });
      rows.forEach(function (r) {
        share.appendChild(U.el('div', { class: 'gh-share__row' }, [
          U.el('span', { class: 'gh-share__name', text: r.icon + ' ' + r.name }),
          U.el('span', { class: 'gh-share__val', text: U.fmtDuration(r.ms) + ' · ' + U.fmtPct(r.share) + ' · ' + r.sessions + ' 局' }),
          U.el('span', { class: 'gh-share__track' }, [
            U.el('i', {
              class: 'gh-share__fill',
              style: { width: (r.share * 100).toFixed(2) + '%', background: r.color, display: 'block' }
            })
          ])
        ]));
      });
      wrap.appendChild(U.el('div', { class: 'hub-card' }, [
        U.el('h2', { text: '各游戏时长占比' }),
        rows.length ? share : U.el('p', { class: 'muted', text: '还没有数据，去玩一局吧。' })
      ]));

      // 近 30 天
      wrap.appendChild(U.el('div', { class: 'hub-card' }, [
        U.el('h2', { text: '最近 30 天' }),
        chart(Stats.recentDays(null, 30))
      ]));

      // 每游戏表
      var all = Stats.list().concat(Stats.unregistered());
      var tbody = U.el('tbody');
      all.forEach(function (meta) {
        var g = Stats.forGame(meta.id);
        if (!g.sessions) return;
        tbody.appendChild(U.el('tr', {}, [
          U.el('td', { text: meta.icon + ' ' + meta.name }),
          U.el('td', { class: 'num', text: U.fmtDuration(g.totalMs) }),
          U.el('td', { class: 'num', text: U.fmtPct(g.share) }),
          U.el('td', { class: 'num', text: String(g.sessions) }),
          U.el('td', { class: 'num', text: String(g.wins) }),
          U.el('td', { class: 'num', text: U.fmtPct(g.winRate) }),
          U.el('td', { class: 'num', text: String(g.currentStreak) }),
          U.el('td', { class: 'num', text: String(g.bestStreak) }),
          U.el('td', { class: 'num', text: U.fmtTime(g.avgMs) }),
          U.el('td', { class: 'num', text: g.bestMs ? U.fmtTime(g.bestMs) : '—' }),
          U.el('td', { class: 'num', text: meta.tracksMoves === false ? '—' : U.fmtNum(g.totalMoves) })
        ]));
      });
      wrap.appendChild(U.el('div', { class: 'hub-card' }, [
        U.el('h2', { text: '分类明细' }),
        U.el('div', { class: 'gh-scroll-x' }, [
          U.el('table', { class: 'gh-table' }, [
            U.el('thead', {}, [U.el('tr', {}, [
              '游戏', '时长', '占比', '场次', '胜场', '胜率', '当前连胜', '最高连胜', '平均每局', '最快', '总步数/移牌'
            ].map(function (h) { return U.el('th', { text: h }); }))]),
            tbody
          ])
        ])
      ]));

      // 各游戏每日
      wrap.appendChild(U.el('div', { class: 'hub-card' }, [
        U.el('h2', { text: '每个游戏最近 14 天' })
      ]));
      all.forEach(function (meta) {
        var g = Stats.forGame(meta.id);
        if (!g.sessions) return;
        wrap.lastChild.appendChild(U.el('div', { style: { marginBottom: '16px' } }, [
          U.el('h3', { text: meta.icon + ' ' + meta.name }),
          chart(Stats.recentDays(meta.id, 14))
        ]));
      });

      // 时段分布
      wrap.appendChild(U.el('div', { class: 'hub-card' }, [
        U.el('h2', { text: '游玩时段分布（按小时）' }),
        chart(ov.hourly.map(function (ms, i) {
          return { day: U.pad(i) + ':00', ms: ms, sessions: 0, wins: 0 };
        })),
        U.el('h2', { text: '按星期', style: { marginTop: '18px' } }),
        chart(['周一', '周二', '周三', '周四', '周五', '周六', '周日'].map(function (n, i) {
          return { day: n, ms: ov.weekday[i], sessions: 0, wins: 0 };
        }))
      ]));
    }

    draw();
    // 有新对局结束时重画（页面被切走时记得解绑，避免重复监听）
    var off = bus.on('session-end', draw);
    var cleanup = function () { off(); root.removeEventListener('gh:teardown', cleanup); };
    root.addEventListener('gh:teardown', cleanup);
  }

  function chart(days) {
    var max = Math.max(1, Math.max.apply(null, days.map(function (d) { return d.ms; })));
    var bars = U.el('div', { class: 'gh-chart' });
    var axis = U.el('div', { class: 'gh-chart__xaxis' });
    days.forEach(function (d) {
      bars.appendChild(U.el('div', {
        class: 'gh-chart__bar ' + (d.ms > 0 ? 'has' : ''),
        title: d.day + ' · ' + U.fmtDuration(d.ms) + (d.sessions ? ' · ' + d.sessions + ' 局' : '')
      }, [U.el('i', { style: { height: Math.max(d.ms > 0 ? 4 : 0, (d.ms / max) * 100) + '%' } })]));
      axis.appendChild(U.el('span', { text: days.length > 20 ? (d.day.length > 5 ? d.day.slice(5) : d.day) : d.day.slice(5) }));
    });
    return U.el('div', {}, [bars, axis]);
  }

  /* ---------------------------------------------------- 报告页 --- */

  function renderReportPage(root) {
    var ov = Stats.overall();
    root.appendChild(U.el('div', { class: 'hub-card' }, [
      U.el('h2', { text: '生成个人数据报告' }),
      U.el('p', { class: 'muted', text: '报告是一份完全独立的 HTML 文件，双击即可打开，也可以直接打印成 PDF。包含总览、时长占比、每个游戏的明细、最近对局记录等。' }),
      U.el('div', { style: { display: 'flex', gap: '8px', marginTop: '14px', flexWrap: 'wrap' } }, [
        U.el('button', { class: 'hub-btn hub-btn--primary', text: '📄 预览报告', onclick: function () { Report.preview(); } }),
        U.el('button', { class: 'hub-btn', text: '⬇️ 导出 HTML', onclick: function () { U.toast('已导出：' + Report.download(), 'success'); } }),
        U.el('button', {
          class: 'hub-btn', text: '📋 复制 Markdown',
          onclick: function () {
            U.copyText(Report.buildMarkdown()).then(function () {
              U.toast('Markdown 已复制到剪贴板', 'success');
            }, function () { U.toast('复制失败', 'error'); });
          }
        }),
        U.el('button', { class: 'hub-btn', text: '🖨️ 直接打印', onclick: function () { Report.preview(); } })
      ])
    ]));

    root.appendChild(U.el('div', { class: 'hub-card' }, [
      U.el('h2', { text: '档案' }),
      U.el('div', { class: 'gh-form' }, [
        field('昵称', U.el('input', {
          class: 'hub-input', value: Store.profile().name || '',
          oninput: function (e) { Store.profile().name = e.target.value; Store.save(); }
        })),
        field('签名', U.el('input', {
          class: 'hub-input', value: Store.profile().signature || '',
          oninput: function (e) { Store.profile().signature = e.target.value; Store.save(); }
        }))
      ])
    ]));

    root.appendChild(U.el('div', { class: 'hub-card' }, [
      U.el('h2', { text: '当前数据摘要' }),
      U.el('pre', {
        class: 'mono',
        style: { whiteSpace: 'pre-wrap', fontSize: '12px', margin: 0, color: 'var(--gh-fg-2)' },
        text: Report.buildMarkdown().slice(0, 1600)
      })
    ]));
  }

  function field(label, input) {
    return U.el('label', { class: 'gh-field' }, [
      U.el('span', { class: 'gh-field__label', text: label }), input
    ]);
  }

  /* ---------------------------------------------------- 数据页 --- */

  function renderDataPage(root) {
    var wrap = U.el('div', {});
    root.appendChild(wrap);

    function draw() {
      U.clear(wrap);
      var data = Store.data();

      wrap.appendChild(U.el('div', { class: 'hub-card' }, [
        U.el('h2', { text: '数据概览' }),
        U.el('div', { class: 'gh-kpis' }, [
          kpi('记录条数', String(data.records.length), ''),
          kpi('数据体积', (function () {
            var bytes = 0;
            try { bytes = new Blob([JSON.stringify(data)]).size; } catch (e) {}
            return bytes > 1048576 ? (bytes / 1048576).toFixed(2) + ' MB' : (bytes / 1024).toFixed(1) + ' KB';
          })(), 'localStorage 一般上限 5MB'),
          kpi('存储键名', 'gamehub.data.v1', '与文件名无关，改代码不丢数据'),
          kpi('首次记录', data.records.length ? U.fmtDate(data.records[0].endedAt) : '—', '')
        ])
      ]));

      wrap.appendChild(U.el('div', { class: 'hub-card' }, [
        U.el('h2', { text: '导出 / 导入' }),
        U.el('p', { class: 'muted', text: '导出的 JSON 包含全部统计数据、存档和设置。导入时可选择合并（按记录 id 去重）或完全覆盖。' }),
        U.el('div', { style: { display: 'flex', gap: '8px', marginTop: '12px', flexWrap: 'wrap' } }, [
          U.el('button', {
            class: 'hub-btn hub-btn--primary', text: '⬇️ 导出全部数据 (JSON)',
            onclick: function () {
              U.download('gamehub-backup-' + U.dayKey() + '.json', Store.exportAll(), 'application/json');
              U.toast('已导出', 'success');
            }
          }),
          U.el('button', {
            class: 'hub-btn', text: '⬆️ 合并导入',
            onclick: function () { doImport(true); }
          }),
          U.el('button', {
            class: 'hub-btn hub-btn--danger', text: '⬆️ 覆盖导入',
            onclick: function () { doImport(false); }
          })
        ])
      ]));

      // 备份
      var bks = Store.listBackups();
      wrap.appendChild(U.el('div', { class: 'hub-card' }, [
        U.el('h2', { text: '自动备份（最近 5 次）' }),
        bks.length ? U.el('div', { class: 'gh-slots' }, bks.map(function (b, i) {
          return U.el('div', { class: 'gh-slot' }, [
            U.el('div', { class: 'gh-slot__body' }, [
              U.el('div', { class: 'gh-slot__main', text: U.fmtDateTime(b.t) }),
              U.el('div', { class: 'gh-slot__sub muted', text: b.records + ' 条记录' })
            ]),
            U.el('div', { class: 'gh-slot__act' }, [
              U.el('button', {
                class: 'hub-btn hub-btn--sm', text: '恢复',
                onclick: function () {
                  U.confirm('恢复备份', '将把当前数据替换为该备份。当前状态会先自动存一份备份。', { danger: true })
                    .then(function (ok) {
                      if (!ok) return;
                      Store.restoreBackup(i);
                      Stats.invalidate();
                      U.toast('已恢复备份', 'success');
                      draw(); renderNav(); updateHud();
                    });
                }
              })
            ])
          ]);
        })) : U.el('p', { class: 'muted', text: '还没有备份（每次存档满 5 次会自动留一份）' })
      ]));

      // 危险区
      var gameRows = Stats.list().concat(Stats.unregistered()).filter(function (m) {
        return Stats.forGame(m.id).sessions > 0;
      });
      wrap.appendChild(U.el('div', { class: 'hub-card' }, [
        U.el('h2', { text: '清理' }),
        U.el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } }, [
          U.el('button', {
            class: 'hub-btn hub-btn--danger', text: '清除全部对局记录（保留设置与存档）',
            onclick: function () {
              U.confirm('确认清除', '将删除所有 ' + data.records.length + ' 条对局记录，设置和存档槽保留。', { danger: true, okLabel: '清除记录' })
                .then(function (ok) {
                  if (!ok) return;
                  Store.reset('records'); Stats.invalidate(); draw(); renderNav(); updateHud();
                  U.toast('记录已清除', 'success');
                });
            }
          }),
          U.el('button', {
            class: 'hub-btn hub-btn--danger', text: '恢复出厂（清空一切）',
            onclick: function () {
              U.confirm('恢复出厂设置', '将清空所有数据，包括统计、存档和设置。此操作不可撤销。', { danger: true, okLabel: '全部清空' })
                .then(function (ok) {
                  if (!ok) return;
                  Store.reset('all'); Stats.invalidate(); draw(); renderNav(); updateHud();
                  U.toast('已恢复出厂', 'success');
                });
            }
          })
        ]),
        gameRows.length ? U.el('h3', { text: '单独清除某个游戏的数据' }) : null,
        gameRows.length ? U.el('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
          gameRows.map(function (m) {
            return U.el('button', {
              class: 'hub-btn hub-btn--sm', text: '清除 ' + m.name,
              onclick: function () {
                U.confirm('确认', '将删除「' + m.name + '」的全部记录与存档。', { danger: true })
                  .then(function (ok) {
                    if (!ok) return;
                    Store.resetGame(m.id); Stats.invalidate(); draw(); renderNav(); updateHud();
                    U.toast('已清除 ' + m.name, 'success');
                  });
              }
            });
          })) : null
      ]));
    }

    function doImport(merge) {
      U.pickFile('.json,application/json').then(function (f) {
        try {
          var res = Store.importAll(f.text, merge);
          Stats.invalidate();
          U.toast((res.mode === 'merge' ? '合并导入 ' : '覆盖导入 ') + res.count + ' 条记录', 'success', 3000);
          draw(); renderNav(); updateHud();
        } catch (e) {
          U.toast('导入失败：' + e.message, 'error', 4000);
        }
      }).catch(function (e) {
        if (e && e.message !== '取消') U.toast('导入失败：' + e.message, 'error');
      });
    }

    draw();
  }

  /* ---------------------------------------------------- 设置页 --- */

  function renderSettingsPage(root) {
    var s = Store.settings();
    var wrap = U.el('div', {});
    root.appendChild(wrap);

    function toggle(label, key, hint) {
      var input = U.el('input', { type: 'checkbox', checked: !!s[key] });
      input.addEventListener('change', function () {
        s[key] = input.checked;
        Store.saveNow();
        applySettings();
      });
      return U.el('label', { class: 'gh-field', style: { flexDirection: 'row', alignItems: 'center', gap: '10px' } }, [
        input,
        U.el('span', {}, [
          U.el('span', { text: label }),
          hint ? U.el('span', { class: 'muted', style: { display: 'block', fontSize: '11.5px' }, text: hint }) : null
        ])
      ]);
    }

    function slider(label, key, min, max, step, fmt) {
      var out = U.el('b', { text: fmt(s[key]) });
      var input = U.el('input', {
        type: 'range', min: min, max: max, step: step, value: s[key],
        style: { width: '220px' }
      });
      input.addEventListener('input', function () {
        s[key] = parseFloat(input.value);
        out.textContent = fmt(s[key]);
        applySettings();
        Store.save();
      });
      return U.el('label', { class: 'gh-field' }, [
        U.el('span', { class: 'gh-field__label' }, [U.el('span', { text: label }), ' ', out]),
        input
      ]);
    }

    wrap.appendChild(U.el('div', { class: 'hub-card' }, [
      U.el('h2', { text: '显示' }),
      U.el('div', { class: 'gh-form' }, [
        slider('画面缩放比例', 'scale', 0.75, 1.6, 0.05, function (v) { return Math.round(v * 100) + '%'; }),
        field('主题', (function () {
          var sel = U.el('select', { class: 'hub-select' }, [
            U.el('option', { value: 'dark', text: '深色（默认）' }),
            U.el('option', { value: 'light', text: '浅色' })
          ]);
          sel.value = s.theme;
          sel.addEventListener('change', function () { s.theme = sel.value; Store.saveNow(); applySettings(); });
          return sel;
        })()),
        field('主色调', (function () {
          var input = U.el('input', { type: 'color', value: toHex(s.accent), style: { height: '36px', padding: '2px', cursor: 'pointer' } });
          input.addEventListener('input', function () { s.accent = input.value; applySettings(); Store.save(); });
          return input;
        })()),
        toggle('减少动画', 'reducedMotion', '关闭大部分过渡与动效')
      ])
    ]));

    wrap.appendChild(U.el('div', { class: 'hub-card' }, [
      U.el('h2', { text: '计时' }),
      U.el('div', { class: 'gh-form' }, [
        toggle('切换标签页时自动停止计时', 'pauseOnHidden', '推荐开启：切走就暂停，切回来继续'),
        toggle('窗口失焦时暂停计时', 'pauseOnBlur', '切到别的程序也暂停；可能在点开发工具时误触发')
      ])
    ]));

    wrap.appendChild(U.el('div', { class: 'hub-card' }, [
      U.el('h2', { text: '数据' }),
      U.el('div', { class: 'gh-form' }, [
        toggle('离开游戏时自动存到自动存档', 'autoSaveSlots', '仅对数独/数织等多槽存档游戏生效'),
        U.el('label', { class: 'gh-field' }, [
          U.el('span', { class: 'gh-field__label', text: '统计口径' }),
          (function () {
            var sel = U.el('select', { class: 'hub-select' }, [
              U.el('option', { value: '1', text: '作弊局也计入统计' }),
              U.el('option', { value: '0', text: '作弊局不计入统计' })
            ]);
            sel.value = Store.data().countCheated ? '1' : '0';
            sel.addEventListener('change', function () {
              Store.data().countCheated = sel.value === '1';
              Store.saveNow(); Stats.invalidate(); updateHud();
            });
            return sel;
          })()
        ])
      ])
    ]));

    /* --- 自定义 CSS --- */
    var cssArea = U.el('textarea', {
      class: 'hub-input',
      style: { minHeight: '180px', fontFamily: 'var(--gh-mono)', fontSize: '12px', resize: 'vertical', lineHeight: '1.5' },
      value: Store.getCustomCss(),
      placeholder: '/* 例：\n:root { --gh-accent: #ff7ab6; --gh-radius: 4px; }\nbody { background: #101820; }\n*/\n/* 会被追加到页面最后，优先级最高 */'
    });
    cssArea.addEventListener('blur', function () { Store.setCustomCss(cssArea.value); applySettings(); });

    wrap.appendChild(U.el('div', { class: 'hub-card' }, [
      U.el('h2', { text: '自定义 CSS' }),
      U.el('p', { class: 'muted', text: '这里写的内容会作为 <style> 注入到页面末尾，可以直接覆盖上面所有样式。常用的变量在 :root 里：--gh-accent、--gh-bg、--gh-panel、--gh-radius、--gh-scale。' }),
      cssArea,
      U.el('div', { style: { display: 'flex', gap: '8px', marginTop: '10px' } }, [
        U.el('button', {
          class: 'hub-btn hub-btn--primary', text: '应用',
          onclick: function () {
            Store.setCustomCss(cssArea.value);
            applySettings();
            U.toast('已应用自定义 CSS', 'success');
          }
        }),
        U.el('button', {
          class: 'hub-btn', text: '导入 .css 文件',
          onclick: function () {
            U.pickFile('.css,text/css').then(function (f) {
              cssArea.value = f.text;
              Store.setCustomCss(f.text);
              applySettings();
              U.toast('已导入 ' + f.name, 'success');
            }).catch(function () {});
          }
        }),
        U.el('button', {
          class: 'hub-btn hub-btn--danger', text: '清空',
          onclick: function () {
            cssArea.value = ''; Store.setCustomCss(''); applySettings();
            U.toast('已清空自定义 CSS', 'success');
          }
        })
      ])
    ]));

    /* --- 单文件导出 --- */
    wrap.appendChild(U.el('div', { class: 'hub-card' }, [
      U.el('h2', { text: '导出为单文件 HTML' }),
      U.el('p', { class: 'muted', text: '把整个游戏器（含全部游戏代码）打包成一个 HTML 文件，随便拷到哪里双击都能用，数据仍然保存在那个浏览器里。' }),
      U.el('div', { style: { display: 'flex', gap: '8px', marginTop: '12px', flexWrap: 'wrap' } }, [
        U.el('button', { class: 'hub-btn hub-btn--primary', text: '📦 打包导出单文件', onclick: exportSingleFile }),
        U.el('button', { class: 'hub-btn', text: '🖨️ 打印/另存为 PDF', onclick: function () { global.print(); } })
      ])
    ]));

    /* --- 快捷键表 --- */
    wrap.appendChild(U.el('div', { class: 'hub-card' }, [
      U.el('h2', { text: '快捷键' }),
      U.el('div', { class: 'gh-scroll-x' }, [shortcutTable()])
    ]));

    wrap.appendChild(U.el('div', { class: 'hub-card' }, [
      U.el('h2', { text: '危险操作' }),
      U.el('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } }, [
        U.el('button', {
          class: 'hub-btn hub-btn--danger', text: '清空所有数据',
          onclick: function () {
            U.confirm('确认清空', '所有对局记录、存档、设置都会被删除。', { danger: true, okLabel: '我确定' })
              .then(function (ok) {
                if (!ok) return;
                Store.reset('all'); Stats.invalidate(); applySettings();
                U.toast('已清空全部数据', 'success');
                openPanel('settings');
              });
          }
        })
      ])
    ]));
  }

  function toHex(c) {
    if (/^#[0-9a-f]{6}$/i.test(c)) return c;
    if (/^#[0-9a-f]{3}$/i.test(c)) {
      return '#' + c[1] + c[1] + c[2] + c[2] + c[3] + c[3];
    }
    return '#5b8cff';
  }

  function exportSingleFile() {
    var files = GH._sourceFiles || [];
    if (!files.length) {
      U.modal({
        title: '无法打包',
        width: '520px',
        body: U.el('div', {}, [
          U.el('p', { text: '浏览器不允许通过 file:// 读取本地其它文件，所以无法自动打包。' }),
          U.el('p', { class: 'muted', text: '两个办法：' }),
          U.el('ul', { class: 'muted' }, [
            U.el('li', { text: '用任意本地服务器打开一次（例如在本目录运行 python -m http.server 8000，然后访问 http://localhost:8000/游戏器.html），再来点这个按钮就能打包。' }),
            U.el('li', { text: '或者直接把你手上的整个文件夹拷走 —— 多文件版本来就能随便移动，数据跟着浏览器走，不跟着文件走。' })
          ])
        ]),
        actions: [
          {
            label: '知道了', kind: 'primary', onClick: function () {
              U.copyText('python -m http.server 8000').then(function () {
                U.toast('启动命令已复制', 'success');
              }, function () {});
            }
          }
        ]
      });
      return;
    }
    U.toast('正在读取源码…');
    Promise.all(files.map(function (f) {
      return fetch(f, { cache: 'no-cache' }).then(function (r) {
        if (!r.ok) throw new Error(f + ' 读取失败');
        return r.text();
      });
    })).then(function (texts) {
      var css = texts.slice(0, 2);
      var js = texts.slice(2);
      var html = buildStandalone(css.join('\n\n'), js);
      U.download('游戏器-单文件.html', html, 'text/html');
      U.toast('已导出单文件 HTML', 'success');
    }).catch(function (e) {
      U.toast('打包失败：' + e.message, 'error', 4000);
    });
  }

  function buildStandalone(css, jsList) {
    var d = Store.data();
    return '<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">\n' +
      '<title>游戏器（单文件版）</title>\n<style>\n' + css + '\n</style>\n</head>\n' +
      '<body>\n<div id="gh-app" class="gh-app"></div>\n' +
      '<div id="hub-modal-root"></div>\n<div id="hub-toast-root"></div>\n' +
      '<script>\nwindow.__GAMEHUB_BUNDLED__ = true;\nwindow.__GAMEHUB_DATA__ = ' +
      JSON.stringify(d) + ';\n<\/script>\n' +
      jsList.map(function (code, i) {
        return '<script data-src="' + i + '">\n' + code + '\n<\/script>';
      }).join('\n') + '\n</body>\n</html>';
  }

  function applySettings() {
    var s = Store.settings();
    var r = document.documentElement;
    r.style.setProperty('--gh-scale', String(s.scale));
    r.setAttribute('data-theme', s.theme === 'light' ? 'light' : 'dark');
    r.style.setProperty('--gh-accent', s.accent);
    r.setAttribute('data-reduced-motion', s.reducedMotion ? '1' : '0');
    if (!s.animations) r.setAttribute('data-no-anim', '1');

    // 自定义 CSS
    var tag = document.getElementById('gh-custom-css');
    if (!tag) {
      tag = document.createElement('style');
      tag.id = 'gh-custom-css';
      document.head.appendChild(tag);
    }
    tag.textContent = s.customCssEnabled ? Store.getCustomCss() : '';
  }

  /* ---------------------------------------------------- 帮助页 --- */

  function renderHelpPage(root) {
    root.appendChild(U.el('div', { class: 'hub-card gh-help' }, [
      U.el('h2', { text: '怎么用' }),
      U.el('p', { text: '这是一个完全本地运行的游戏器。所有数据存在浏览器的 localStorage 里，不上传任何服务器，断网也能玩。' }),
      U.el('h4', { text: '数据与更新' }),
      U.el('ul', {}, [
        U.el('li', { text: '数据存在固定的存储键（gamehub.data.v1）里，和文件路径、文件名无关。所以你随便改代码、加新游戏、换目录，历史数据都不会丢。' }),
        U.el('li', { text: '想加新游戏：在 js/games/ 下新建一个文件，照抄任何一个现有游戏的骨架（meta + create），然后在 游戏器.html 末尾加一行 <script src="...">。统计数据会自动按新游戏的 id 归类。' }),
        U.el('li', { text: '把某个游戏文件删掉也没关系 —— 它的历史数据会以「历史数据」分组继续出现在侧边栏和统计里。' }),
        U.el('li', { text: '换浏览器或换电脑时，用「数据管理 → 导出/导入」搬运数据。' })
      ]),
      U.el('h4', { text: '计时规则' }),
      U.el('ul', {}, [
        U.el('li', { text: '切标签页/最小化窗口时自动停止计时，切回来自动继续。可在设置里关掉。' }),
        U.el('li', { text: '计时用的是时间戳差值，不是每秒累加，所以浏览器后台节流也不会算错。' }),
        U.el('li', { text: '一分钟内没有实际操作的「点开就关」不会污染统计。' })
      ]),
      U.el('h4', { text: '作弊与修复' }),
      U.el('ul', {}, [
        U.el('li', { text: 'Ctrl+K 打开作弊面板；失败弹窗上也有「悔棋复活」按钮。' }),
        U.el('li', { text: '时间机器可以跳回本局任意一步，包括输掉之前。' }),
        U.el('li', { text: 'Ctrl+R 是修复键：先自检 → 再回退一步重建 → 再往前找稳定状态 → 最后才重置棋盘。' }),
        U.el('li', { text: '每局是否使用过作弊会被记录。默认计入统计，可在设置里改成排除。' })
      ]),
      U.el('h4', { text: '快捷键' }),
      shortcutTable()
    ]));

    root.appendChild(U.el('div', { class: 'hub-card' }, [
      U.el('h2', { text: '关于统计口径' }),
      U.el('ul', { class: 'gh-help' }, [
        U.el('li', { text: '胜率 = 胜场 ÷（胜场 + 负场）。弃局不计入分母，否则中途关掉会虚低。' }),
        U.el('li', { text: '弃局不打断连胜，但也不增加连胜。' }),
        U.el('li', { text: '平均每局时长按所有场次（含弃局）的时长平均；中位数更有参考价值。' }),
        U.el('li', { text: '所有统计都是每次现算的，所以你以后加了新维度，老数据会自动参与计算。' })
      ])
    ]));
  }

  function shortcutTable() {
    var rows = [
      ['Ctrl + Z', '悔棋一步'],
      ['Ctrl + Y', '重做一步'],
      ['Ctrl + Shift + Z', '重做一步（备用）'],
      ['Ctrl + K', '打开作弊 / 修复面板'],
      ['Ctrl + R', '修复本局（先自检再回退）'],
      ['Ctrl + M', '打开时间机器'],
      ['Ctrl + S', '保存到存档槽（有存档的游戏）'],
      ['Ctrl + O', '打开存档 / 读档面板'],
      ['Ctrl + N', '开新的一局'],
      ['Ctrl + P', '生成 / 预览数据报告'],
      ['Ctrl + B', '收起 / 展开侧边栏'],
      ['Ctrl + F', '专注模式（隐藏顶栏）'],
      ['Ctrl + 1~9', '快速切换到第 N 个游戏'],
      ['Ctrl + 0', '回到统计页'],
      ['Ctrl + /', '显示当前游戏的玩法说明'],
      ['+ / -', '放大 / 缩小画面'],
      ['Esc', '关闭当前弹窗'],
      ['?', '打开本帮助页']
    ];
    return U.el('table', { class: 'gh-table' }, [
      U.el('thead', {}, [U.el('tr', {}, [U.el('th', { text: '按键' }), U.el('th', { text: '作用' })])]),
      U.el('tbody', {}, rows.map(function (r) {
        return U.el('tr', {}, [
          U.el('td', {}, [U.el('kbd', { text: r[0] })]),
          U.el('td', { text: r[1] })
        ]);
      }))
    ]);
  }

  /* ==================================================== 全局快捷键 === */

  var shortcuts = [
    { key: 'z', ctrl: true, shift: false, fn: function () { if (current) current.instance.undo(); } },
    { key: 'y', ctrl: true, fn: function () { if (current) current.instance.redo(); } },
    { key: 'z', ctrl: true, shift: true, fn: function () { if (current) current.instance.redo(); } },
    { key: 'k', ctrl: true, fn: openCheatPanel },
    { key: 'r', ctrl: true, fn: runRepair },
    { key: 'm', ctrl: true, fn: openTimeMachine },
    { key: 'n', ctrl: true, fn: function () { if (current) newGame(); } },
    { key: 'p', ctrl: true, fn: function () { Report.preview(); } },
    { key: 'b', ctrl: true, fn: function () { document.body.classList.toggle('gh-side-hidden'); } },
    { key: 'f', ctrl: true, fn: function () { document.body.classList.toggle('gh-focus'); } },
    { key: '/', ctrl: true, fn: function () { if (current) showGameHelp(); } },
    { key: 's', ctrl: true, fn: function () { if (current && current.meta.saveSlots) openSlotsPanel(); } },
    { key: 'o', ctrl: true, fn: function () { if (current && current.meta.saveSlots) openSlotsPanel(); } },
    { key: '0', ctrl: true, fn: function () { openPanel('stats'); } },
    { key: '=', ctrl: true, fn: function () { zoom(0.05); } },
    { key: '-', ctrl: true, fn: function () { zoom(-0.05); } },
    { key: '?', shift: true, fn: function () { openPanel('help'); } }
  ];

  function zoom(delta) {
    var s = Store.settings();
    s.scale = U.clamp(Math.round((s.scale + delta) * 100) / 100, 0.75, 1.6);
    Store.saveNow();
    applySettings();
    U.toast('缩放 ' + Math.round(s.scale * 100) + '%');
  }

  function onKeyDown(e) {
    // 输入框里不拦截
    var t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) {
      if (e.key === 'Escape' && t.blur) t.blur();
      return;
    }

    var ctrl = e.ctrlKey || e.metaKey;
    var key = (e.key || '').toLowerCase();

    if (ctrl) {
      // Ctrl+1..9 切换游戏
      if (/^[1-9]$/.test(e.key)) {
        e.preventDefault();
        var list = Stats.list();
        var idx = parseInt(e.key, 10) - 1;
        if (list[idx]) openGame(list[idx].id);
        return;
      }
      for (var i = 0; i < shortcuts.length; i++) {
        var sc = shortcuts[i];
        if (sc.key === key && !!sc.ctrl === ctrl && !!sc.shift === !!e.shiftKey) {
          e.preventDefault();
          sc.fn();
          return;
        }
      }
    }

    // 游戏自己的快捷键
    if (current && typeof current.instance.keys === 'function') {
      var map = current.instance.keys() || {};
      var code = e.code;
      /* 空格键要特判：e.key 是 ' '（一个空格字符）、e.code 是 'Space'，
         而各游戏里写的是 map['space']（小写的单词）。三种写法都认一下，
         否则「空格=收牌」这类快捷键永远不会触发。 */
      if (key === ' ' || code === 'Space') {
        var spaceFn = map['space'] || map[' '] || map['Space'];
        if (typeof spaceFn === 'function' && !ctrl) {
          e.preventDefault();
          spaceFn(e);
          return;
        }
      }
      var fn = map[key] || map[code];
      if (typeof fn === 'function') {
        // 游戏按键优先级低于 ctrl 组合
        if (!ctrl) { e.preventDefault(); fn(e); return; }
      }
    }

    // 无修饰键的全局键
    if (!ctrl && !e.altKey) {
      if (e.key === '?' ) { openPanel('help'); return; }
      if (e.key === 'Escape') {
        if (current && typeof current.instance.onEscape === 'function') {
          current.instance.onEscape();
        }
      }
    }
  }

  function showGameHelp() {
    if (!current) return;
    var html;
    try {
      html = typeof current.instance.help === 'function' ? current.instance.help() : null;
    } catch (e) { html = null; }
    U.modal({
      title: current.meta.name + ' · 玩法',
      width: '620px',
      body: U.el('div', { class: 'gh-help', html: html || '<p class="muted">该游戏还没有写说明。</p>' }),
      actions: [{ label: '知道了', kind: 'primary' }]
    });
  }

  function openSlotsPanel() {
    if (!current || !current.meta.saveSlots) {
      U.toast('该游戏没有存档槽', 'warn');
      return;
    }
    var inst = current.instance;
    var count = current.meta.saveSlots;
    var holder = U.el('div');
    var modal;

    function rerender() {
      U.clear(holder);
      holder.appendChild(B.Slots.renderPanel({
        gameId: current.meta.id,
        count: count,
        currentIndex: inst.currentSlot ? inst.currentSlot() : -1,
        rerender: rerender,
        closeModal: function () { modal.close(); },
        onSave: function (i) {
          if (typeof inst.saveToSlot === 'function') inst.saveToSlot(i);
          else B.Slots.write(current.meta.id, i, inst.serialize(),
            inst.saveMeta ? inst.saveMeta() : {});
          U.toast('已保存到槽 ' + (i + 1), 'success');
        },
        onLoad: function (i) {
          if (typeof inst.loadFromSlot === 'function') {
            var r = inst.loadFromSlot(i);
            if (r === false) return false;
          } else {
            var slots = B.Slots.read(current.meta.id, count);
            if (!slots[i]) return false;
            inst.restore(slots[i].payload, { fromSlot: true });
          }
          U.toast('已读取槽 ' + (i + 1), 'success');
          updateHud();
          return true;
        }
      }));
    }

    rerender();
    modal = U.modal({
      title: '💾 存档 / 读档',
      width: '680px',
      body: U.el('div', {}, [
        U.el('p', { class: 'muted', text: '槽位随游戏走，保存的是完整局面，包括草稿和计时。' }),
        holder
      ]),
      actions: [{ label: '关闭', kind: 'primary' }]
    });
  }

  /* ==================================================== 事件系统 === */

  var bus = U.Bus();
  function emit(name, payload) { bus.emit(name, payload); }
  GH.bus = bus;
  GH.on = function (n, f) { return bus.on(n, f); };

  /* ==================================================== 启动 === */

  function boot() {
    var app = document.getElementById('gh-app');
    app.innerHTML = '';

    var nav = U.el('nav', { class: 'gh-side__nav' });
    var side = U.el('aside', { class: 'gh-side' }, [
      U.el('div', { class: 'gh-side__brand' }, [
        U.el('div', { class: 'gh-side__logo', text: '🎮' }),
        U.el('div', {}, [
          U.el('div', { class: 'gh-side__title', text: '本地游戏器' }),
          U.el('div', { class: 'gh-side__sub', text: '数据全部存在本机' })
        ])
      ]),
      nav,
      U.el('div', { class: 'gh-side__foot' }, [
        U.el('button', {
          class: 'hub-btn hub-btn--sm', text: '📄 生成数据报告',
          onclick: function () { Report.preview(); }
        }),
        U.el('button', {
          class: 'hub-btn hub-btn--sm', text: '📦 导出数据',
          onclick: function () {
            U.download('gamehub-backup-' + U.dayKey() + '.json', Store.exportAll(), 'application/json');
            U.toast('已导出', 'success');
          }
        }),
        U.el('button', {
          class: 'hub-btn hub-btn--sm', text: '⬆️ 导入数据',
          onclick: function () { openPanel('data'); }
        })
      ])
    ]);

    var timerChip = chip('timer', '● 本局', '00:00:00', 'gh-chip--timer gh-chip--paused');
    var chips = U.el('div', { class: 'gh-chips' }, [
      timerChip,
      chip('streak', '连胜', '0'),
      chip('sessions', '总场次', '0'),
      chip('winrate', '总胜率', '—'),
      chip('total', '总时长', '0 秒'),
      chip('moves', '步数', '0')
    ]);

    var title = U.el('h1', { text: '本地游戏器' });
    var subtitle = U.el('span', { class: 'sub', text: '' });
    var toolbar = U.el('div', { class: 'gh-toolbar' });
    var content = U.el('div', { class: 'gh-content' });

    var main = U.el('main', { class: 'gh-main' });
    main.appendChild(U.el('header', { class: 'gh-topbar' }, [
      U.el('div', { class: 'gh-topbar__title' }, [title, subtitle]),
      chips
    ]));
    var toolbarWrap = U.el('div', { class: 'gh-toolbar-wrap' }, [toolbar]);
    main.appendChild(toolbarWrap);
    main.appendChild(content);

    app.appendChild(side);
    app.appendChild(main);

    shellEls = {
      app: app, nav: nav, side: side, chips: chips, timerChip: timerChip,
      title: title, subtitle: subtitle, toolbar: toolbar, content: content
    };

    applySettings();
    Timer.onTick(updateHud);

    // 数据变化时刷新界面
    Store.onChange(function () { Stats.invalidate(); });

    // 定时刷新（计时显示）
    setInterval(function () {
      updateHud();
      // 顶栏时间每秒变一次
    }, 500);

    document.addEventListener('keydown', onKeyDown);

    // 清理事件
    global.addEventListener('beforeunload', function () {
      if (current && current.instance && current.instance._startedFlag && !current.instance._finished) {
        try {
          Store.setActiveSession({
            gameId: current.meta.id,
            payload: current.instance.serialize ? current.instance.serialize() : null,
            elapsed: Timer.elapsed('game:' + current.meta.id),
            savedAt: Date.now()
          });
        } catch (e) {}
      }
      Store.saveNow();
    });

    renderNav();
    openGame(Stats.list()[0] ? Stats.list()[0].id : null, { force: true });
    updateHud();

    // 欢迎信息
    setTimeout(function () {
      var ov = Stats.overall();
      if (!ov.sessions) {
        U.toast('欢迎！数据全部存在本机。按 Ctrl+K 打开作弊面板，? 看帮助。', 'info', 5200);
      }
    }, 600);
  }

  GH.shell = {
    boot: boot,
    openGame: openGame,
    openPanel: openPanel,
    newGame: newGame,
    openCheatPanel: openCheatPanel,
    runRepair: runRepair,
    openTimeMachine: openTimeMachine,
    openSlotsPanel: openSlotsPanel,
    showGameHelp: showGameHelp,
    updateHud: updateHud,
    applySettings: applySettings,
    renderNav: renderNav,
    get current() { return current; }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})(window);
