/* ============================================================================
 * store.js —— 持久化层（数据与代码解耦的关键）
 *
 * 设计要点：
 *  1. 所有数据放在一个带 schemaVersion 的 JSON 对象里，存 localStorage。
 *  2. 采用「追加式事件日志」：每局结束往 log 里 push 一条记录，聚合量随时可重算。
 *     -> 这意味着你以后改了 HTML/JS、加了新游戏，历史数据一律继承，不需要迁移。
 *  3. 存储键名固定，与文件路径无关，换目录/换文件名数据都还在。
 *  4. 自动备份：每次写入保留最近 5 个快照，误操作可回滚。
 * ==========================================================================*/
(function (global) {
  'use strict';
  var GH = (global.GameHub = global.GameHub || {});
  var U = GH.util;

  var KEY_MAIN = 'gamehub.data.v1';
  var KEY_BACKUP = 'gamehub.backup.v1';
  var KEY_CSS = 'gamehub.customCss.v1';
  var SCHEMA = 1;
  var BACKUP_KEEP = 5;

  /* ------------------------------------------------------ 默认数据结构 --- */

  function defaultData() {
    return {
      schemaVersion: SCHEMA,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      profile: {
        name: '玩家',
        avatar: '',
        signature: ''
      },
      settings: {
        scale: 1,                 // 画面缩放比例
        theme: 'dark',            // dark | light
        accent: '#5b8cff',
        pauseOnHidden: true,      // 切标签页自动暂停计时
        pauseOnBlur: true,        // 窗口失焦自动暂停
        sound: false,
        autoSaveSlots: true,      // 退出/切游戏时自动写入自动存档槽
        animations: true,
        reducedMotion: false,
        customCssEnabled: true
      },
      /** 每局结束后追加的记录（唯一真相来源） */
      records: [],
      /** 每个游戏自己的长期数据（存档槽、自定义设置、成就等） */
      gameData: {},
      /** 当前进行中的对局快照，用于刷新/崩溃后恢复 */
      activeSession: null,
      /** 统计口径：是否把作弊过的对局计入统计 */
      countCheated: true
    };
  }

  /* -------------------------------------------------------------- 迁移 --- */

  var MIGRATIONS = {
    // 示例：1 -> 2 的迁移写在这里。当前 schema=1，无需迁移。
    // 2: function (d) { d.foo = d.foo || []; return d; }
  };

  function migrate(data) {
    var v = data.schemaVersion || 0;
    while (v < SCHEMA) {
      var next = v + 1;
      if (MIGRATIONS[next]) data = MIGRATIONS[next](data) || data;
      data.schemaVersion = next;
      v = next;
    }
    return data;
  }

  /** 补齐缺失字段（新增设置项时老数据不会崩） */
  function reconcile(data) {
    var def = defaultData();
    data.profile = Object.assign({}, def.profile, data.profile || {});
    data.settings = Object.assign({}, def.settings, data.settings || {});
    data.records = Array.isArray(data.records) ? data.records : [];
    data.gameData = data.gameData && typeof data.gameData === 'object' ? data.gameData : {};
    if (typeof data.countCheated !== 'boolean') data.countCheated = true;
    return data;
  }

  /* ------------------------------------------------------------ 读写 --- */

  var cache = null;
  var listeners = [];
  var writeTimer = null;
  var backupCounter = 0;

  function readRaw(key) {
    try {
      var s = global.localStorage.getItem(key);
      return s ? JSON.parse(s) : null;
    } catch (e) {
      console.warn('[store] 读取失败', key, e);
      return null;
    }
  }

  function writeRaw(key, obj) {
    try {
      global.localStorage.setItem(key, JSON.stringify(obj));
      return true;
    } catch (e) {
      console.error('[store] 写入失败（可能是容量已满）', e);
      U.toast('保存失败：浏览器存储空间可能已满', 'error', 4000);
      return false;
    }
  }

  function load() {
    if (cache) return cache;
    var raw = readRaw(KEY_MAIN);
    if (!raw) {
      // 尝试从备份恢复
      var bk = readRaw(KEY_BACKUP);
      if (bk && bk.length) {
        raw = bk[bk.length - 1].data;
        console.warn('[store] 主数据缺失，已从最近的备份恢复');
        U.toast('已从备份恢复数据', 'warn', 3000);
      }
    }
    cache = reconcile(migrate(raw || defaultData()));
    return cache;
  }

  function persist(immediate) {
    var data = load();
    data.updatedAt = Date.now();
    function doWrite() {
      writeTimer = null;
      // 每次落盘前把当前状态压入备份环
      if (++backupCounter % 5 === 0 || immediate === 'backup') {
        var bks = readRaw(KEY_BACKUP) || [];
        bks.push({ t: Date.now(), data: JSON.parse(JSON.stringify(data)) });
        while (bks.length > BACKUP_KEEP) bks.shift();
        writeRaw(KEY_BACKUP, bks);
      }
      writeRaw(KEY_MAIN, data);
      listeners.forEach(function (fn) { try { fn(data); } catch (e) { console.error(e); } });
    }
    if (immediate) { if (writeTimer) clearTimeout(writeTimer); doWrite(); }
    else if (!writeTimer) writeTimer = setTimeout(doWrite, 400);
  }

  /* ------------------------------------------------------------ API --- */

  var Store = {
    SCHEMA: SCHEMA,
    defaultData: defaultData,

    /** 整个数据对象（直接改，改完记得 save()） */
    data: function () { return load(); },

    settings: function () { return load().settings; },
    profile: function () { return load().profile; },

    save: function (immediate) { persist(immediate); },
    saveNow: function () { persist(true); },
    saveWithBackup: function () { persist('backup'); },

    onChange: function (fn) {
      listeners.push(fn);
      return function () { listeners = listeners.filter(function (f) { return f !== fn; }); };
    },

    /* --- 对局记录 --- */

    /**
     * 追加一局记录并落盘。
     * @param {Object} rec
     *   gameId, gameName, startedAt, endedAt, durationMs(有效游戏时长),
     *   result: 'win'|'loss'|'abandon', difficulty, moves, extra, cheated
     */
    addRecord: function (rec) {
      var data = load();
      var full = Object.assign({
        id: U.uid('rec'),
        gameId: 'unknown',
        gameName: '未知游戏',
        startedAt: Date.now(),
        endedAt: Date.now(),
        durationMs: 0,
        result: 'abandon',
        difficulty: '',
        moves: 0,
        cheated: false,
        cheatsUsed: [],
        extra: {}
      }, rec);
      if (!full.endedAt) full.endedAt = Date.now();
      if (!full.durationMs && full.startedAt) full.durationMs = full.endedAt - full.startedAt;
      data.records.push(full);
      persist(true);
      return full;
    },

    records: function (gameId) {
      var list = load().records;
      if (!gameId) return list;
      return list.filter(function (r) { return r.gameId === gameId; });
    },

    /* --- 每游戏私有数据（存档槽等） --- */

    gameData: function (gameId, defaults) {
      var data = load();
      if (!data.gameData[gameId]) {
        data.gameData[gameId] = defaults ? U.clone(defaults) : {};
      } else if (defaults) {
        // 浅补齐：新版本新增的字段自动获得默认值
        for (var k in defaults) {
          if (!Object.prototype.hasOwnProperty.call(data.gameData[gameId], k)) {
            data.gameData[gameId][k] = U.clone(defaults[k]);
          }
        }
      }
      return data.gameData[gameId];
    },

    setGameData: function (gameId, value) {
      load().gameData[gameId] = value;
      persist();
      return value;
    },

    /* --- 进行中的对局（刷新恢复用） --- */

    setActiveSession: function (session) {
      load().activeSession = session;
      persist(true);
    },
    getActiveSession: function () { return load().activeSession; },
    clearActiveSession: function () { load().activeSession = null; persist(true); },

    /* --- 导入 / 导出 / 重置 --- */

    exportAll: function () {
      return JSON.stringify({
        __gamehub: true,
        exportedAt: Date.now(),
        data: load()
      }, null, 2);
    },

    /** merge=true 时合并记录（按 id 去重），false 时完全覆盖 */
    importAll: function (jsonText, merge) {
      var parsed;
      try { parsed = JSON.parse(jsonText); }
      catch (e) { throw new Error('不是合法的 JSON 文件'); }
      var incoming = parsed.__gamehub ? parsed.data : parsed;
      if (!incoming || typeof incoming !== 'object' || !Array.isArray(incoming.records)) {
        throw new Error('文件格式不正确：缺少 records 字段');
      }
      incoming = reconcile(migrate(incoming));

      if (!merge) {
        cache = incoming;
        persist(true);
        return { mode: 'replace', count: incoming.records.length };
      }

      var data = load();
      var seen = {};
      data.records.forEach(function (r) { seen[r.id] = true; });
      var added = 0;
      incoming.records.forEach(function (r) {
        if (!seen[r.id]) { data.records.push(r); seen[r.id] = true; added++; }
      });
      // 合并每游戏数据：以已有为准，缺失的补上
      for (var g in incoming.gameData) {
        if (!data.gameData[g]) data.gameData[g] = incoming.gameData[g];
      }
      persist(true);
      return { mode: 'merge', count: added };
    },

    reset: function (what) {
      var data = load();
      if (what === 'all') {
        cache = defaultData();
      } else if (what === 'records') {
        data.records = [];
        data.activeSession = null;
      } else if (what === 'game') {
        // 由调用方处理
      }
      persist(true);
    },

    resetGame: function (gameId) {
      var data = load();
      data.records = data.records.filter(function (r) { return r.gameId !== gameId; });
      delete data.gameData[gameId];
      if (data.activeSession && data.activeSession.gameId === gameId) data.activeSession = null;
      persist(true);
    },

    /* --- 备份 --- */

    listBackups: function () {
      return (readRaw(KEY_BACKUP) || []).map(function (b) {
        return { t: b.t, records: (b.data.records || []).length };
      });
    },

    restoreBackup: function (index) {
      var bks = readRaw(KEY_BACKUP) || [];
      if (!bks[index]) throw new Error('备份不存在');
      // 回滚前先把现状也存一份，防止误点
      var cur = load();
      bks.push({ t: Date.now(), data: JSON.parse(JSON.stringify(cur)) });
      while (bks.length > BACKUP_KEEP) bks.shift();
      writeRaw(KEY_BACKUP, bks);
      cache = reconcile(migrate(bks[index].data));
      persist(true);
    },

    /* --- 自定义 CSS --- */

    getCustomCss: function () {
      try { return global.localStorage.getItem(KEY_CSS) || ''; } catch (e) { return ''; }
    },
    setCustomCss: function (css) {
      try {
        global.localStorage.setItem(KEY_CSS, css || '');
        return true;
      } catch (e) {
        U.toast('自定义 CSS 保存失败（长度可能超限）', 'error', 3000);
        return false;
      }
    }
  };

  GH.store = Store;
})(window);
