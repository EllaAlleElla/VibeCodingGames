/* ============================================================================
 * util.js —— 基础工具层
 * DOM 助手 / 时间格式化 / 事件总线 / Toast / 模态框 / 文件读写
 * 无任何外部依赖，纯本地运行。
 * ==========================================================================*/
(function (global) {
  'use strict';
  var GH = (global.GameHub = global.GameHub || {});
  var U = (GH.util = {});

  /* ---------------------------------------------------------------- DOM --- */

  U.$ = function (sel, root) { return (root || document).querySelector(sel); };
  U.$$ = function (sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  };

  /**
   * U.el('div', {class:'x', onclick:fn, dataset:{a:1}}, [child, 'text'])
   */
  U.el = function (tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      for (var k in attrs) {
        if (!Object.prototype.hasOwnProperty.call(attrs, k)) continue;
        var v = attrs[k];
        if (v === null || v === undefined || v === false) continue;
        if (k === 'class' || k === 'className') node.className = v;
        else if (k === 'text') node.textContent = v;
        else if (k === 'html') node.innerHTML = v;
        else if (k === 'style' && typeof v === 'object') {
          for (var s in v) node.style.setProperty(s, v[s]);
        } else if (k === 'dataset' && typeof v === 'object') {
          for (var d in v) node.dataset[d] = v[d];
        } else if (k.slice(0, 2) === 'on' && typeof v === 'function') {
          node.addEventListener(k.slice(2).toLowerCase(), v);
        } else if (v === true) node.setAttribute(k, '');
        else node.setAttribute(k, v);
      }
    }
    U.append(node, children);
    return node;
  };

  U.append = function (parent, children) {
    if (children === null || children === undefined) return parent;
    if (!Array.isArray(children)) children = [children];
    for (var i = 0; i < children.length; i++) {
      var c = children[i];
      if (c === null || c === undefined || c === false) continue;
      parent.appendChild(typeof c === 'string' || typeof c === 'number'
        ? document.createTextNode(String(c)) : c);
    }
    return parent;
  };

  U.clear = function (node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
    return node;
  };

  /** 事件委托 */
  U.delegate = function (root, eventName, selector, handler) {
    root.addEventListener(eventName, function (e) {
      var t = e.target;
      while (t && t !== root) {
        if (t.matches && t.matches(selector)) { handler.call(t, e, t); return; }
        t = t.parentNode;
      }
    });
  };

  /* --------------------------------------------------------- 时间/数字 --- */

  function pad(n, w) {
    n = Math.floor(Math.abs(n));
    var s = String(n);
    while (s.length < (w || 2)) s = '0' + s;
    return s;
  }
  U.pad = pad;

  /** 123456 -> "02:03"（分:秒，超过 1 小时只显示总分钟） */
  U.fmtTime = function (ms) {
    ms = Math.max(0, ms | 0);
    var total = Math.floor(ms / 1000);
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    return h > 0 ? h + ':' + pad(m) + ':' + pad(s) : pad(m) + ':' + pad(s);
  };

  /** "1:23:45" / "23:45" */
  U.fmtClock = function (ms) {
    ms = Math.max(0, ms | 0);
    var total = Math.floor(ms / 1000);
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    return h + ':' + pad(m) + ':' + pad(s);
  };

  /** 人类可读："3 小时 12 分" / "12 分 05 秒" / "42 秒" */
  U.fmtDuration = function (ms) {
    ms = Math.max(0, ms | 0);
    var total = Math.floor(ms / 1000);
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    if (h > 0) return h + ' 小时 ' + (m > 0 ? m + ' 分' : '');
    if (m > 0) return m + ' 分 ' + pad(s) + ' 秒';
    return s + ' 秒';
  };

  /** 相对时间："3 分钟前" */
  U.fmtAgo = function (ts) {
    if (!ts) return '—';
    var d = Date.now() - ts;
    if (d < 45000) return '刚刚';
    if (d < 3600000) return Math.floor(d / 60000) + ' 分钟前';
    if (d < 86400000) return Math.floor(d / 3600000) + ' 小时前';
    if (d < 86400000 * 30) return Math.floor(d / 86400000) + ' 天前';
    return U.fmtDate(ts);
  };

  U.fmtDate = function (ts) {
    var d = ts instanceof Date ? ts : new Date(ts);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  };

  U.fmtDateTime = function (ts) {
    var d = ts instanceof Date ? ts : new Date(ts);
    return U.fmtDate(d) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  };

  /** 本地日期键 YYYY-MM-DD（不用 toISOString，避免时区错位） */
  U.dayKey = function (ts) {
    var d = ts === undefined ? new Date() : (ts instanceof Date ? ts : new Date(ts));
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  };

  U.dayKeyOffset = function (offsetDays) {
    var d = new Date();
    d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() + offsetDays);
    return U.dayKey(d);
  };

  U.fmtPct = function (v, digits) {
    if (!isFinite(v)) return '—';
    return (v * 100).toFixed(digits === undefined ? 1 : digits) + '%';
  };

  U.fmtNum = function (n) {
    if (n === null || n === undefined || !isFinite(n)) return '—';
    return String(Math.round(n * 100) / 100).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  };

  U.clamp = function (v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); };

  U.uid = function (prefix) {
    return (prefix || 'id') + '-' + Date.now().toString(36) + '-' +
      Math.random().toString(36).slice(2, 8);
  };

  /* --------------------------------------------------------- 深拷贝等 --- */

  U.clone = function (obj) {
    if (obj === null || typeof obj !== 'object') return obj;
    if (global.structuredClone) {
      try { return global.structuredClone(obj); } catch (e) { /* fallthrough */ }
    }
    if (obj instanceof Date) return new Date(obj.getTime());
    if (Array.isArray(obj)) {
      var a = new Array(obj.length);
      for (var i = 0; i < obj.length; i++) a[i] = U.clone(obj[i]);
      return a;
    }
    var o = {};
    for (var k in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, k)) o[k] = U.clone(obj[k]);
    }
    return o;
  };

  U.deepEqual = function (a, b) {
    if (a === b) return true;
    if (typeof a !== typeof b) return false;
    if (a === null || b === null || typeof a !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    var ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (var i = 0; i < ka.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(b, ka[i])) return false;
      if (!U.deepEqual(a[ka[i]], b[ka[i]])) return false;
    }
    return true;
  };

  /** 稳定字符串化，用于快照去重 */
  U.stableStringify = function (v) {
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(U.stableStringify).join(',') + ']';
    var keys = Object.keys(v).sort();
    return '{' + keys.map(function (k) {
      return JSON.stringify(k) + ':' + U.stableStringify(v[k]);
    }).join(',') + '}';
  };

  /* ---------------------------------------------------------- 文件 IO --- */

  U.download = function (filename, text, mime) {
    var blob = new Blob([text], { type: (mime || 'text/plain') + ';charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = U.el('a', { href: url, download: filename });
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 200);
  };

  U.pickFile = function (accept) {
    return new Promise(function (resolve, reject) {
      var input = U.el('input', { type: 'file', accept: accept || '*/*', style: { display: 'none' } });
      document.body.appendChild(input);
      var settled = false;
      input.addEventListener('change', function () {
        var f = input.files && input.files[0];
        if (!f) { cleanup(); reject(new Error('未选择文件')); return; }
        var r = new FileReader();
        r.onload = function () { settled = true; cleanup(); resolve({ name: f.name, text: String(r.result) }); };
        r.onerror = function () { settled = true; cleanup(); reject(r.error || new Error('读取失败')); };
        r.readAsText(f, 'utf-8');
      });
      global.addEventListener('focus', function once() {
        global.removeEventListener('focus', once);
        setTimeout(function () {
          if (!settled && (!input.files || !input.files.length)) { cleanup(); reject(new Error('取消')); }
        }, 500);
      });
      function cleanup() { if (input.parentNode) input.parentNode.removeChild(input); }
      input.click();
    });
  };

  U.copyText = function (text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      var ta = U.el('textarea', { style: { position: 'fixed', opacity: '0', top: '0' } });
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); resolve(); }
      catch (e) { reject(e); }
      finally { document.body.removeChild(ta); }
    });
  };

  /* --------------------------------------------------------- 事件总线 --- */

  U.Bus = function () {
    var map = {};
    return {
      on: function (name, fn) {
        (map[name] = map[name] || []).push(fn);
        var self = this;
        return function () { self.off(name, fn); };
      },
      off: function (name, fn) {
        if (!map[name]) return;
        map[name] = map[name].filter(function (f) { return f !== fn; });
      },
      emit: function (name, payload) {
        var list = map[name];
        if (!list) return;
        list.slice().forEach(function (f) {
          try { f(payload); } catch (e) { console.error('[bus:' + name + ']', e); }
        });
      }
    };
  };

  /* ------------------------------------------------------------- Toast --- */

  var toastRoot = null;
  U.toast = function (msg, kind, ms) {
    if (!toastRoot) toastRoot = U.$('#hub-toast-root') || document.body;
    var t = U.el('div', { class: 'hub-toast hub-toast--' + (kind || 'info') }, [
      U.el('span', { class: 'hub-toast__dot' }),
      U.el('span', { text: String(msg) })
    ]);
    toastRoot.appendChild(t);
    requestAnimationFrame(function () { t.classList.add('is-in'); });
    setTimeout(function () {
      t.classList.remove('is-in');
      setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 320);
    }, ms || 2200);
  };

  /* ------------------------------------------------------------ 模态框 --- */

  U.modal = function (opts) {
    opts = opts || {};
    var root = U.$('#hub-modal-root') || document.body;
    var body = U.el('div', { class: 'hub-modal__body' });
    if (typeof opts.body === 'string') body.innerHTML = opts.body;
    else if (opts.body) U.append(body, opts.body);

    var footer = null;
    if (opts.actions && opts.actions.length) {
      footer = U.el('div', { class: 'hub-modal__foot' });
      opts.actions.forEach(function (a) {
        footer.appendChild(U.el('button', {
          class: 'hub-btn ' + (a.kind ? 'hub-btn--' + a.kind : ''),
          text: a.label,
          onclick: function () {
            if (!a.onClick || a.onClick(api) !== false) api.close();
          }
        }));
      });
    }

    var panel = U.el('div', {
      class: 'hub-modal__panel ' + (opts.className || ''),
      style: opts.width ? { maxWidth: opts.width } : null
    }, [
      U.el('header', { class: 'hub-modal__head' }, [
        U.el('h2', { text: opts.title || '' }),
        U.el('button', { class: 'hub-icon-btn', title: '关闭 (Esc)', text: '✕', onclick: function () { api.close(); } })
      ]),
      body,
      footer
    ]);

    var back = U.el('div', { class: 'hub-modal' }, [panel]);
    back.addEventListener('mousedown', function (e) {
      if (e.target === back && opts.dismissable !== false) api.close();
    });

    var closed = false;
    var api = {
      el: panel,
      body: body,
      close: function () {
        if (closed) return;
        closed = true;
        back.classList.remove('is-in');
        setTimeout(function () { if (back.parentNode) back.parentNode.removeChild(back); }, 200);
        document.removeEventListener('keydown', onKey, true);
        if (opts.onClose) opts.onClose();
      },
      setTitle: function (t) { panel.querySelector('h2').textContent = t; }
    };

    function onKey(e) {
      if (e.key === 'Escape' && opts.dismissable !== false) {
        e.stopPropagation();
        api.close();
      }
    }
    document.addEventListener('keydown', onKey, true);

    root.appendChild(back);
    requestAnimationFrame(function () { back.classList.add('is-in'); });
    if (opts.onOpen) opts.onOpen(api);
    return api;
  };

  U.confirm = function (title, message, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      U.modal({
        title: title,
        width: '420px',
        body: U.el('p', { class: 'hub-muted', text: message }),
        actions: [
          { label: opts.cancelLabel || '取消', onClick: function () { resolve(false); } },
          {
            label: opts.okLabel || '确定', kind: opts.danger ? 'danger' : 'primary',
            onClick: function () { resolve(true); }
          }
        ],
        onClose: function () { resolve(false); }
      });
    });
  };

  U.prompt = function (title, initial, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var input = U.el('input', {
        class: 'hub-input', type: 'text', value: initial || '',
        placeholder: opts.placeholder || ''
      });
      var m = U.modal({
        title: title, width: '420px',
        body: U.el('div', {}, [input]),
        actions: [
          { label: '取消', onClick: function () { resolve(null); } },
          {
            label: '确定', kind: 'primary',
            onClick: function () { resolve(input.value); }
          }
        ],
        onClose: function () { resolve(null); },
        onOpen: function () { setTimeout(function () { input.focus(); input.select(); }, 30); }
      });
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); var v = input.value; m.close(); resolve(v); }
      });
    });
  };

  /* -------------------------------------------------- 一个极小的排序 --- */

  U.sortBy = function (arr, keyFn, dir) {
    var d = dir === 'desc' ? -1 : 1;
    return arr.slice().sort(function (a, b) {
      var ka = keyFn(a), kb = keyFn(b);
      if (ka === kb) return 0;
      return ka > kb ? d : -d;
    });
  };

  U.sum = function (arr, fn) {
    return arr.reduce(function (s, x) { return s + (fn ? fn(x) : x); }, 0);
  };
})(window);
