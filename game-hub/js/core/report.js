/* ============================================================================
 * report.js —— 个人数据报告生成器
 * 输出一份完全自包含的 HTML（内联样式与数据，无外部依赖），
 * 可直接双击打开、打印成 PDF、或分享给别人看。
 * ==========================================================================*/
(function (global) {
  'use strict';
  var GH = (global.GameHub = global.GameHub || {});
  var U = GH.util;
  var Stats = GH.stats;
  var Store = GH.store;

  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function barChart(days, opts) {
    opts = opts || {};
    var max = Math.max(1, Math.max.apply(null, days.map(function (d) { return d.ms; })));
    var bars = days.map(function (d) {
      var h = Math.round((d.ms / max) * 100);
      var lbl = d.day.slice(5);
      var cls = d.ms > 0 ? 'bar has' : 'bar';
      return '<div class="' + cls + '" title="' + lbl + ' · ' + U.fmtDuration(d.ms) +
        ' · ' + d.sessions + ' 局">' +
        '<i style="height:' + Math.max(d.ms > 0 ? 3 : 0, h) + '%"></i>' +
        '<span>' + lbl.slice(3) + '</span></div>';
    }).join('');
    return '<div class="chart">' + bars + '</div>';
  }

  function donut(rows) {
    if (!rows.length) return '<p class="muted">暂无数据</p>';
    var total = rows.reduce(function (s, r) { return s + r.ms; }, 0) || 1;
    var acc = 0;
    var stops = rows.map(function (r) {
      var from = (acc / total) * 360;
      acc += r.ms;
      var to = (acc / total) * 360;
      return r.color + ' ' + from.toFixed(2) + 'deg ' + to.toFixed(2) + 'deg';
    }).join(', ');
    var legend = rows.map(function (r) {
      return '<li><i style="background:' + r.color + '"></i>' +
        '<span class="lg-name">' + esc(r.icon + ' ' + r.name) + '</span>' +
        '<span class="lg-val">' + U.fmtDuration(r.ms) + '</span>' +
        '<span class="lg-pct">' + U.fmtPct(r.share) + '</span></li>';
    }).join('');
    return '<div class="donut-wrap"><div class="donut" style="background:conic-gradient(' +
      stops + ')"><div class="donut-hole"><b>' + U.fmtDuration(total) + '</b><span>总时长</span></div></div>' +
      '<ul class="legend">' + legend + '</ul></div>';
  }

  function kpi(label, value, sub) {
    return '<div class="kpi"><span class="kpi-label">' + esc(label) + '</span>' +
      '<b class="kpi-value">' + value + '</b>' +
      (sub ? '<span class="kpi-sub">' + esc(sub) + '</span>' : '') + '</div>';
  }

  function gameSection(id, g, meta) {
    var diffs = Object.keys(g.byDifficulty || {}).map(function (k) {
      return g.byDifficulty[k];
    }).sort(function (a, b) { return b.sessions - a.sessions; });

    var diffRows = diffs.map(function (d) {
      return '<tr><td>' + esc(d.key) + '</td><td>' + d.sessions + '</td>' +
        '<td>' + d.wins + '</td><td>' + U.fmtPct(d.winRate) + '</td>' +
        '<td>' + U.fmtDuration(d.avgMs) + '</td>' +
        '<td>' + (d.bestMs !== null && d.bestMs !== undefined ? U.fmtTime(d.bestMs) : '—') + '</td>' +
        '<td>' + U.fmtNum(d.sessions ? d.moves / d.sessions : 0) + '</td></tr>';
    }).join('');

    var days = Stats.recentDays(id, 30);

    return '<section class="game">' +
      '<h2><i style="background:' + (meta.color || '#5b8cff') + '"></i>' +
      esc((meta.icon || '🎲') + ' ' + (meta.name || id)) + '</h2>' +
      '<div class="kpis">' +
      kpi('游戏时长', U.fmtDuration(g.totalMs), U.fmtPct(g.share) + ' 的总时长') +
      kpi('场次', g.sessions, g.wins + ' 胜 / ' + g.losses + ' 负 / ' + g.abandons + ' 弃') +
      kpi('胜率', U.fmtPct(g.winRate), g.wins + ' / ' + (g.wins + g.losses) + ' 已决') +
      kpi('最高连胜', g.bestStreak, '当前连胜 ' + g.currentStreak) +
      kpi('平均每局', U.fmtTime(g.avgMs), '中位数 ' + (g.medianMs ? U.fmtTime(g.medianMs) : '—')) +
      kpi('最快通关', g.bestMs ? U.fmtTime(g.bestMs) : '—', '') +
      (meta.tracksMoves !== false ? kpi('总移牌', U.fmtNum(g.totalMoves),
        '平均 ' + U.fmtNum(g.avgMoves) + ' / 局') : '') +
      '</div>' +
      (diffRows ? '<h3>难度分布</h3><table><thead><tr><th>难度</th><th>场次</th><th>胜</th>' +
        '<th>胜率</th><th>平均时长</th><th>最快</th><th>平均步数</th></tr></thead><tbody>' +
        diffRows + '</tbody></table>' : '') +
      '<h3>最近 30 天</h3>' + barChart(days) +
      '</section>';
  }

  var Report = {
    /** 生成 HTML 字符串 */
    buildHtml: function (opts) {
      opts = opts || {};
      var overall = Stats.overall();
      var profile = Store.profile();
      var lv = Stats.level();
      var rows = Stats.shareBreakdown();
      var days = Stats.recentDays(null, opts.days || 60);
      var games = Stats.list();
      var unreg = Stats.unregistered();
      var allGames = games.concat(unreg);

      var streakDays = Stats.streakDays();
      var peakDay = days.slice().sort(function (a, b) { return b.ms - a.ms; })[0];

      var last7 = Stats.recentDays(null, 7).reduce(function (s, d) { return s + d.ms; }, 0);
      var prev7 = (function () {
        var all = Stats.overall().daily;
        var s = 0;
        for (var i = 7; i < 14; i++) {
          var d = all[U.dayKeyOffset(-i)];
          if (d) s += d.ms;
        }
        return s;
      })();
      var trend = prev7 > 0 ? (last7 - prev7) / prev7 : null;

      var recent = Store.records().slice(-40).reverse().map(function (r) {
        var meta = Stats.get(r.gameId) || { name: r.gameName, icon: '📦', color: '#7a8699' };
        var res = r.result === 'win' ? '<span class="tag win">胜</span>'
          : r.result === 'loss' ? '<span class="tag loss">负</span>'
            : '<span class="tag quit">弃</span>';
        return '<tr><td>' + U.fmtDateTime(r.endedAt) + '</td>' +
          '<td>' + esc(meta.icon + ' ' + meta.name) + '</td>' +
          '<td>' + esc(r.difficulty || '—') + '</td>' +
          '<td>' + res + (r.cheated ? '<span class="tag cheat">作弊</span>' : '') + '</td>' +
          '<td>' + U.fmtTime(r.durationMs) + '</td>' +
          '<td>' + (r.moves || '—') + '</td></tr>';
      }).join('');

      var now = new Date();
      var title = (profile.name || '玩家') + ' 的游戏数据报告';

      return '<!DOCTYPE html>\n<html lang="zh-CN"><head><meta charset="utf-8">' +
        '<meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<title>' + esc(title) + '</title><style>' + css() + '</style></head><body>' +
        '<div class="wrap">' +

        '<header class="hero">' +
        '<div class="hero-left"><p class="eyebrow">游戏数据报告</p>' +
        '<h1>' + esc(title) + '</h1>' +
        '<p class="muted">生成于 ' + U.fmtDateTime(now) + '　·　' +
        '数据区间 ' + (overall.firstPlayed ? U.fmtDate(overall.firstPlayed) : '—') +
        ' ~ ' + (overall.lastPlayed ? U.fmtDate(overall.lastPlayed) : '—') + '</p></div>' +
        '<div class="level"><div class="lv-badge">Lv.<b>' + lv.level + '</b></div>' +
        '<div class="lv-bar"><i style="width:' + (lv.progress * 100).toFixed(1) + '%"></i></div>' +
        '<p class="muted">再玩 ' + lv.toNext.toFixed(1) + ' 小时升到 Lv.' + (lv.level + 1) + '</p></div>' +
        '</header>' +

        '<section class="kpis big">' +
        kpi('总游戏时长', U.fmtDuration(overall.totalMs), '累计打卡 ' + streakDays + ' 天') +
        kpi('总场次', overall.sessions, '共 ' + allGames.length + ' 种游戏') +
        kpi('总胜场', overall.wins, '负 ' + overall.losses + ' / 弃 ' + overall.abandons) +
        kpi('总胜率', U.fmtPct(overall.winRate), '按已决局计算') +
        kpi('最高连胜', overall.bestStreak, '当前连胜 ' + overall.currentStreak) +
        kpi('平均每局', U.fmtTime(overall.avgMs), '中位数 ' + (overall.medianMs ? U.fmtTime(overall.medianMs) : '—')) +
        kpi('近 7 天', U.fmtDuration(last7), trend === null ? '上周无数据'
          : (trend >= 0 ? '↑ 比上周 ' + U.fmtPct(trend) : '↓ 比上周 ' + U.fmtPct(-trend))) +
        kpi('最投入的一天', peakDay && peakDay.ms ? U.fmtDuration(peakDay.ms) : '—',
          peakDay && peakDay.ms ? peakDay.day : '') +
        '</section>' +

        '<section class="card"><h2>时长分布</h2>' + donut(rows) + '</section>' +

        '<section class="card"><h2>最近 ' + (opts.days || 60) + ' 天游玩时长</h2>' +
        barChart(days) + '</section>' +

        '<section class="card"><h2>各游戏明细</h2>' +
        allGames.map(function (meta) {
          var g = Stats.forGame(meta.id);
          if (!g.sessions) return '';
          return gameSection(meta.id, g, meta);
        }).join('') + '</section>' +

        '<section class="card"><h2>最近对局</h2>' +
        '<table><thead><tr><th>时间</th><th>游戏</th><th>难度</th><th>结果</th>' +
        '<th>时长</th><th>步数</th></tr></thead><tbody>' + recent + '</tbody></table></section>' +

        '<footer class="muted">由本地游戏器生成 · 全部数据保存在你这台设备的浏览器中</footer>' +
        '</div></body></html>';
    },

    /** 生成 Markdown 版本，便于贴到别处 */
    buildMarkdown: function () {
      var o = Stats.overall();
      var rows = Stats.shareBreakdown();
      var lines = [];
      lines.push('# 游戏数据报告');
      lines.push('');
      lines.push('- 总游戏时长：' + U.fmtDuration(o.totalMs));
      lines.push('- 总场次：' + o.sessions);
      lines.push('- 总胜场：' + o.wins + '　总负场：' + o.losses + '　弃局：' + o.abandons);
      lines.push('- 总胜率：' + U.fmtPct(o.winRate));
      lines.push('- 最高连胜：' + o.bestStreak + '　当前连胜：' + o.currentStreak);
      lines.push('- 平均每局时长：' + U.fmtTime(o.avgMs));
      lines.push('');
      lines.push('## 各游戏占比');
      lines.push('');
      lines.push('| 游戏 | 时长 | 占比 | 场次 | 胜率 | 最高连胜 |');
      lines.push('|---|---|---|---|---|---|');
      rows.forEach(function (r) {
        var g = Stats.forGame(r.id);
        lines.push('| ' + r.icon + ' ' + r.name + ' | ' + U.fmtDuration(r.ms) + ' | ' +
          U.fmtPct(r.share) + ' | ' + r.sessions + ' | ' + U.fmtPct(r.winRate) + ' | ' +
          g.bestStreak + ' |');
      });
      return lines.join('\n');
    },

    download: function () {
      var html = Report.buildHtml();
      var name = '游戏数据报告_' + U.dayKey() + '.html';
      U.download(name, html, 'text/html');
      return name;
    },

    /** 新窗口打开预览 */
    preview: function () {
      var w = global.open('', '_blank');
      if (!w) { U.toast('浏览器拦截了新窗口，请改用「导出报告」', 'warn', 3000); return null; }
      w.document.open();
      w.document.write(Report.buildHtml());
      w.document.close();
      return w;
    }
  };

  function css() {
    return [
      ':root{--bg:#0f1218;--card:#171b23;--line:#262c38;--fg:#e8ecf3;--muted:#8a93a6;',
      '--accent:#5b8cff;--win:#3ddc97;--loss:#ff6b6b;--quit:#f5a524;}',
      '*{box-sizing:border-box}',
      'body{margin:0;background:var(--bg);color:var(--fg);',
      'font:15px/1.65 -apple-system,"Segoe UI","Microsoft YaHei",system-ui,sans-serif;}',
      '.wrap{max-width:1080px;margin:0 auto;padding:40px 24px 80px}',
      '.muted{color:var(--muted);font-size:13px}',
      '.hero{display:flex;justify-content:space-between;align-items:flex-end;gap:24px;',
      'flex-wrap:wrap;padding-bottom:24px;border-bottom:1px solid var(--line);margin-bottom:28px}',
      '.eyebrow{color:var(--accent);letter-spacing:.18em;font-size:12px;margin:0 0 6px;text-transform:uppercase}',
      'h1{margin:0 0 6px;font-size:30px;letter-spacing:-.01em}',
      'h2{font-size:17px;margin:0 0 16px;display:flex;align-items:center;gap:9px}',
      'h2 i{width:11px;height:11px;border-radius:3px;display:inline-block}',
      'h3{font-size:13px;color:var(--muted);margin:22px 0 10px;font-weight:600;',
      'letter-spacing:.06em;text-transform:uppercase}',
      '.level{text-align:right;min-width:200px}',
      '.lv-badge{font-size:13px;color:var(--muted)}',
      '.lv-badge b{font-size:26px;color:var(--fg);margin-left:4px}',
      '.lv-bar{height:6px;border-radius:99px;background:#232936;overflow:hidden;margin:8px 0}',
      '.lv-bar i{display:block;height:100%;background:linear-gradient(90deg,#5b8cff,#8f6bff);border-radius:99px}',
      '.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin:0 0 24px}',
      '.kpi{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px 16px}',
      '.kpi-label{display:block;color:var(--muted);font-size:12px}',
      '.kpi-value{display:block;font-size:22px;font-weight:650;margin:5px 0 2px;letter-spacing:-.01em}',
      '.kpi-sub{display:block;color:var(--muted);font-size:12px}',
      '.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:22px;margin-bottom:18px}',
      '.game{border-top:1px solid var(--line);padding-top:20px;margin-top:20px}',
      '.game:first-child{border-top:0;padding-top:0;margin-top:0}',
      '.chart{display:flex;align-items:flex-end;gap:2px;height:130px;margin-top:8px}',
      '.bar{flex:1;height:100%;display:flex;flex-direction:column;justify-content:flex-end;',
      'align-items:center;position:relative;min-width:3px}',
      '.bar i{display:block;width:100%;background:#2b3346;border-radius:3px 3px 0 0;transition:.2s}',
      '.bar.has i{background:linear-gradient(180deg,#5b8cff,#3a63c8)}',
      '.bar span{position:absolute;bottom:-18px;font-size:9px;color:var(--muted);white-space:nowrap}',
      '.bar:nth-child(5n+1) span{opacity:1}',
      '.bar span{opacity:0}',
      '.donut-wrap{display:flex;gap:28px;align-items:center;flex-wrap:wrap}',
      '.donut{width:180px;height:180px;border-radius:50%;flex:none;position:relative}',
      '.donut-hole{position:absolute;inset:26px;border-radius:50%;background:var(--card);',
      'display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1.3}',
      '.donut-hole b{font-size:15px}.donut-hole span{font-size:11px;color:var(--muted)}',
      '.legend{list-style:none;margin:0;padding:0;flex:1;min-width:260px}',
      '.legend li{display:flex;align-items:center;gap:10px;padding:6px 0;font-size:13px;',
      'border-bottom:1px dashed rgba(255,255,255,.05)}',
      '.legend i{width:10px;height:10px;border-radius:3px;flex:none}',
      '.lg-name{flex:1}.lg-val{color:var(--muted);font-variant-numeric:tabular-nums}',
      '.lg-pct{width:56px;text-align:right;font-variant-numeric:tabular-nums}',
      'table{width:100%;border-collapse:collapse;font-size:13px}',
      'th{text-align:left;color:var(--muted);font-weight:600;font-size:12px;',
      'padding:8px 10px;border-bottom:1px solid var(--line)}',
      'td{padding:8px 10px;border-bottom:1px solid rgba(255,255,255,.045);',
      'font-variant-numeric:tabular-nums}',
      '.tag{display:inline-block;padding:1px 7px;border-radius:6px;font-size:11px;margin-right:4px}',
      '.tag.win{background:rgba(61,220,151,.15);color:var(--win)}',
      '.tag.loss{background:rgba(255,107,107,.15);color:var(--loss)}',
      '.tag.quit{background:rgba(245,165,36,.15);color:var(--quit)}',
      '.tag.cheat{background:rgba(143,107,255,.18);color:#a98cff}',
      'footer{text-align:center;padding-top:26px;border-top:1px solid var(--line);margin-top:26px}',
      '@media print{body{background:#fff;color:#111}.card,.kpi{background:#fff;border-color:#ddd}',
      '.muted,.kpi-label,.kpi-sub{color:#666}.donut-hole{background:#fff}}',
      '@media(max-width:620px){.hero{flex-direction:column;align-items:flex-start}.level{text-align:left}}'
    ].join('');
  }

  GH.report = Report;
})(window);
