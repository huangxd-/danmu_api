/* danmu_api Shadowrocket/Quantumult X JSC polyfill（构建时作为 banner 注入 bundle 头部）
 * Shadowrocket/Quantumult X JSC 宿主全局未真机探针验证：这里只在缺失时注入
 * URL/URLSearchParams/TextEncoder/TextDecoder/Headers/Response/Request/
 * Blob/File/FormData/Buffer/AbortController/structuredClone/queueMicrotask/
 * btoa/atob/crypto 与成对的 clearTimeout/clearInterval，原生存在不覆盖。
 * 实现只覆盖核心代码实际用到的形状（冷路径 mock 测试验证），不是完整 Web API。 */
(function () {
  var g = typeof globalThis !== 'undefined' ? globalThis : this;
  g.__PLUGIN__ = true;
  g.__PLUGIN_PLATFORM__ = '__PLUGIN_PLATFORM_VALUE__';

  function define(name, value) {
    if (typeof g[name] === 'undefined') {
      try { g[name] = value; } catch (e) { /* 只读全局时忽略 */ }
    }
    return g[name];
  }

  if (typeof g.console === 'undefined') g.console = { log: function () {} };
  var nativeLog = typeof g.console.log === 'function' ? g.console.log.bind(g.console) : function () {};
  function formatArg(arg) {
    if (typeof arg === 'string') return arg;
    if (arg instanceof Error) return arg.stack || arg.message;
    try { return JSON.stringify(arg); } catch (e) { return String(arg); }
  }
  g.console.log = function () {
    var args = Array.prototype.slice.call(arguments);
    return nativeLog(args.length <= 1 ? args[0] : args.map(formatArg).join(' '));
  };
  ['info', 'warn', 'error', 'debug'].forEach(function (level) {
    if (typeof g.console[level] !== 'function') {
      g.console[level] = function () {
        return nativeLog('[' + level + '] ' + Array.prototype.slice.call(arguments).map(formatArg).join(' '));
      };
    }
  });

  define('process', { env: {}, platform: '__PLUGIN_PLATFORM_VALUE__', versions: {} });

  // 成对定时器：clearTimeout 缺失时用取消标记包装 setTimeout
  if (typeof g.clearTimeout === 'undefined' && typeof g.setTimeout === 'function') {
    var cancelled = {};
    var nativeSetTimeout = g.setTimeout;
    g.setTimeout = function (fn, delay) {
      var args = Array.prototype.slice.call(arguments, 2);
      var id = nativeSetTimeout(function () {
        if (!cancelled[id]) fn.apply(null, args);
        delete cancelled[id];
      }, delay);
      return id;
    };
    g.clearTimeout = function (id) { cancelled[id] = true; };
  }
  // setInterval 用 setTimeout 链模拟重复执行，clearInterval 同步接管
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

  // ---------- TextEncoder / TextDecoder（utf-8 + utf-16le/be 解码） ----------
  function utf8Encode(str) {
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var code = str.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
        var next = str.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
          i++;
        }
      }
      if (code < 0x80) out.push(code);
      else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      else if (code < 0x10000) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      else out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
    return new Uint8Array(out);
  }
  function utf8Decode(bytes) {
    var out = '';
    var i = 0;
    while (i < bytes.length) {
      var b = bytes[i];
      var code;
      var extra;
      if (b < 0x80) { code = b; extra = 0; }
      else if ((b & 0xe0) === 0xc0) { code = b & 0x1f; extra = 1; }
      else if ((b & 0xf0) === 0xe0) { code = b & 0x0f; extra = 2; }
      else if ((b & 0xf8) === 0xf0) { code = b & 0x07; extra = 3; }
      else { out += '\ufffd'; i++; continue; }
      if (i + extra >= bytes.length) { out += '\ufffd'; break; }
      var valid = true;
      for (var j = 1; j <= extra; j++) {
        var cb = bytes[i + j];
        if ((cb & 0xc0) !== 0x80) { valid = false; break; }
        code = (code << 6) | (cb & 0x3f);
      }
      if (!valid) { out += '\ufffd'; i++; continue; }
      i += extra + 1;
      if (code > 0xffff) {
        code -= 0x10000;
        out += String.fromCharCode(0xd800 + (code >> 10), 0xdc00 + (code & 0x3ff));
      } else out += String.fromCharCode(code);
    }
    return out;
  }
  function toByteArray(input) {
    if (input == null) return new Uint8Array(0);
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    return utf8Encode(String(input));
  }
  function TextEncoderPoly() { this.encoding = 'utf-8'; }
  TextEncoderPoly.prototype.encode = function (str) { return utf8Encode(String(str == null ? '' : str)); };
  define('TextEncoder', TextEncoderPoly);
  function TextDecoderPoly(label) { this.encoding = String(label || 'utf-8').toLowerCase(); }
  TextDecoderPoly.prototype.decode = function (input) {
    var bytes = toByteArray(input);
    if (this.encoding.indexOf('utf-16') === 0) {
      var little = this.encoding !== 'utf-16be';
      var out = '';
      for (var i = 0; i + 1 < bytes.length; i += 2) {
        out += String.fromCharCode(little ? bytes[i] | (bytes[i + 1] << 8) : (bytes[i] << 8) | bytes[i + 1]);
      }
      return out.replace(/^\ufeff/, '');
    }
    // gbk 等其它编码无纯 JS 表可查，按 utf-8 降级（与 http-util encoding 降级一致）
    return utf8Decode(bytes);
  };
  define('TextDecoder', TextDecoderPoly);

  // ---------- btoa / atob ----------
  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  define('btoa', function (str) {
    var out = '';
    for (var i = 0; i < str.length; i += 3) {
      var a = str.charCodeAt(i) & 0xff;
      var hasB = i + 1 < str.length;
      var hasC = i + 2 < str.length;
      var b = hasB ? str.charCodeAt(i + 1) & 0xff : 0;
      var c = hasC ? str.charCodeAt(i + 2) & 0xff : 0;
      out += B64[a >> 2] + B64[((a & 3) << 4) | (b >> 4)]
        + (hasB ? B64[((b & 15) << 2) | (c >> 6)] : '=')
        + (hasC ? B64[c & 63] : '=');
    }
    return out;
  });
  define('atob', function (str) {
    var clean = String(str).replace(/[^A-Za-z0-9+/=]/g, '');
    var out = '';
    for (var i = 0; i < clean.length; i += 4) {
      var vals = [];
      for (var j = 0; j < 4; j++) vals.push(clean[i + j] === '=' || i + j >= clean.length ? 0 : B64.indexOf(clean[i + j]));
      out += String.fromCharCode((vals[0] << 2) | (vals[1] >> 4));
      if (clean[i + 2] !== '=' && i + 2 < clean.length) out += String.fromCharCode(((vals[1] & 15) << 4) | (vals[2] >> 2));
      if (clean[i + 3] !== '=' && i + 3 < clean.length) out += String.fromCharCode(((vals[2] & 3) << 6) | vals[3]);
    }
    return out;
  });

  // ---------- URLSearchParams / URL ----------
  function decodePart(text) {
    try { return decodeURIComponent(String(text).replace(/\+/g, ' ')); } catch (e) { return String(text); }
  }
  function URLSearchParamsPoly(init) {
    this._pairs = [];
    if (typeof init === 'string') {
      var query = init.replace(/^\?/, '');
      if (query) {
        query.split('&').forEach(function (part) {
          if (!part) return;
          var eq = part.indexOf('=');
          this._pairs.push(eq < 0
            ? [decodePart(part), '']
            : [decodePart(part.slice(0, eq)), decodePart(part.slice(eq + 1))]);
        }, this);
      }
    } else if (init && typeof init === 'object') {
      if (Array.isArray(init)) init.forEach(function (pair) { this.append(pair[0], pair[1]); }, this);
      else Object.keys(init).forEach(function (key) { this.append(key, init[key]); }, this);
    }
  }
  URLSearchParamsPoly.prototype.get = function (name) {
    for (var i = 0; i < this._pairs.length; i++) if (this._pairs[i][0] === name) return this._pairs[i][1];
    return null;
  };
  URLSearchParamsPoly.prototype.getAll = function (name) {
    return this._pairs.filter(function (pair) { return pair[0] === name; }).map(function (pair) { return pair[1]; });
  };
  URLSearchParamsPoly.prototype.has = function (name) { return this.get(name) !== null; };
  URLSearchParamsPoly.prototype.set = function (name, value) {
    this.delete(name);
    this._pairs.push([String(name), String(value)]);
  };
  URLSearchParamsPoly.prototype.append = function (name, value) {
    this._pairs.push([String(name), String(value)]);
  };
  URLSearchParamsPoly.prototype.delete = function (name) {
    this._pairs = this._pairs.filter(function (pair) { return pair[0] !== name; });
  };
  URLSearchParamsPoly.prototype.toString = function () {
    return this._pairs.map(function (pair) {
      return encodeURIComponent(pair[0]) + '=' + encodeURIComponent(pair[1]);
    }).join('&');
  };
  URLSearchParamsPoly.prototype.forEach = function (callback) {
    this._pairs.forEach(function (pair) { callback(pair[1], pair[0], this); }, this);
  };
  URLSearchParamsPoly.prototype.entries = function () { return this._pairs[Symbol.iterator](); };
  URLSearchParamsPoly.prototype.keys = function () {
    return this._pairs.map(function (pair) { return pair[0]; })[Symbol.iterator]();
  };
  URLSearchParamsPoly.prototype.values = function () {
    return this._pairs.map(function (pair) { return pair[1]; })[Symbol.iterator]();
  };
  URLSearchParamsPoly.prototype[Symbol.iterator] = URLSearchParamsPoly.prototype.entries;
  define('URLSearchParams', URLSearchParamsPoly);
  var SearchParamsImpl = g.URLSearchParams;

  function URLPoly(url, base) {
    var text = String(url);
    if (base && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(text)) {
      var baseUrl = new URLPoly(String(base));
      if (text.indexOf('//') === 0) text = baseUrl.protocol + text;
      else if (text.charAt(0) === '/') text = baseUrl.origin + text;
      else if (text.charAt(0) === '?') text = baseUrl.origin + baseUrl.pathname + text;
      else if (text.charAt(0) === '#') text = baseUrl.origin + baseUrl.pathname + baseUrl.search + text;
      else text = baseUrl.origin + baseUrl.pathname.replace(/[^/]*$/, '') + text;
    }
    var match = /^([a-zA-Z][a-zA-Z0-9+.-]*:)(\/\/([^/?#]*))?([^?#]*)(\?[^#]*)?(#.*)?$/.exec(text);
    if (!match) throw new TypeError('Invalid URL: ' + text);
    this.protocol = match[1].toLowerCase();
    var authority = match[3] || '';
    var at = authority.lastIndexOf('@');
    this.username = '';
    this.password = '';
    if (at >= 0) {
      var userinfo = authority.slice(0, at);
      authority = authority.slice(at + 1);
      var colon = userinfo.indexOf(':');
      this.username = colon < 0 ? userinfo : userinfo.slice(0, colon);
      this.password = colon < 0 ? '' : userinfo.slice(colon + 1);
    }
    this.host = authority;
    var hostMatch = /^(\[[^\]]*\]|[^:]*)(?::(\d*))?$/.exec(authority);
    this.hostname = hostMatch ? hostMatch[1] : authority;
    this.port = hostMatch && hostMatch[2] ? hostMatch[2] : '';
    this.pathname = match[4] || (authority ? '/' : '');
    this.search = match[5] || '';
    this.hash = match[6] || '';
    this.origin = authority ? this.protocol + '//' + authority : 'null';
    this.searchParams = new SearchParamsImpl(this.search);
    var self = this;
    var syncSearch = function () {
      var query = self.searchParams.toString();
      self.search = query ? '?' + query : '';
    };
    ['set', 'append', 'delete'].forEach(function (method) {
      var original = self.searchParams[method].bind(self.searchParams);
      self.searchParams[method] = function () { var result = original.apply(null, arguments); syncSearch(); return result; };
    });
  }
  Object.defineProperty(URLPoly.prototype, 'href', {
    get: function () {
      var auth = this.username ? this.username + (this.password ? ':' + this.password : '') + '@' : '';
      return this.protocol + (this.host ? '//' + auth + this.host : '') + this.pathname + this.search + this.hash;
    },
  });
  URLPoly.prototype.toString = function () { return this.href; };
  URLPoly.prototype.toJSON = function () { return this.href; };
  define('URL', URLPoly);

  // ---------- Headers ----------
  function HeadersPoly(init) {
    this._map = {};
    if (!init) return;
    if (typeof init.forEach === 'function' && !Array.isArray(init)) {
      init.forEach(function (value, key) { this.set(key, value); }, this);
    } else if (Array.isArray(init)) {
      init.forEach(function (pair) { this.append(pair[0], pair[1]); }, this);
    } else {
      Object.keys(init).forEach(function (key) { this.set(key, init[key]); }, this);
    }
  }
  HeadersPoly.prototype.get = function (name) {
    var value = this._map[String(name).toLowerCase()];
    return value === undefined ? null : value;
  };
  HeadersPoly.prototype.has = function (name) { return String(name).toLowerCase() in this._map; };
  HeadersPoly.prototype.set = function (name, value) { this._map[String(name).toLowerCase()] = String(value); };
  HeadersPoly.prototype.append = function (name, value) {
    var key = String(name).toLowerCase();
    this._map[key] = this._map[key] ? this._map[key] + ', ' + String(value) : String(value);
  };
  HeadersPoly.prototype.delete = function (name) { delete this._map[String(name).toLowerCase()]; };
  HeadersPoly.prototype.forEach = function (callback) {
    var self = this;
    Object.keys(this._map).forEach(function (key) { callback(self._map[key], key, self); });
  };
  HeadersPoly.prototype.entries = function () { return Object.entries(this._map)[Symbol.iterator](); };
  HeadersPoly.prototype.keys = function () { return Object.keys(this._map)[Symbol.iterator](); };
  HeadersPoly.prototype.values = function () { return Object.values(this._map)[Symbol.iterator](); };
  HeadersPoly.prototype.getSetCookie = function () {
    var value = this.get('set-cookie');
    return value ? value.split(/\n|,(?=\s*[A-Za-z0-9_]+=)/).map(function (part) { return part.trim(); }).filter(Boolean) : [];
  };
  HeadersPoly.prototype[Symbol.iterator] = HeadersPoly.prototype.entries;
  define('Headers', HeadersPoly);
  var HeadersImpl = g.Headers;

  // ---------- Blob / File / FormData ----------
  function BlobPoly(parts, options) {
    this.type = (options && options.type) || '';
    var chunks = (parts || []).map(toByteArray);
    var total = chunks.reduce(function (sum, chunk) { return sum + chunk.length; }, 0);
    this._bytes = new Uint8Array(total);
    var offset = 0;
    chunks.forEach(function (chunk) { this._bytes.set(chunk, offset); offset += chunk.length; }, this);
    this.size = total;
  }
  BlobPoly.prototype.text = function () { return Promise.resolve(utf8Decode(this._bytes)); };
  BlobPoly.prototype.arrayBuffer = function () {
    return Promise.resolve(this._bytes.buffer.slice(this._bytes.byteOffset, this._bytes.byteOffset + this._bytes.byteLength));
  };
  BlobPoly.prototype.slice = function (start, end, type) {
    return new BlobPoly([this._bytes.slice(start || 0, end)], { type: type || '' });
  };
  define('Blob', BlobPoly);
  function FilePoly(parts, name, options) {
    BlobPoly.call(this, parts, options);
    this.name = String(name || '');
    this.lastModified = (options && options.lastModified) || Date.now();
  }
  FilePoly.prototype = Object.create(BlobPoly.prototype);
  FilePoly.prototype.constructor = FilePoly;
  define('File', FilePoly);
  function FormDataPoly() { this._pairs = []; }
  FormDataPoly.prototype.append = function (name, value, filename) {
    this._pairs.push([String(name), value, filename]);
  };
  FormDataPoly.prototype.set = function (name, value, filename) {
    this.delete(name);
    this.append(name, value, filename);
  };
  FormDataPoly.prototype.get = function (name) {
    for (var i = 0; i < this._pairs.length; i++) if (this._pairs[i][0] === name) return this._pairs[i][1];
    return null;
  };
  FormDataPoly.prototype.getAll = function (name) {
    return this._pairs.filter(function (pair) { return pair[0] === name; }).map(function (pair) { return pair[1]; });
  };
  FormDataPoly.prototype.has = function (name) { return this.get(name) !== null; };
  FormDataPoly.prototype.delete = function (name) {
    this._pairs = this._pairs.filter(function (pair) { return pair[0] !== name; });
  };
  FormDataPoly.prototype.forEach = function (callback) {
    this._pairs.forEach(function (pair) { callback(pair[1], pair[0], this); }, this);
  };
  FormDataPoly.prototype.entries = function () {
    return this._pairs.map(function (pair) { return [pair[0], pair[1]]; })[Symbol.iterator]();
  };
  FormDataPoly.prototype.keys = function () {
    return this._pairs.map(function (pair) { return pair[0]; })[Symbol.iterator]();
  };
  FormDataPoly.prototype.values = function () {
    return this._pairs.map(function (pair) { return pair[1]; })[Symbol.iterator]();
  };
  FormDataPoly.prototype[Symbol.iterator] = FormDataPoly.prototype.entries;
  define('FormData', FormDataPoly);

  // ---------- Response / Request ----------
  function bodyBytesOf(body) {
    if (body == null) return new Uint8Array(0);
    if (body instanceof BlobPoly) return body._bytes;
    return toByteArray(body);
  }
  function ResponsePoly(body, init) {
    init = init || {};
    this._bytes = bodyBytesOf(body);
    this.status = init.status || 200;
    this.statusText = init.statusText || '';
    this.ok = this.status >= 200 && this.status < 300;
    this.headers = new HeadersImpl(init.headers || {});
    this.url = init.url || '';
    this.redirected = false;
  }
  ResponsePoly.prototype.text = function () { return Promise.resolve(utf8Decode(this._bytes)); };
  ResponsePoly.prototype.json = function () { return this.text().then(function (text) { return JSON.parse(text); }); };
  ResponsePoly.prototype.arrayBuffer = function () {
    return Promise.resolve(this._bytes.buffer.slice(this._bytes.byteOffset, this._bytes.byteOffset + this._bytes.byteLength));
  };
  ResponsePoly.prototype.blob = function () { return Promise.resolve(new BlobPoly([this._bytes])); };
  ResponsePoly.prototype.clone = function () {
    var copy = new ResponsePoly(this._bytes, { status: this.status, statusText: this.statusText, url: this.url });
    copy.headers = new HeadersImpl(this.headers);
    return copy;
  };
  define('Response', ResponsePoly);
  function RequestPoly(input, init) {
    init = init || {};
    this.url = typeof input === 'string' ? input : (input && input.url) || '';
    this.method = String(init.method || (input && input.method) || 'GET').toUpperCase();
    this.headers = new HeadersImpl(init.headers || (input && input.headers) || {});
    this._bytes = bodyBytesOf(init.body);
    this.signal = init.signal || (input && input.signal) || null;
    this.redirect = init.redirect || 'follow';
  }
  RequestPoly.prototype.text = function () { return Promise.resolve(utf8Decode(this._bytes)); };
  RequestPoly.prototype.json = function () { return this.text().then(function (text) { return JSON.parse(text); }); };
  RequestPoly.prototype.arrayBuffer = function () {
    return Promise.resolve(this._bytes.buffer.slice(this._bytes.byteOffset, this._bytes.byteOffset + this._bytes.byteLength));
  };
  RequestPoly.prototype.clone = function () {
    return new RequestPoly(this.url, { method: this.method, headers: this.headers, body: this._bytes, signal: this.signal });
  };
  define('Request', RequestPoly);

  // ---------- AbortController / AbortSignal ----------
  function AbortSignalPoly() {
    this.aborted = false;
    this.reason = undefined;
    this._listeners = [];
  }
  AbortSignalPoly.prototype.addEventListener = function (type, listener) {
    if (type === 'abort' && typeof listener === 'function') this._listeners.push(listener);
  };
  AbortSignalPoly.prototype.removeEventListener = function (type, listener) {
    this._listeners = this._listeners.filter(function (item) { return item !== listener; });
  };
  AbortSignalPoly.prototype.throwIfAborted = function () {
    if (this.aborted) throw this.reason || new Error('The operation was aborted');
  };
  define('AbortSignal', AbortSignalPoly);
  function AbortControllerPoly() { this.signal = new AbortSignalPoly(); }
  AbortControllerPoly.prototype.abort = function (reason) {
    if (this.signal.aborted) return;
    this.signal.aborted = true;
    var error = reason || new Error('The operation was aborted');
    if (!reason) error.name = 'AbortError';
    this.signal.reason = error;
    this.signal._listeners.slice().forEach(function (listener) {
      try { listener({ type: 'abort', target: this.signal }); } catch (e) {}
    }, this);
  };
  define('AbortController', AbortControllerPoly);

  // ---------- Buffer（Uint8Array 封装，覆盖核心用到的静态/实例方法） ----------
  function BufferPoly() {}
  BufferPoly.from = function (input, encoding) {
    if (typeof input === 'string') {
      if (encoding === 'base64') return Uint8Array.from(g.atob(input).split('').map(function (c) { return c.charCodeAt(0); }));
      if (encoding === 'hex') {
        var bytes = new Uint8Array(Math.floor(input.length / 2));
        for (var i = 0; i < bytes.length; i++) bytes[i] = parseInt(input.substr(i * 2, 2), 16);
        return bytes;
      }
      if (encoding === 'latin1' || encoding === 'binary') {
        var latin = new Uint8Array(input.length);
        for (var j = 0; j < input.length; j++) latin[j] = input.charCodeAt(j) & 0xff;
        return latin;
      }
      return utf8Encode(input);
    }
    if (Array.isArray(input)) return Uint8Array.from(input);
    return toByteArray(input);
  };
  BufferPoly.alloc = function (size) { return new Uint8Array(size); };
  BufferPoly.concat = function (list) {
    var total = list.reduce(function (sum, item) { return sum + item.length; }, 0);
    var out = new Uint8Array(total);
    var offset = 0;
    list.forEach(function (item) { out.set(toByteArray(item), offset); offset += item.length; });
    return out;
  };
  BufferPoly.byteLength = function (input) {
    return typeof input === 'string' ? utf8Encode(input).length : toByteArray(input).length;
  };
  BufferPoly.isBuffer = function (value) { return value instanceof Uint8Array; };
  define('Buffer', BufferPoly);

  define('structuredClone', function (value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  });
  define('queueMicrotask', function (fn) { Promise.resolve().then(fn); });

  if (typeof g.crypto === 'undefined') {
    g.crypto = {
      getRandomValues: function (array) {
        for (var i = 0; i < array.length; i++) array[i] = Math.floor(Math.random() * 256);
        return array;
      },
    };
  }
  if (g.crypto && typeof g.crypto.randomUUID !== 'function') {
    try {
      g.crypto.randomUUID = function () {
        var bytes = new Uint8Array(16);
        if (typeof g.crypto.getRandomValues === 'function') g.crypto.getRandomValues(bytes);
        else for (var i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        var hex = '';
        for (var j = 0; j < 16; j++) hex += ('0' + bytes[j].toString(16)).slice(-2);
        return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16)
          + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
      };
    } catch (e) { /* 原生 crypto 可能只读 */ }
  }

  // fetch 由 plugin/http-util.js 的 $httpClient 桥接在 runtime-entry 中安装；
  // 这里先占位，避免模块顶层引用时直接 ReferenceError。
  if (typeof g.fetch === 'undefined') {
    g.__PLUGIN_FETCH_PLACEHOLDER__ = true;
    g.fetch = function () {
      return Promise.reject(new Error('fetch is not available before plugin runtime initialization'));
    };
  }
})();
