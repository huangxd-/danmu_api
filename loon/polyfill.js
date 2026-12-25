/* danmu_api Loon 插件 polyfill（构建时作为 banner 注入 bundle 头部）
 * Loon 的 JavaScriptCore 环境只保证 Promise/JSON/Date/Uint8Array/setTimeout 等基础能力，
 * URL/URLSearchParams/TextEncoder/Headers/Response/AbortController 等均未在官方文档中承诺。
 * 这里只在缺失时注入，避免覆盖 Loon 未来提供的原生实现。
 * 与 Forward 的 custom-polyfill 不同：Loon 有真实 setTimeout，不注入假定时器；
 * 但 Loon 的 setInterval 文档注明只执行一次，故用 setTimeout 链实现可重复的 setInterval。
 */
(function () {
  var g = typeof globalThis !== 'undefined' ? globalThis : this;
  g.__LOON_PLUGIN__ = true;

  function define(name, value) {
    if (typeof g[name] === 'undefined') {
      try { g[name] = value; } catch (e) { /* 只读全局时忽略 */ }
    }
    return g[name];
  }

  // ---------- console：Loon 只文档化了 console.log，补齐其余级别并合并多参数 ----------
  if (typeof g.console === 'undefined') g.console = { log: function () {} };
  var nativeLog = typeof g.console.log === 'function' ? g.console.log.bind(g.console) : function () {};
  function formatArg(arg) {
    if (typeof arg === 'string') return arg;
    if (arg instanceof Error) return arg.stack || arg.message;
    try { return JSON.stringify(arg); } catch (e) { return String(arg); }
  }
  g.console.log = function () {
    var args = Array.prototype.slice.call(arguments);
    if (args.length <= 1) return nativeLog(args[0]);
    return nativeLog(args.map(formatArg).join(' '));
  };
  ['info', 'warn', 'error', 'debug'].forEach(function (level) {
    if (typeof g.console[level] !== 'function') {
      g.console[level] = function () {
        var args = Array.prototype.slice.call(arguments);
        return nativeLog('[' + level + '] ' + args.map(formatArg).join(' '));
      };
    }
  });

  // ---------- process：env 由 runtime-entry 与持久化配置同步；无 versions.node，避免被误判为 Node ----------
  define('process', {
    env: {},
    pid: 0,
    platform: 'loon',
    argv: [],
    versions: {},
    cwd: function () { return '/'; },
    nextTick: function (fn) { Promise.resolve().then(fn); },
    memoryUsage: function () { return { rss: 0, heapTotal: 0, heapUsed: 0, external: 0, arrayBuffers: 0 }; },
  });
  if (g.process && typeof g.process.nextTick !== 'function') {
    g.process.nextTick = function (fn) { Promise.resolve().then(fn); };
  }

  define('queueMicrotask', function (fn) { Promise.resolve().then(fn); });
  if (typeof g.clearTimeout !== 'function') g.clearTimeout = function () {};

  // Loon 原生 setInterval 只触发一次；用 setTimeout 链模拟重复执行，clearInterval 同步接管。
  var intervalSeq = 0;
  var intervalTimers = {};
  g.setInterval = function (fn, delay) {
    var args = Array.prototype.slice.call(arguments, 2);
    var id = ++intervalSeq;
    var state = { cancelled: false, timer: null };
    intervalTimers[id] = state;
    var tick = function () {
      if (state.cancelled) return;
      try { fn.apply(null, args); } catch (e) { /* 定时任务异常不中断后续周期 */ }
      if (!state.cancelled) state.timer = setTimeout(tick, delay);
    };
    state.timer = setTimeout(tick, delay);
    return id;
  };
  g.clearInterval = function (id) {
    var state = intervalTimers[id];
    if (state) {
      state.cancelled = true;
      if (state.timer !== null && typeof g.clearTimeout === 'function') {
        try { g.clearTimeout(state.timer); } catch (e) {}
      }
      delete intervalTimers[id];
    }
  };

  // ---------- UTF-8 编解码 ----------
  function utf8Encode(str) {
    var bytes = [];
    var s = String(str);
    for (var i = 0; i < s.length; i++) {
      var code = s.charCodeAt(i);
      if (code < 0x80) {
        bytes.push(code);
      } else if (code < 0x800) {
        bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) {
        var next = s.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          var cp = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
          bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
          i++;
        } else {
          bytes.push(0xef, 0xbf, 0xbd);
        }
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        bytes.push(0xef, 0xbf, 0xbd);
      } else {
        bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      }
    }
    return new Uint8Array(bytes);
  }

  function utf8Decode(bytes, fatal) {
    var out = '';
    var i = 0;
    while (i < bytes.length) {
      var b = bytes[i];
      var cp;
      var extra;
      if (b < 0x80) { cp = b; extra = 0; }
      else if ((b & 0xe0) === 0xc0) { cp = b & 0x1f; extra = 1; }
      else if ((b & 0xf0) === 0xe0) { cp = b & 0x0f; extra = 2; }
      else if ((b & 0xf8) === 0xf0) { cp = b & 0x07; extra = 3; }
      else {
        if (fatal) throw new TypeError('Invalid UTF-8 sequence');
        out += '\ufffd'; i++; continue;
      }
      if (i + extra >= bytes.length) {
        if (fatal) throw new TypeError('Incomplete UTF-8 sequence');
        out += '\ufffd';
        break;
      }
      var valid = true;
      for (var j = 1; j <= extra; j++) {
        var cb = bytes[i + j];
        if ((cb & 0xc0) !== 0x80) { valid = false; break; }
        cp = (cp << 6) | (cb & 0x3f);
      }
      if (!valid || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
        if (fatal) throw new TypeError('Invalid UTF-8 sequence');
        out += '\ufffd'; i++; continue;
      }
      i += extra + 1;
      if (cp < 0x10000) {
        out += String.fromCharCode(cp);
      } else {
        cp -= 0x10000;
        out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
      }
    }
    return out;
  }

  function TextEncoderPolyfill() {}
  TextEncoderPolyfill.prototype.encode = function (str) { return utf8Encode(str == null ? '' : str); };
  TextEncoderPolyfill.prototype.encodeInto = function (str, dest) {
    var bytes = utf8Encode(str == null ? '' : str);
    var written = Math.min(bytes.length, dest.length);
    dest.set(bytes.subarray(0, written));
    return { read: String(str == null ? '' : str).length, written: written };
  };
  define('TextEncoder', TextEncoderPolyfill);

  function TextDecoderPolyfill(label, options) {
    this.encoding = String(label || 'utf-8').toLowerCase();
    this.fatal = Boolean(options && options.fatal);
    this.ignoreBOM = Boolean(options && options.ignoreBOM);
    this._pending = null;
  }
  TextDecoderPolyfill.prototype.decode = function (input, options) {
    var bytes;
    if (input == null) bytes = new Uint8Array(0);
    else if (input instanceof Uint8Array) bytes = input;
    else if (input instanceof ArrayBuffer) bytes = new Uint8Array(input);
    else if (ArrayBuffer.isView(input)) bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    else bytes = new Uint8Array(input);
    if (this._pending && this._pending.length) {
      var merged = new Uint8Array(this._pending.length + bytes.length);
      merged.set(this._pending);
      merged.set(bytes, this._pending.length);
      bytes = merged;
      this._pending = null;
    }
    var label = this.encoding;
    if (label === 'utf-16le' || label === 'utf-16' || label === 'utf-16be') {
      var out = '';
      var step = bytes.length - (bytes.length % 2);
      for (var i = 0; i < step; i += 2) {
        var code = label === 'utf-16be' ? (bytes[i] << 8) | bytes[i + 1] : bytes[i] | (bytes[i + 1] << 8);
        if (i === 0 && code === 0xfeff && !this.ignoreBOM) continue;
        out += String.fromCharCode(code);
      }
      return out;
    }
    // GBK 等单/双字节编码无内置码表：按 UTF-8 宽容解码降级（搜狐标题等场景），不抛错。
    var start = 0;
    if (!this.ignoreBOM && bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
    var view = start ? bytes.subarray(start) : bytes;
    if (options && options.stream && view.length > 0) {
      // 流式解码时保留末尾不完整的多字节序列到下一次调用
      var tail = 0;
      for (var k = 1; k <= Math.min(3, view.length); k++) {
        var bb = view[view.length - k];
        if ((bb & 0xc0) === 0x80) { tail = k; continue; }
        var need = (bb & 0xe0) === 0xc0 ? 1 : (bb & 0xf0) === 0xe0 ? 2 : (bb & 0xf8) === 0xf0 ? 3 : 0;
        if (need >= k) {
          this._pending = view.slice(view.length - k);
          view = view.subarray(0, view.length - k);
        }
        break;
      }
      void tail;
    }
    return utf8Decode(view, this.fatal);
  };
  define('TextDecoder', TextDecoderPolyfill);

  // ---------- base64 ----------
  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  function bytesToBase64(bytes) {
    var out = '';
    for (var i = 0; i < bytes.length; i += 3) {
      var a = bytes[i];
      var b = i + 1 < bytes.length ? bytes[i + 1] : 0;
      var c = i + 2 < bytes.length ? bytes[i + 2] : 0;
      out += B64[a >> 2] + B64[((a & 3) << 4) | (b >> 4)]
        + (i + 1 < bytes.length ? B64[((b & 15) << 2) | (c >> 6)] : '=')
        + (i + 2 < bytes.length ? B64[c & 63] : '=');
    }
    return out;
  }
  function base64ToBytes(str) {
    var clean = String(str).replace(/[^A-Za-z0-9+/=]/g, '');
    var bytes = [];
    for (var i = 0; i < clean.length; i += 4) {
      var a = B64.indexOf(clean[i]);
      var b = B64.indexOf(clean[i + 1] || '=');
      var c = clean[i + 2] === '=' || clean[i + 2] === undefined ? -1 : B64.indexOf(clean[i + 2]);
      var d = clean[i + 3] === '=' || clean[i + 3] === undefined ? -1 : B64.indexOf(clean[i + 3]);
      if (a < 0 || b < 0) break;
      bytes.push((a << 2) | (b >> 4));
      if (c >= 0) bytes.push(((b & 15) << 4) | (c >> 2));
      if (d >= 0) bytes.push(((c & 3) << 6) | d);
    }
    return new Uint8Array(bytes);
  }
  define('btoa', function (str) {
    var bytes = new Uint8Array(String(str).length);
    for (var i = 0; i < bytes.length; i++) {
      var code = String(str).charCodeAt(i);
      if (code > 0xff) throw new Error('btoa: string contains characters outside Latin1 range');
      bytes[i] = code;
    }
    return bytesToBase64(bytes);
  });
  define('atob', function (str) {
    var bytes = base64ToBytes(str);
    var out = '';
    for (var i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
    return out;
  });

  // ---------- Buffer 最小实现（Uint8Array 兼容） ----------
  function makeBuffer(bytes) {
    var buf = new Uint8Array(bytes);
    try { Object.defineProperty(buf, '_isLoonBuffer', { value: true }); } catch (e) {}
    buf.toString = function (encoding, start, end) {
      var view = buf.subarray(start || 0, end === undefined ? buf.length : end);
      var enc = String(encoding || 'utf8').toLowerCase();
      if (enc === 'base64') return bytesToBase64(view);
      if (enc === 'hex') {
        var hex = '';
        for (var i = 0; i < view.length; i++) hex += ('0' + view[i].toString(16)).slice(-2);
        return hex;
      }
      if (enc === 'latin1' || enc === 'binary' || enc === 'ascii') {
        var out = '';
        for (var j = 0; j < view.length; j++) out += String.fromCharCode(view[j]);
        return out;
      }
      return utf8Decode(view, false);
    };
    return buf;
  }
  function bufferFrom(input, encodingOrOffset, length) {
    if (typeof input === 'string') {
      var enc = String(encodingOrOffset || 'utf8').toLowerCase();
      if (enc === 'base64') return makeBuffer(base64ToBytes(input));
      if (enc === 'hex') {
        var bytes = [];
        var clean = input.replace(/[^0-9a-fA-F]/g, '');
        for (var i = 0; i + 1 < clean.length; i += 2) bytes.push(parseInt(clean.slice(i, i + 2), 16));
        return makeBuffer(bytes);
      }
      if (enc === 'latin1' || enc === 'binary' || enc === 'ascii') {
        var raw = new Uint8Array(input.length);
        for (var j = 0; j < input.length; j++) raw[j] = input.charCodeAt(j) & 0xff;
        return makeBuffer(raw);
      }
      return makeBuffer(utf8Encode(input));
    }
    if (input instanceof ArrayBuffer) {
      var offset = typeof encodingOrOffset === 'number' ? encodingOrOffset : 0;
      var view = length === undefined
        ? new Uint8Array(input, offset)
        : new Uint8Array(input, offset, length);
      return makeBuffer(new Uint8Array(view));
    }
    if (ArrayBuffer.isView(input)) {
      return makeBuffer(new Uint8Array(input.buffer, input.byteOffset, input.byteLength));
    }
    if (Array.isArray(input)) return makeBuffer(input);
    throw new TypeError('Buffer.from: unsupported input');
  }
  define('Buffer', {
    from: bufferFrom,
    alloc: function (size, fill) {
      var buf = makeBuffer(new Uint8Array(size));
      if (fill !== undefined) buf.fill(typeof fill === 'number' ? fill : 0);
      return buf;
    },
    allocUnsafe: function (size) { return makeBuffer(new Uint8Array(size)); },
    concat: function (list, totalLength) {
      var total = totalLength;
      if (total === undefined) {
        total = 0;
        list.forEach(function (item) { total += item.length; });
      }
      var out = new Uint8Array(total);
      var pos = 0;
      list.forEach(function (item) {
        var view = item instanceof Uint8Array ? item : new Uint8Array(item);
        out.set(view.subarray(0, Math.max(0, total - pos)), pos);
        pos += view.length;
      });
      return makeBuffer(out);
    },
    byteLength: function (str, encoding) {
      if (typeof str !== 'string') return str && str.length ? str.length : 0;
      var enc = String(encoding || 'utf8').toLowerCase();
      if (enc === 'latin1' || enc === 'binary' || enc === 'ascii') return str.length;
      if (enc === 'base64') return base64ToBytes(str).length;
      if (enc === 'hex') return Math.floor(str.length / 2);
      return utf8Encode(str).length;
    },
    isBuffer: function (value) { return Boolean(value && value._isLoonBuffer); },
    isEncoding: function () { return true; },
  });

  // ---------- URLSearchParams ----------
  function formEncode(str) {
    var bytes = utf8Encode(String(str));
    var out = '';
    for (var i = 0; i < bytes.length; i++) {
      var b = bytes[i];
      var ch = String.fromCharCode(b);
      if ((b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a)
        || ch === '*' || ch === '-' || ch === '.' || ch === '_') {
        out += ch;
      } else if (b === 0x20) {
        out += '+';
      } else {
        out += '%' + ('0' + b.toString(16).toUpperCase()).slice(-2);
      }
    }
    return out;
  }
  function formDecode(str) {
    var s = String(str).replace(/\+/g, ' ');
    try { return decodeURIComponent(s); } catch (e) { return s; }
  }
  function URLSearchParamsPolyfill(init) {
    this._list = [];
    this._onChange = null;
    if (init == null || init === '') return;
    if (typeof init === 'string') {
      var query = init.charAt(0) === '?' ? init.slice(1) : init;
      if (!query) return;
      var self = this;
      query.split('&').forEach(function (pair) {
        if (pair === '') return;
        var eq = pair.indexOf('=');
        if (eq === -1) self._list.push([formDecode(pair), '']);
        else self._list.push([formDecode(pair.slice(0, eq)), formDecode(pair.slice(eq + 1))]);
      });
    } else if (init instanceof URLSearchParamsPolyfill) {
      this._list = init._list.map(function (pair) { return [pair[0], pair[1]]; });
    } else if (Array.isArray(init)) {
      var self2 = this;
      init.forEach(function (pair) { self2._list.push([String(pair[0]), String(pair[1])]); });
    } else if (typeof init === 'object') {
      for (var key in init) {
        if (Object.prototype.hasOwnProperty.call(init, key)) this._list.push([key, String(init[key])]);
      }
    }
  }
  URLSearchParamsPolyfill.prototype._changed = function () {
    if (this._onChange) this._onChange(this.toString());
  };
  URLSearchParamsPolyfill.prototype.get = function (name) {
    for (var i = 0; i < this._list.length; i++) if (this._list[i][0] === name) return this._list[i][1];
    return null;
  };
  URLSearchParamsPolyfill.prototype.getAll = function (name) {
    return this._list.filter(function (pair) { return pair[0] === name; }).map(function (pair) { return pair[1]; });
  };
  URLSearchParamsPolyfill.prototype.has = function (name, value) {
    return this._list.some(function (pair) {
      return pair[0] === name && (value === undefined || pair[1] === String(value));
    });
  };
  URLSearchParamsPolyfill.prototype.set = function (name, value) {
    var found = false;
    var next = [];
    this._list.forEach(function (pair) {
      if (pair[0] === name) {
        if (!found) { next.push([name, String(value)]); found = true; }
      } else next.push(pair);
    });
    if (!found) next.push([name, String(value)]);
    this._list = next;
    this._changed();
  };
  URLSearchParamsPolyfill.prototype.append = function (name, value) {
    this._list.push([String(name), String(value)]);
    this._changed();
  };
  URLSearchParamsPolyfill.prototype.delete = function (name, value) {
    this._list = this._list.filter(function (pair) {
      return !(pair[0] === name && (value === undefined || pair[1] === String(value)));
    });
    this._changed();
  };
  URLSearchParamsPolyfill.prototype.entries = function () { return this._list.map(function (p) { return [p[0], p[1]]; })[Symbol.iterator](); };
  URLSearchParamsPolyfill.prototype.keys = function () { return this._list.map(function (p) { return p[0]; })[Symbol.iterator](); };
  URLSearchParamsPolyfill.prototype.values = function () { return this._list.map(function (p) { return p[1]; })[Symbol.iterator](); };
  URLSearchParamsPolyfill.prototype.forEach = function (cb, thisArg) {
    var self = this;
    this._list.forEach(function (pair) { cb.call(thisArg, pair[1], pair[0], self); });
  };
  URLSearchParamsPolyfill.prototype.toString = function () {
    return this._list.map(function (pair) { return formEncode(pair[0]) + '=' + formEncode(pair[1]); }).join('&');
  };
  URLSearchParamsPolyfill.prototype.sort = function () {
    this._list.sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0; });
    this._changed();
  };
  Object.defineProperty(URLSearchParamsPolyfill.prototype, 'size', {
    get: function () { return this._list.length; },
  });
  if (typeof Symbol !== 'undefined' && Symbol.iterator) {
    URLSearchParamsPolyfill.prototype[Symbol.iterator] = URLSearchParamsPolyfill.prototype.entries;
  }
  define('URLSearchParams', URLSearchParamsPolyfill);

  // ---------- URL ----------
  var DEFAULT_PORTS = { 'http:': '80', 'https:': '443', 'ws:': '80', 'wss:': '443', 'ftp:': '21' };
  function encodePath(pathname) {
    // 保留已有百分号编码，只编码空格与非 ASCII，避免双重编码
    return String(pathname).replace(/[^\x21-\x7e]/g, function (ch) {
      return encodeURIComponent(ch);
    }).replace(/ /g, '%20');
  }
  function URLPolyfill(url, base) {
    var input = String(url);
    var baseUrl = null;
    if (base !== undefined && base !== null) {
      baseUrl = base instanceof URLPolyfill ? base : new URLPolyfill(String(base));
    }
    var schemeMatch = input.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
    if (!schemeMatch) {
      if (!baseUrl) throw new TypeError('Invalid URL: ' + input);
      if (input.startsWith('//')) {
        input = baseUrl.protocol + input;
      } else if (input.startsWith('/')) {
        input = baseUrl.origin + input;
      } else if (input.startsWith('?')) {
        input = baseUrl.protocol + '//' + baseUrl.host + baseUrl.pathname + input;
      } else if (input.startsWith('#')) {
        input = baseUrl.href.split('#')[0] + input;
      } else if (input === '') {
        input = baseUrl.href;
      } else {
        var dir = baseUrl.pathname.replace(/[^/]*$/, '');
        input = baseUrl.protocol + '//' + baseUrl.host + dir + input;
      }
      schemeMatch = input.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
    }
    if (!schemeMatch) throw new TypeError('Invalid URL: ' + input);
    this._protocol = schemeMatch[1].toLowerCase() + ':';
    var rest = input.slice(schemeMatch[0].length);
    this._username = '';
    this._password = '';
    this._hostname = '';
    this._port = '';
    if (rest.startsWith('//')) {
      rest = rest.slice(2);
      var authorityEnd = rest.search(/[/?#]/);
      var authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd);
      rest = authorityEnd === -1 ? '' : rest.slice(authorityEnd);
      var atIndex = authority.lastIndexOf('@');
      if (atIndex !== -1) {
        var userinfo = authority.slice(0, atIndex);
        authority = authority.slice(atIndex + 1);
        var colon = userinfo.indexOf(':');
        if (colon === -1) this._username = userinfo;
        else { this._username = userinfo.slice(0, colon); this._password = userinfo.slice(colon + 1); }
      }
      if (authority.startsWith('[')) {
        var close = authority.indexOf(']');
        this._hostname = authority.slice(0, close + 1).toLowerCase();
        var after = authority.slice(close + 1);
        if (after.startsWith(':')) this._port = after.slice(1);
      } else {
        var portColon = authority.lastIndexOf(':');
        if (portColon !== -1 && /^\d*$/.test(authority.slice(portColon + 1))) {
          this._hostname = authority.slice(0, portColon).toLowerCase();
          this._port = authority.slice(portColon + 1);
        } else {
          this._hostname = authority.toLowerCase();
        }
      }
      if (DEFAULT_PORTS[this._protocol] === this._port) this._port = '';
    }
    var hashIndex = rest.indexOf('#');
    this._hash = hashIndex === -1 ? '' : rest.slice(hashIndex);
    if (hashIndex !== -1) rest = rest.slice(0, hashIndex);
    var queryIndex = rest.indexOf('?');
    this._search = queryIndex === -1 ? '' : rest.slice(queryIndex);
    this._pathname = queryIndex === -1 ? rest : rest.slice(0, queryIndex);
    if (this._hostname && !this._pathname) this._pathname = '/';
    this._pathname = encodePath(this._pathname);
    // 相对路径中的 ./ ../ 段归一化（仅处理以 / 开头的绝对路径）
    if (this._pathname.startsWith('/')) {
      var segments = [];
      this._pathname.split('/').forEach(function (segment) {
        if (segment === '..') segments.pop();
        else if (segment !== '.') segments.push(segment);
      });
      var normalized = segments.join('/');
      if (!normalized.startsWith('/')) normalized = '/' + normalized;
      if ((this._pathname.endsWith('/.') || this._pathname.endsWith('/..')) && !normalized.endsWith('/')) normalized += '/';
      this._pathname = normalized;
    }
    var self = this;
    this._searchParams = new URLSearchParamsPolyfill(this._search);
    this._searchParams._onChange = function (query) {
      self._search = query ? '?' + query : '';
    };
  }
  Object.defineProperties(URLPolyfill.prototype, {
    protocol: {
      get: function () { return this._protocol; },
      set: function (value) {
        var v = String(value).toLowerCase();
        if (!v.endsWith(':')) v += ':';
        if (/^[a-z][a-z0-9+.-]*:$/.test(v)) this._protocol = v;
      },
    },
    username: {
      get: function () { return this._username; },
      set: function (value) { this._username = String(value); },
    },
    password: {
      get: function () { return this._password; },
      set: function (value) { this._password = String(value); },
    },
    hostname: {
      get: function () { return this._hostname; },
      set: function (value) { this._hostname = String(value).toLowerCase(); },
    },
    port: {
      get: function () { return this._port; },
      set: function (value) {
        var v = String(value == null ? '' : value);
        this._port = DEFAULT_PORTS[this._protocol] === v ? '' : v;
      },
    },
    host: {
      get: function () { return this._port ? this._hostname + ':' + this._port : this._hostname; },
      set: function (value) {
        var v = String(value);
        var colon = v.lastIndexOf(':');
        if (colon !== -1 && /^\d+$/.test(v.slice(colon + 1))) {
          this._hostname = v.slice(0, colon).toLowerCase();
          this.port = v.slice(colon + 1);
        } else {
          this._hostname = v.toLowerCase();
          this._port = '';
        }
      },
    },
    pathname: {
      get: function () { return this._pathname; },
      set: function (value) {
        var v = String(value);
        if (this._hostname && v && !v.startsWith('/')) v = '/' + v;
        this._pathname = encodePath(v);
      },
    },
    search: {
      get: function () { return this._search; },
      set: function (value) {
        var v = String(value == null ? '' : value);
        if (v && !v.startsWith('?')) v = '?' + v;
        this._search = v === '?' ? '' : v;
        var params = new URLSearchParamsPolyfill(this._search);
        this._searchParams._list = params._list;
      },
    },
    hash: {
      get: function () { return this._hash; },
      set: function (value) {
        var v = String(value == null ? '' : value);
        if (v && !v.startsWith('#')) v = '#' + v;
        this._hash = v === '#' ? '' : v;
      },
    },
    searchParams: { get: function () { return this._searchParams; } },
    origin: {
      get: function () {
        if (['http:', 'https:', 'ws:', 'wss:', 'ftp:'].indexOf(this._protocol) === -1) return 'null';
        return this._protocol + '//' + this.host;
      },
    },
    href: {
      get: function () {
        var auth = '';
        if (this._username) auth = this._username + (this._password ? ':' + this._password : '') + '@';
        var authority = this._hostname ? '//' + auth + this.host : '';
        return this._protocol + authority + this._pathname + this._search + this._hash;
      },
      set: function (value) {
        var parsed = new URLPolyfill(String(value));
        this._protocol = parsed._protocol;
        this._username = parsed._username;
        this._password = parsed._password;
        this._hostname = parsed._hostname;
        this._port = parsed._port;
        this._pathname = parsed._pathname;
        this._search = parsed._search;
        this._hash = parsed._hash;
        this._searchParams._list = parsed._searchParams._list;
      },
    },
  });
  URLPolyfill.prototype.toString = function () { return this.href; };
  URLPolyfill.prototype.toJSON = function () { return this.href; };
  URLPolyfill.canParse = function (url, base) {
    try { new URLPolyfill(url, base); return true; } catch (e) { return false; }
  };
  define('URL', URLPolyfill);

  // ---------- Headers ----------
  function HeadersPolyfill(init) {
    this._map = {}; // lower -> { name, values: [] }
    if (!init) return;
    var self = this;
    if (init instanceof HeadersPolyfill) {
      init.forEach(function (value, name) { self.append(name, value); });
      init.getSetCookie().forEach(function (value) { self.append('set-cookie', value); });
    } else if (Array.isArray(init)) {
      init.forEach(function (pair) { self.append(pair[0], pair[1]); });
    } else if (typeof init === 'object') {
      Object.keys(init).forEach(function (name) {
        var value = init[name];
        if (Array.isArray(value)) value.forEach(function (v) { self.append(name, v); });
        else if (value !== undefined && value !== null) self.append(name, value);
      });
    }
  }
  HeadersPolyfill.prototype.append = function (name, value) {
    var lower = String(name).toLowerCase();
    if (!this._map[lower]) this._map[lower] = { name: lower, values: [] };
    this._map[lower].values.push(String(value));
  };
  HeadersPolyfill.prototype.set = function (name, value) {
    var lower = String(name).toLowerCase();
    this._map[lower] = { name: lower, values: [String(value)] };
  };
  HeadersPolyfill.prototype.get = function (name) {
    var entry = this._map[String(name).toLowerCase()];
    return entry ? entry.values.join(', ') : null;
  };
  HeadersPolyfill.prototype.has = function (name) {
    return Boolean(this._map[String(name).toLowerCase()]);
  };
  HeadersPolyfill.prototype.delete = function (name) {
    delete this._map[String(name).toLowerCase()];
  };
  HeadersPolyfill.prototype.getSetCookie = function () {
    var entry = this._map['set-cookie'];
    return entry ? entry.values.slice() : [];
  };
  HeadersPolyfill.prototype.entries = function () {
    var list = Object.keys(this._map).sort().map(function (lower) {
      return [lower, this._map[lower].values.join(', ')];
    }, this);
    return list[Symbol.iterator]();
  };
  HeadersPolyfill.prototype.keys = function () {
    return Object.keys(this._map).sort()[Symbol.iterator]();
  };
  HeadersPolyfill.prototype.values = function () {
    var list = Object.keys(this._map).sort().map(function (lower) {
      return this._map[lower].values.join(', ');
    }, this);
    return list[Symbol.iterator]();
  };
  HeadersPolyfill.prototype.forEach = function (cb, thisArg) {
    var self = this;
    Object.keys(this._map).sort().forEach(function (lower) {
      cb.call(thisArg, self._map[lower].values.join(', '), lower, self);
    });
  };
  if (typeof Symbol !== 'undefined' && Symbol.iterator) {
    HeadersPolyfill.prototype[Symbol.iterator] = HeadersPolyfill.prototype.entries;
  }
  define('Headers', HeadersPolyfill);

  // ---------- Blob / File / FormData（最小实现） ----------
  function BlobPolyfill(parts, options) {
    this.type = options && options.type ? String(options.type) : '';
    var chunks = [];
    var size = 0;
    (parts || []).forEach(function (part) {
      var bytes;
      if (typeof part === 'string') bytes = utf8Encode(part);
      else if (part instanceof Uint8Array) bytes = part;
      else if (part instanceof ArrayBuffer) bytes = new Uint8Array(part);
      else if (part && part._bytes) bytes = part._bytes;
      else bytes = utf8Encode(String(part));
      chunks.push(bytes);
      size += bytes.length;
    });
    this._bytes = new Uint8Array(size);
    var pos = 0;
    chunks.forEach(function (chunk) { this._bytes.set(chunk, pos); pos += chunk.length; }, this);
    this.size = size;
  }
  BlobPolyfill.prototype.arrayBuffer = function () {
    return Promise.resolve(this._bytes.slice().buffer);
  };
  BlobPolyfill.prototype.text = function () {
    return Promise.resolve(utf8Decode(this._bytes, false));
  };
  BlobPolyfill.prototype.slice = function (start, end, contentType) {
    var sliced = this._bytes.subarray(start || 0, end === undefined ? this.size : end);
    return new BlobPolyfill([new Uint8Array(sliced)], { type: contentType || '' });
  };
  define('Blob', BlobPolyfill);

  function FilePolyfill(parts, name, options) {
    BlobPolyfill.call(this, parts, options);
    this.name = String(name);
    this.lastModified = options && options.lastModified ? options.lastModified : Date.now();
  }
  FilePolyfill.prototype = Object.create(BlobPolyfill.prototype);
  FilePolyfill.prototype.constructor = FilePolyfill;
  define('File', FilePolyfill);

  function FormDataPolyfill() { this._list = []; }
  FormDataPolyfill.prototype.append = function (name, value, filename) {
    if (value && typeof value === 'object' && value._bytes && filename !== undefined) {
      value = new FilePolyfill([value._bytes], filename, { type: value.type });
    }
    this._list.push([String(name), value]);
  };
  FormDataPolyfill.prototype.set = function (name, value, filename) {
    this.delete(name);
    this.append(name, value, filename);
  };
  FormDataPolyfill.prototype.get = function (name) {
    for (var i = 0; i < this._list.length; i++) if (this._list[i][0] === name) return this._list[i][1];
    return null;
  };
  FormDataPolyfill.prototype.getAll = function (name) {
    return this._list.filter(function (pair) { return pair[0] === name; }).map(function (pair) { return pair[1]; });
  };
  FormDataPolyfill.prototype.has = function (name) {
    return this._list.some(function (pair) { return pair[0] === name; });
  };
  FormDataPolyfill.prototype.delete = function (name) {
    this._list = this._list.filter(function (pair) { return pair[0] !== name; });
  };
  FormDataPolyfill.prototype.entries = function () {
    return this._list.map(function (p) { return [p[0], p[1]]; })[Symbol.iterator]();
  };
  FormDataPolyfill.prototype.keys = function () {
    return this._list.map(function (p) { return p[0]; })[Symbol.iterator]();
  };
  FormDataPolyfill.prototype.values = function () {
    return this._list.map(function (p) { return p[1]; })[Symbol.iterator]();
  };
  FormDataPolyfill.prototype.forEach = function (cb, thisArg) {
    var self = this;
    this._list.forEach(function (pair) { cb.call(thisArg, pair[1], pair[0], self); });
  };
  if (typeof Symbol !== 'undefined' && Symbol.iterator) {
    FormDataPolyfill.prototype[Symbol.iterator] = FormDataPolyfill.prototype.entries;
  }
  define('FormData', FormDataPolyfill);

  // ---------- Response / Request ----------
  function bodyToBytes(body) {
    if (body == null) return new Uint8Array(0);
    if (typeof body === 'string') return utf8Encode(body);
    if (body instanceof Uint8Array) return body;
    if (body instanceof ArrayBuffer) return new Uint8Array(body);
    if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    if (body && body._bytes) return body._bytes;
    if (body instanceof URLSearchParamsPolyfill) return utf8Encode(body.toString());
    return utf8Encode(String(body));
  }
  function ResponsePolyfill(body, init) {
    init = init || {};
    this._bytes = bodyToBytes(body);
    this.status = init.status !== undefined ? init.status : 200;
    this.statusText = init.statusText || '';
    this.ok = this.status >= 200 && this.status < 300;
    this.headers = init.headers instanceof HeadersPolyfill ? init.headers : new HeadersPolyfill(init.headers);
    this.url = init.url || '';
    this.redirected = Boolean(init.redirected);
    this.type = 'default';
    this.bodyUsed = false;
    this.body = null; // Loon 无流式 body；httpGetWithStreamCheck 走非流式回退
  }
  ResponsePolyfill.prototype.text = function () {
    this.bodyUsed = true;
    return Promise.resolve(utf8Decode(this._bytes, false));
  };
  ResponsePolyfill.prototype.json = function () {
    var self = this;
    return this.text().then(function (text) { return JSON.parse(text); }).then(function (v) { void self; return v; });
  };
  ResponsePolyfill.prototype.arrayBuffer = function () {
    this.bodyUsed = true;
    return Promise.resolve(this._bytes.slice().buffer);
  };
  ResponsePolyfill.prototype.blob = function () {
    this.bodyUsed = true;
    return Promise.resolve(new BlobPolyfill([this._bytes], { type: this.headers.get('content-type') || '' }));
  };
  ResponsePolyfill.prototype.clone = function () {
    var copy = new ResponsePolyfill(this._bytes.slice(), {
      status: this.status,
      statusText: this.statusText,
      headers: new HeadersPolyfill(this.headers),
      url: this.url,
      redirected: this.redirected,
    });
    return copy;
  };
  ResponsePolyfill.json = function (data, init) {
    var headers = new HeadersPolyfill(init && init.headers);
    if (!headers.has('content-type')) headers.set('content-type', 'application/json');
    return new ResponsePolyfill(JSON.stringify(data), Object.assign({}, init, { headers: headers }));
  };
  ResponsePolyfill.redirect = function (url, status) {
    return new ResponsePolyfill(null, { status: status || 302, headers: { location: String(url) } });
  };
  ResponsePolyfill.error = function () {
    var res = new ResponsePolyfill(null, { status: 0 });
    res.type = 'error';
    return res;
  };
  define('Response', ResponsePolyfill);

  function RequestPolyfill(input, init) {
    init = init || {};
    if (input && typeof input === 'object' && typeof input.url === 'string') {
      this.url = input.url;
      this.method = init.method || input.method || 'GET';
      this.headers = new HeadersPolyfill(init.headers || input.headers);
      this._bytes = init.body !== undefined ? bodyToBytes(init.body) : (input._bytes || new Uint8Array(0));
      this._formData = init.body instanceof FormDataPolyfill ? init.body : input._formData || null;
    } else {
      this.url = String(input);
      this.method = init.method || 'GET';
      this.headers = new HeadersPolyfill(init.headers);
      this._bytes = bodyToBytes(init.body);
      this._formData = init.body instanceof FormDataPolyfill ? init.body : null;
    }
    this.signal = init.signal || null;
    this.bodyUsed = false;
  }
  RequestPolyfill.prototype.text = function () {
    this.bodyUsed = true;
    return Promise.resolve(utf8Decode(this._bytes, false));
  };
  RequestPolyfill.prototype.json = function () {
    return this.text().then(function (text) { return JSON.parse(text); });
  };
  RequestPolyfill.prototype.arrayBuffer = function () {
    this.bodyUsed = true;
    return Promise.resolve(this._bytes.slice().buffer);
  };
  RequestPolyfill.prototype.formData = function () {
    if (this._formData) return Promise.resolve(this._formData);
    return Promise.reject(new TypeError('Request body is not multipart form data'));
  };
  RequestPolyfill.prototype.clone = function () {
    var copy = new RequestPolyfill(this.url, { method: this.method, headers: this.headers, signal: this.signal });
    copy._bytes = this._bytes.slice();
    copy._formData = this._formData;
    return copy;
  };
  define('Request', RequestPolyfill);

  // ---------- AbortController / AbortSignal ----------
  function AbortSignalPolyfill() {
    this.aborted = false;
    this.reason = undefined;
    this._listeners = [];
  }
  AbortSignalPolyfill.prototype.addEventListener = function (type, listener) {
    if (type === 'abort' && typeof listener === 'function') this._listeners.push(listener);
  };
  AbortSignalPolyfill.prototype.removeEventListener = function (type, listener) {
    if (type !== 'abort') return;
    this._listeners = this._listeners.filter(function (fn) { return fn !== listener; });
  };
  AbortSignalPolyfill.prototype.throwIfAborted = function () {
    if (this.aborted) throw this.reason || abortError();
  };
  AbortSignalPolyfill.prototype._fire = function (reason) {
    if (this.aborted) return;
    this.aborted = true;
    this.reason = reason || abortError();
    var self = this;
    this._listeners.slice().forEach(function (fn) {
      try { fn({ type: 'abort', target: self }); } catch (e) {}
    });
    if (typeof this.onabort === 'function') {
      try { this.onabort({ type: 'abort', target: this }); } catch (e) {}
    }
  };
  function abortError() {
    var err = new Error('The operation was aborted');
    err.name = 'AbortError';
    return err;
  }
  AbortSignalPolyfill.abort = function (reason) {
    var signal = new AbortSignalPolyfill();
    signal._fire(reason);
    return signal;
  };
  AbortSignalPolyfill.timeout = function (ms) {
    var signal = new AbortSignalPolyfill();
    setTimeout(function () {
      var err = new Error('The operation timed out');
      err.name = 'TimeoutError';
      signal._fire(err);
    }, ms);
    return signal;
  };
  define('AbortSignal', AbortSignalPolyfill);
  function AbortControllerPolyfill() {
    this.signal = new AbortSignalPolyfill();
  }
  AbortControllerPolyfill.prototype.abort = function (reason) {
    this.signal._fire(reason);
  };
  define('AbortController', AbortControllerPolyfill);

  // ---------- structuredClone ----------
  define('structuredClone', function structuredClonePolyfill(value, seen) {
    if (value === null || typeof value !== 'object') return value;
    seen = seen || new Map();
    if (seen.has(value)) return seen.get(value);
    if (value instanceof Date) return new Date(value.getTime());
    if (value instanceof RegExp) return new RegExp(value.source, value.flags);
    if (value instanceof Uint8Array) return new Uint8Array(value);
    if (value instanceof ArrayBuffer) return value.slice(0);
    if (Array.isArray(value)) {
      var arr = [];
      seen.set(value, arr);
      value.forEach(function (item) { arr.push(structuredClonePolyfill(item, seen)); });
      return arr;
    }
    if (value instanceof Map) {
      var map = new Map();
      seen.set(value, map);
      value.forEach(function (v, k) { map.set(structuredClonePolyfill(k, seen), structuredClonePolyfill(v, seen)); });
      return map;
    }
    if (value instanceof Set) {
      var set = new Set();
      seen.set(value, set);
      value.forEach(function (v) { set.add(structuredClonePolyfill(v, seen)); });
      return set;
    }
    var obj = {};
    seen.set(value, obj);
    Object.keys(value).forEach(function (key) {
      obj[key] = structuredClonePolyfill(value[key], seen);
    });
    return obj;
  });

  // ---------- crypto 最小实现 ----------
  function randomBytes(length) {
    var bytes = new Uint8Array(length);
    for (var i = 0; i < length; i++) bytes[i] = Math.floor(Math.random() * 256);
    return bytes;
  }
  function randomUUID() {
    var bytes = randomBytes(16);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    var hex = '';
    for (var i = 0; i < 16; i++) hex += ('0' + bytes[i].toString(16)).slice(-2);
    return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16)
      + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
  }
  if (typeof g.crypto === 'undefined') {
    g.crypto = {
      getRandomValues: function (array) {
        var bytes = randomBytes(array.byteLength || array.length);
        new Uint8Array(array.buffer, array.byteOffset, array.byteLength).set(bytes);
        return array;
      },
      randomUUID: randomUUID,
    };
  } else if (typeof g.crypto.randomUUID !== 'function') {
    try { g.crypto.randomUUID = randomUUID; } catch (e) { /* 原生 crypto 可能只读 */ }
  }

  // fetch 由 loon/http-util.js 的 $httpClient 桥接在 runtime-entry 中安装；
  // 这里先占位，避免模块顶层引用时直接 ReferenceError。
  if (typeof g.fetch === 'undefined') {
    g.__LOON_FETCH_PLACEHOLDER__ = true;
    g.fetch = function () {
      return Promise.reject(new Error('fetch is not available before Loon runtime initialization'));
    };
  }
})();
