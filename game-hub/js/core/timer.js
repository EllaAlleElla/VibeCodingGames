/* ============================================================================
 * timer.js —— 计时器（切标签页自动停止计时）
 *
 * 关键设计：
 *  - 用「累计 + 本段起点」的方式计时，而不是每秒 +1。
 *    这样即使浏览器把定时器节流到 1 次/分钟，时长依然精确。
 *  - 暂停条件：document.hidden（切标签页/最小化）或 window 失焦（可选）。
 *  - 每个计时器有独立 id，可以同时存在「本局计时」和「本次会话计时」。
 * ==========================================================================*/
(function (global) {
  'use strict';
  var GH = (global.GameHub = global.GameHub || {});
  var U = GH.util;
  var Store = GH.store;

  var timers = {};
  var tickHandlers = [];
  var tickHandle = null;
  var sharedPaused = false;   // 全局暂停（全部计时器一起停）

  function now() { return Date.now(); }

  function ensure(instance) {
    var t = timers[instance];
    if (!t) {
      t = timers[instance] = {
        id: instance,
        accumulated: 0,      // 已完成段累计
        startedAt: null,     // 当前段起点，null 表示暂停中
        pausedMs: 0,         // 因切页/失焦损失的时长（供展示）
        pausedCount: 0,
        started: false,
        pauseReason: null,
        label: instance
      };
    }
    return t;
  }

  /* ------------------------------------------------------ 页面可见性 --- */

  var hiddenReasons = [];   // ['hidden','blur']

  function evaluatePause() {
    var settings = Store.settings();
    var reasons = [];
    if (settings.pauseOnHidden && document.hidden) reasons.push('hidden');
    if (settings.pauseOnBlur && !document.hasFocus()) reasons.push('blur');
    var shouldPause = reasons.length > 0;
    hiddenReasons = reasons;

    if (shouldPause && !sharedPaused) {
      sharedPaused = true;
      pauseAll(reasons[0]);
    } else if (!shouldPause && sharedPaused) {
      sharedPaused = false;
      resumeAll();
    }
  }

  function pauseAll(reason) {
    Object.keys(timers).forEach(function (id) {
      var t = timers[id];
      if (t.startedAt !== null) {
        t.accumulated += now() - t.startedAt;
        t.startedAt = null;
        t.pauseReason = reason;
        t.pausedCount++;
      }
    });
    GH.bus && GH.bus.emit('timer:pause', { reason: reason });
    tickHandlers.forEach(function (h) { try { h(); } catch (e) { console.error(e); } });
  }

  function resumeAll() {
    Object.keys(timers).forEach(function (id) {
      var t = timers[id];
      if (t.started && t.startedAt === null) {
        t.startedAt = now();
        t.pauseReason = null;
      }
    });
    GH.bus && GH.bus.emit('timer:resume', {});
    tickHandlers.forEach(function (h) { try { h(); } catch (e) { console.error(e); } });
  }

  document.addEventListener('visibilitychange', evaluatePause);
  global.addEventListener('blur', evaluatePause);
  global.addEventListener('focus', evaluatePause);

  /* ------------------------------------------------------------ tick --- */

  function startTicking() {
    if (tickHandle) return;
    tickHandle = setInterval(function () {
      tickHandlers.forEach(function (h) {
        try { h(); } catch (e) { console.error('[timer tick]', e); }
      });
    }, 250);
  }

  function stopTickingIfIdle() {
    var anyRunning = Object.keys(timers).some(function (id) {
      return timers[id].started;
    });
    if (!anyRunning && tickHandle) {
      clearInterval(tickHandle);
      tickHandle = null;
    }
  }

  /* ------------------------------------------------------------- API --- */

  var Timer = {
    /** 创建/重置一个计时器 */
    create: function (id, opts) {
      opts = opts || {};
      timers[id] = {
        id: id,
        label: opts.label || id,
        accumulated: 0,
        startedAt: null,
        pausedMs: 0,
        pausedCount: 0,
        started: false,
        pauseReason: null,
        carryMs: opts.carryMs || 0   // 从存档恢复时带入已用时长
      };
      if (opts.carryMs) timers[id].accumulated = opts.carryMs;
      return Timer;
    },

    /** 开始（或继续） */
    start: function (id) {
      var t = ensure(id);
      t.started = true;
      if (t.startedAt === null) {
        // 只有在页面可见时才真正走秒
        var canRun = !(Store.settings().pauseOnHidden && document.hidden);
        if (canRun) { t.startedAt = now(); t.pauseReason = null; }
        else { t.pauseReason = 'hidden'; sharedPaused = true; }
      }
      startTicking();
      tickHandlers.forEach(function (h) { try { h(); } catch (e) {} });
      return Timer;
    },

    pause: function (id) {
      var t = timers[id];
      if (!t || t.startedAt === null) return Timer;
      t.accumulated += now() - t.startedAt;
      t.startedAt = null;
      t.pauseReason = 'manual';
      return Timer;
    },

    resume: function (id) {
      var t = timers[id];
      if (!t || !t.started) return Timer;
      if (t.startedAt === null && !sharedPaused) t.startedAt = now();
      return Timer;
    },

    stop: function (id) {
      var t = timers[id];
      if (!t) return 0;
      var v = Timer.elapsed(id);
      t.started = false;
      t.startedAt = null;
      t.accumulated = v;
      stopTickingIfIdle();
      return v;
    },

    reset: function (id, carryMs) {
      var t = ensure(id);
      t.accumulated = carryMs || 0;
      t.pausedMs = 0;
      t.pausedCount = 0;
      t.startedAt = null;
      t.started = false;
      return Timer;
    },

    destroy: function (id) {
      if (timers[id]) {
        delete timers[id];
        stopTickingIfIdle();
      }
      return Timer;
    },

    /** 已用时长（毫秒），包含正在走的这一段 */
    elapsed: function (id) {
      var t = timers[id];
      if (!t) return 0;
      return t.accumulated + (t.startedAt !== null ? now() - t.startedAt : 0);
    },

    isRunning: function (id) {
      var t = timers[id];
      return !!(t && t.started && t.startedAt !== null);
    },

    isStarted: function (id) {
      var t = timers[id];
      return !!(t && t.started);
    },

    /** 当前是否因切页/失焦而暂停 */
    isHiddenPaused: function (id) {
      var t = timers[id];
      return !!(t && t.started && t.startedAt === null && t.pauseReason &&
        t.pauseReason !== 'manual');
    },

    pauseInfo: function (id) {
      var t = timers[id];
      return t ? { reason: t.pauseReason, count: t.pausedCount } : null;
    },

    /** 给存档用：把当前时长固化后返回 */
    snapshot: function (id) { return Timer.elapsed(id); },

    /** 注册 tick 回调（用于刷新界面显示） */
    onTick: function (fn) {
      tickHandlers.push(fn);
      return function () {
        tickHandlers = tickHandlers.filter(function (f) { return f !== fn; });
      };
    },

    /** 手动让全部计时器暂停/恢复（例如打开长时间停留的弹窗时可暂停） */
    setGlobalPause: function (paused) {
      if (paused && !sharedPaused) { sharedPaused = true; pauseAll('manual'); }
      else if (!paused && sharedPaused) { sharedPaused = false; resumeAll(); }
    },

    /** 秒表式：返回 HH:MM:SS */
    format: function (id) { return U.fmtClock(Timer.elapsed(id)); },

    refreshPauseState: evaluatePause
  };

  GH.timer = Timer;
})(window);
