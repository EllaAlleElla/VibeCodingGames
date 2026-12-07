/* ============================================================================
 * stats.js —— 统计聚合层
 *
 * 全部指标由 records 现算，不额外存冗余计数。
 * 好处：以后新增统计维度、新增游戏，历史数据立刻生效。
 * 缓存按 records.length + updatedAt 失效，几千条记录开销可忽略。
 * ==========================================================================*/
(function (global) {
  'use strict';
  var GH = (global.GameHub = global.GameHub || {});
  var U = GH.util;
  var Store = GH.store;

  /* ------------------------------------------------- 游戏元信息注册表 --- */

  var registry = {};     // id -> meta
  var order = [];        // 侧边栏顺序

  var Stats = {
    /**
     * 注册游戏（由 shell 在加载游戏模块后调用）
     * meta: { id, name, icon, color, desc, kinds:[], hasSaveSlots, hasUndo, order }
     */
    register: function (meta) {
      if (!meta || !meta.id) return;
      var prev = registry[meta.id];
      registry[meta.id] = Object.assign({
        name: meta.id, icon: '🎲', color: '#5b8cff', desc: '', order: 100
      }, prev || {}, meta);
      if (order.indexOf(meta.id) === -1) order.push(meta.id);
      order.sort(function (a, b) { return registry[a].order - registry[b].order; });
    },

    get: function (id) { return registry[id] || null; },

    list: function () {
      return order.map(function (id) { return registry[id]; }).filter(Boolean);
    },

    /** 记录里出现过但当前未注册的游戏（用于「已卸载游戏」的统计保留） */
    unregistered: function () {
      var seen = {};
      var out = [];
      Store.records().forEach(function (r) {
        if (registry[r.gameId] || seen[r.gameId]) return;
        seen[r.gameId] = true;
        out.push({
          id: r.gameId, name: r.gameName || r.gameId,
          icon: '📦', color: '#7a8699', desc: '历史数据（该游戏模块当前未加载）'
        });
      });
      return out;
    },

    /* ------------------------------------------------------ 聚合缓存 --- */

    _cache: null,
    _cacheKey: '',

    _all: function () {
      var data = Store.data();
      var key = data.records.length + '|' + data.updatedAt + '|' + data.countCheated;
      if (Stats._cache && Stats._cacheKey === key) return Stats._cache;

      var counted = data.records.filter(function (r) {
        return data.countCheated || !r.cheated;
      });

      var byGame = {};
      counted.forEach(function (r) {
        (byGame[r.gameId] = byGame[r.gameId] || []).push(r);
      });

      var games = {};
      Object.keys(byGame).forEach(function (gid) {
        games[gid] = Stats.computeGame(gid, byGame[gid]);
      });

      var overall = Stats.computeGame(null, counted);
      overall.byGame = games;
      overall.excludedCheated = data.records.length - counted.length;

      // 总时长占比
      var totalMs = overall.totalMs || 0;
      Object.keys(games).forEach(function (gid) {
        games[gid].share = totalMs > 0 ? games[gid].totalMs / totalMs : 0;
      });
      overall.byGame = games;

      Stats._cache = overall;
      Stats._cacheKey = key;
      return overall;
    },

    /** 总数据 */
    overall: function () { return U.clone(Stats._all()); },
    /** 某游戏数据（聚合量 + 该游戏原始记录引用） */
    forGame: function (gameId) {
      var all = Stats._all();
      var g = all.byGame[gameId] || Stats.computeGame(gameId, []);
      var copy = U.clone(g);
      copy.share = all.byGame[gameId] ? all.byGame[gameId].share : 0;
      return copy;
    },

    invalidate: function () { Stats._cache = null; Stats._cacheKey = ''; },

    /* ------------------------------------------------------ 单组计算 --- */

    computeGame: function (gameId, recs) {
      recs = recs.slice().sort(function (a, b) { return (a.endedAt || 0) - (b.endedAt || 0); });

      var out = {
        gameId: gameId,
        sessions: recs.length,          // 总游戏场次
        wins: 0, losses: 0, abandons: 0,
        winRate: 0,                     // 胜场 / (胜+负)，弃局不计入分母
        playRate: 0,                    // 胜场 / 总场次
        totalMs: 0,
        avgMs: 0,
        bestMs: null,                   // 最快通关
        medianMs: null,
        currentStreak: 0,
        bestStreak: 0,
        currentLossStreak: 0,
        totalMoves: 0,
        avgMoves: 0,
        cheated: 0,
        firstPlayed: null,
        lastPlayed: null,
        byDifficulty: {},
        daily: {},                      // dayKey -> {ms, sessions, wins}
        weekly: {},                     // dayKey(周一) -> {ms, sessions, wins}
        hourly: new Array(24).fill(0),  // 按小时分布
        weekday: new Array(7).fill(0)
      };

      var winTimes = [];
      var streak = 0, best = 0, lossStreak = 0, bestLoss = 0;
      var curLoss = 0;

      recs.forEach(function (r) {
        var ms = r.durationMs || 0;
        out.totalMs += ms;
        out.totalMoves += r.moves || 0;
        if (r.cheated) out.cheated++;
        if (!out.firstPlayed || r.endedAt < out.firstPlayed) out.firstPlayed = r.endedAt;
        if (!out.lastPlayed || r.endedAt > out.lastPlayed) out.lastPlayed = r.endedAt;

        var day = U.dayKey(r.endedAt);
        var d = (out.daily[day] = out.daily[day] || { ms: 0, sessions: 0, wins: 0 });
        d.ms += ms; d.sessions++;
        out.hourly[new Date(r.endedAt).getHours()] += ms;
        out.weekday[(new Date(r.endedAt).getDay() + 6) % 7] += ms;
        var wk = weekStart(day);
        var w = (out.weekly[wk] = out.weekly[wk] || { ms: 0, sessions: 0, wins: 0 });
        w.ms += ms; w.sessions++;

        var diff = r.difficulty || 'standard';
        var dd = (out.byDifficulty[diff] = out.byDifficulty[diff] || {
          key: diff, sessions: 0, wins: 0, losses: 0, totalMs: 0, bestMs: null, moves: 0
        });
        dd.sessions++; dd.totalMs += ms; dd.moves += r.moves || 0;

        if (r.result === 'win') {
          out.wins++;
          d.wins++; w.wins++; dd.wins++;
          winTimes.push(ms);
          if (dd.bestMs === null || ms < dd.bestMs) dd.bestMs = ms;
          streak++; curLoss = 0;
          if (streak > best) best = streak;
        } else if (r.result === 'loss') {
          out.losses++;
          dd.losses++;
          streak = 0;
          curLoss++;
          if (curLoss > bestLoss) bestLoss = curLoss;
        } else {
          out.abandons++;
          // 弃局不打断连胜（视为没打完），但也不增加
        }
      });

      var decided = out.wins + out.losses;
      out.winRate = decided > 0 ? out.wins / decided : 0;
      out.playRate = out.sessions > 0 ? out.wins / out.sessions : 0;
      out.avgMs = out.sessions > 0 ? out.totalMs / out.sessions : 0;
      out.avgMoves = out.sessions > 0 ? out.totalMoves / out.sessions : 0;
      out.currentStreak = streak;         // 遍历到结尾仍在延续的连胜
      out.bestStreak = best;
      out.currentLossStreak = curLoss;

      if (winTimes.length) {
        winTimes.sort(function (a, b) { return a - b; });
        out.bestMs = winTimes[0];
        var mid = Math.floor(winTimes.length / 2);
        out.medianMs = winTimes.length % 2
          ? winTimes[mid] : (winTimes[mid - 1] + winTimes[mid]) / 2;
      }

      Object.keys(out.byDifficulty).forEach(function (k) {
        var dd = out.byDifficulty[k];
        dd.winRate = (dd.wins + dd.losses) > 0 ? dd.wins / (dd.wins + dd.losses) : 0;
        dd.avgMs = dd.sessions > 0 ? dd.totalMs / dd.sessions : 0;
      });

      return out;
    },

    /* ------------------------------------------------------- 时间序列 --- */

    /** 最近 n 天（含今天）的每日数据，缺失日补零 */
    recentDays: function (gameId, n) {
      n = n || 30;
      var src = gameId ? Stats.forGame(gameId).daily : Stats.overall().daily;
      var out = [];
      for (var i = n - 1; i >= 0; i--) {
        var key = U.dayKeyOffset(-i);
        var d = src[key] || { ms: 0, sessions: 0, wins: 0 };
        out.push({ day: key, ms: d.ms, sessions: d.sessions, wins: d.wins });
      }
      return out;
    },

    /** 连续打卡天数（今天有记录则从今天算，否则从昨天算起） */
    streakDays: function () {
      var daily = Stats.overall().daily;
      var n = 0;
      var start = daily[U.dayKeyOffset(0)] ? 0 : 1;
      for (var i = start; i < 3650; i++) {
        if (daily[U.dayKeyOffset(-i)]) n++;
        else break;
      }
      return n;
    },

    /** 各游戏时长占比（含未注册游戏），降序 */
    shareBreakdown: function () {
      var all = Stats._all();
      var total = all.totalMs || 0;
      var rows = [];
      Object.keys(all.byGame).forEach(function (gid) {
        var g = all.byGame[gid];
        var meta = registry[gid] || { id: gid, name: gid, color: '#7a8699', icon: '📦' };
        rows.push({
          id: gid, name: meta.name, color: meta.color, icon: meta.icon,
          ms: g.totalMs, share: total ? g.totalMs / total : 0,
          sessions: g.sessions, winRate: g.winRate
        });
      });
      return U.sortBy(rows, function (r) { return r.ms; }, 'desc');
    },

    /** 距离各等级（用于成就/徽章展示） */
    level: function () {
      var all = Stats._all();
      var hours = all.totalMs / 3600000;
      var lv = Math.floor(Math.sqrt(hours / 2)) + 1;
      var curBase = 2 * Math.pow(lv - 1, 2);
      var nextBase = 2 * Math.pow(lv, 2);
      return {
        level: lv,
        hours: hours,
        progress: U.clamp((hours - curBase) / (nextBase - curBase), 0, 1),
        toNext: Math.max(0, nextBase - hours)
      };
    }
  };

  function weekStart(dayKeyStr) {
    var parts = dayKeyStr.split('-');
    var d = new Date(+parts[0], +parts[1] - 1, +parts[2], 12, 0, 0, 0);
    var dow = (d.getDay() + 6) % 7;      // 周一 = 0
    d.setDate(d.getDate() - dow);
    return U.dayKey(d);
  }

  GH.stats = Stats;
})(window);
