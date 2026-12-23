// 本插件从项目 https://github.com/huangxd-/danmu_api.git 一键导出，配置参数使用说明请参考该项目README

// Rex 的 JavaScriptCore 不提供 URLSearchParams；B 站合并分段解析与流程追踪的
// 凭据遮罩都依赖它，缺失时会直接抛出 "URLSearchParams is not a constructor"。
const forwardGlobal = typeof globalThis !== 'undefined'
  ? globalThis
  : (typeof self !== 'undefined' ? self : this);

if (typeof forwardGlobal.URLSearchParams === 'undefined') {
  forwardGlobal.URLSearchParams = class URLSearchParams {
    constructor(init = '') {
      this._rows = [];

      if (init instanceof URLSearchParams) {
        for (const [key, value] of init.entries()) {
          this.append(key, value);
        }
      } else if (typeof init === 'string') {
        const text = init.replace(/^\?/, '');
        for (const part of text.split('&')) {
          if (!part) continue;
          const separator = part.indexOf('=');
          const key = separator < 0 ? part : part.slice(0, separator);
          const value = separator < 0 ? '' : part.slice(separator + 1);
          this.append(this._decode(key), this._decode(value));
        }
      } else if (init && typeof init[Symbol.iterator] === 'function') {
        for (const [key, value] of init) {
          this.append(key, value);
        }
      } else if (init && typeof init === 'object') {
        for (const [key, value] of Object.entries(init)) {
          this.append(key, value);
        }
      }
    }

    _decode(part) {
      try {
        return decodeURIComponent(String(part).replace(/\+/g, ' '));
      } catch (error) {
        return String(part);
      }
    }

    _encode(part) {
      return encodeURIComponent(String(part))
        .replace(/[!'()~]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)
        .replace(/%20/g, '+');
    }

    append(key, value) {
      this._rows.push([String(key), String(value)]);
    }

    delete(key) {
      const name = String(key);
      this._rows = this._rows.filter(([item]) => item !== name);
    }

    get(key) {
      const name = String(key);
      const row = this._rows.find(([item]) => item === name);
      return row ? row[1] : null;
    }

    getAll(key) {
      const name = String(key);
      return this._rows.filter(([item]) => item === name).map(([, value]) => value);
    }

    has(key) {
      const name = String(key);
      return this._rows.some(([item]) => item === name);
    }

    set(key, value) {
      const name = String(key);
      const nextValue = String(value);
      const index = this._rows.findIndex(([item]) => item === name);
      if (index < 0) {
        this.append(name, nextValue);
        return;
      }
      this._rows[index] = [name, nextValue];
      this._rows = this._rows.filter(([item], rowIndex) => item !== name || rowIndex === index);
    }

    sort() {
      this._rows.sort(([left], [right]) => left.localeCompare(right));
    }

    keys() {
      return this._rows.map(([key]) => key)[Symbol.iterator]();
    }

    values() {
      return this._rows.map(([, value]) => value)[Symbol.iterator]();
    }

    entries() {
      return this._rows[Symbol.iterator]();
    }

    forEach(callback, thisArg) {
      this._rows.forEach(([key, value]) => callback.call(thisArg, value, key, this));
    }

    [Symbol.iterator]() {
      return this.entries();
    }

    toString() {
      return this._rows
        .map(([key, value]) => `${this._encode(key)}=${this._encode(value)}`)
        .join('&');
    }

    get size() {
      return this._rows.length;
    }
  };
}

class URL {
  constructor(url, base) {
    if (base) {
      // 如果提供了基础URL，拼接相对路径
      if (url.startsWith('/')) {
        // 处理绝对路径形式
        const baseWithoutPath = base.replace(/\/[^\/]*$/, '');
        this._url = baseWithoutPath + url;
      } else if (url.startsWith('./') || !url.startsWith('http')) {
        // 处理相对路径
        const baseWithoutPath = base.replace(/\/[^\/]*$/, '');
        this._url = baseWithoutFile + '/' + url.replace('./', '');
      } else {
        this._url = url;
      }
    } else {
      this._url = url;
    }

    // 解析URL组件
    this.parseURL(this._url);
  }

  parseURL(url) {
    const hashIndex = url.indexOf('#');
    this.hash = hashIndex === -1 ? '' : url.substring(hashIndex);
    const urlWithoutHash = hashIndex === -1 ? url : url.substring(0, hashIndex);

    // 基础URL解析逻辑
    const match = urlWithoutHash.match(/^([^:]+):\/\/([^\/]+)(.*)$/);
    if (match) {
      this.protocol = match[1] + ':';
      this.hostname = match[2];
      const pathAndQuery = match[3] || '';
      const queryIndex = pathAndQuery.indexOf('?');
      
      if (queryIndex !== -1) {
        this.pathname = pathAndQuery.substring(0, queryIndex);
        this.search = pathAndQuery.substring(queryIndex);
      } else {
        this.pathname = pathAndQuery;
        this.search = '';
      }
    } else {
      this.protocol = '';
      this.hostname = '';
      this.pathname = urlWithoutHash;
      this.search = '';
    }
  }

  toString() {
    return this._url;
  }

  static createObjectURL(obj) {
    // 简单的模拟实现
    return 'blob:' + Date.now();
  }

  static revokeObjectURL(url) {
    // 简单的模拟实现
  }

  get href() {
    return this._url;
  }

  get origin() {
    return this.protocol + '//' + this.hostname;
  }

  get host() {
    return this.hostname;
  }

  get searchParams() {
    return new URLSearchParams(this.search);
  }
}

class AbortController {
  constructor() {
    this.signal = new AbortSignal();
  }

  abort() {
    this.signal.abort();
  }
}

class AbortSignal {
  constructor() {
    this.aborted = false;
    this.onabort = null;
    this.listeners = [];
  }

  abort() {
    if (this.aborted) return;
    
    this.aborted = true;
    
    // 触发所有监听器
    this.listeners.forEach(listener => {
      try {
        if (typeof listener === 'function') {
          listener({ type: 'abort' });
        } else if (listener && typeof listener.handleEvent === 'function') {
          listener.handleEvent({ type: 'abort' });
        }
      } catch (e) {
        // 忽略监听器中的错误
      }
    });
    
    // 触发onabort回调
    if (this.onabort) {
      try {
        this.onabort({ type: 'abort' });
      } catch (e) {
        // 忽略onabort回调中的错误
      }
    }
  }

  addEventListener(type, listener) {
    if (type === 'abort') {
      this.listeners.push(listener);
      // 如果已经中止，立即触发监听器
      if (this.aborted) {
        try {
          if (typeof listener === 'function') {
            listener({ type: 'abort' });
          } else if (listener && typeof listener.handleEvent === 'function') {
            listener.handleEvent({ type: 'abort' });
          }
        } catch (e) {
          // 忽略监听器中的错误
        }
      }
    }
  }

  removeEventListener(type, listener) {
    if (type === 'abort') {
      const index = this.listeners.indexOf(listener);
      if (index !== -1) {
        this.listeners.splice(index, 1);
      }
    }
  }

  dispatchEvent(event) {
    if (event.type === 'abort') {
      this.abort();
    }
  }
}

const { setTimeout: customSetTimeout, clearTimeout: customClearTimeout } = (function() {
  let timerId = 0;
  const timers = new Map();

  const setTimeoutFn = function(callback, delay = 0) {
    const id = ++timerId;
    
    if (typeof Promise !== 'undefined') {
      Promise.resolve().then(() => {
        if (timers.has(id)) {
          try {
            callback();
          } catch (e) {
            console.error('setTimeout error:', e);
          } finally {
            timers.delete(id);
          }
        }
      });
    } else {
      // 同步执行
      try {
        callback();
      } catch (e) {
        console.error('setTimeout error:', e);
      }
    }
    
    timers.set(id, { callback, delay, timestamp: Date.now() });
    return id;
  };

  const clearTimeoutFn = function(id) {
    return timers.delete(id);
  };

  return {
    setTimeout: setTimeoutFn,
    clearTimeout: clearTimeoutFn
  };
})();

const setTimeout = customSetTimeout;
const clearTimeout = customClearTimeout;

class Headers {
  constructor(init = {}) {
    this._headers = {};
    if (init instanceof Headers) {
      // 从另一个Headers实例初始化
      for (const [key, value] of init.entries()) {
        this.set(key, value);
      }
    } else if (Array.isArray(init)) {
      // 从键值对数组初始化
      for (const [key, value] of init) {
        this.set(key, value);
      }
    } else if (init && typeof init === 'object') {
      // 从对象初始化
      for (const [key, value] of Object.entries(init)) {
        this.set(key, value);
      }
    }
  }

  append(name, value) {
    name = name.toLowerCase();
    if (this._headers[name]) {
      this._headers[name] = this._headers[name] + ', ' + value;
    } else {
      this._headers[name] = value;
    }
  }

  delete(name) {
    delete this._headers[name.toLowerCase()];
  }

  get(name) {
    return this._headers[name.toLowerCase()] || null;
  }

  has(name) {
    return name.toLowerCase() in this._headers;
  }

  set(name, value) {
    this._headers[name.toLowerCase()] = String(value);
  }

  forEach(callback, thisArg) {
    for (const [name, value] of Object.entries(this._headers)) {
      callback.call(thisArg, value, name, this);
    }
  }

  *entries() {
    for (const [name, value] of Object.entries(this._headers)) {
      yield [name, value];
    }
  }

  *keys() {
    for (const name of Object.keys(this._headers)) {
      yield name;
    }
  }

  *values() {
    for (const value of Object.values(this._headers)) {
      yield value;
    }
  }

  [Symbol.iterator]() {
    return this.entries();
  }

  toJSON() {
    return { ...this._headers };
  }
}

class Response {
  constructor(body, init = {}) {
    this.status = init.status || 200;
    this.statusText = init.statusText || 'OK';
    this.headers = new Headers(init.headers || {}); 
    this.type = 'default';
    this.url = '';
    this.redirected = false;
    
    this._bodyUsed = false;
    if (body !== undefined && body !== null) {
      this._body = body;
    } else {
      this._body = '';
    }
  }

  get ok() {
    return this.status >= 200 && this.status < 300;
  }

  get bodyUsed() {
    return this._bodyUsed;
  }

  _checkBodyUsed() {
    if (this._bodyUsed) {
      throw new TypeError('body stream already read');
    }
    this._bodyUsed = true;
  }

  async json() {
    this._checkBodyUsed();
    if (typeof this._body === 'string') {
      return JSON.parse(this._body);
    }
    return this._body;
  }

  async text() {
    this._checkBodyUsed();
    if (typeof this._body === 'string') {
      return this._body;
    }
    return String(this._body);
  }

  clone() {
    if (this._bodyUsed) {
      throw new TypeError('cannot clone a disturbed response');
    }
    const cloned = new Response(this._body, {
      status: this.status,
      statusText: this.statusText,
      headers: this.headers
    });
    return cloned;
  }
}

// Forward 的 JavaScriptCore 不提供 TextEncoder / TextDecoder；dan-any Lite 的
// JS 目标 UTF-8 桥接与导出器需要它们，提供零依赖 UTF-8 实现。
if (typeof forwardGlobal.TextEncoder === 'undefined') {
  forwardGlobal.TextEncoder = class TextEncoder {
    encode(input = '') {
      const text = String(input);
      const bytes = [];
      for (let i = 0; i < text.length; i++) {
        let code = text.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
          const low = text.charCodeAt(i + 1);
          if (low >= 0xdc00 && low <= 0xdfff) {
            code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
            i++;
          }
        }
        if (code < 0x80) bytes.push(code);
        else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
        else if (code < 0x10000) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
        else bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      }
      return new Uint8Array(bytes);
    }
  };
}

if (typeof forwardGlobal.TextDecoder === 'undefined') {
  forwardGlobal.TextDecoder = class TextDecoder {
    constructor(label = 'utf-8', options = {}) {
      this.fatal = Boolean(options.fatal);
      this.ignoreBOM = Boolean(options.ignoreBOM);
    }
    decode(input) {
      const bytes = input instanceof Uint8Array ? input : new Uint8Array(input?.buffer ?? input ?? []);
      let out = '';
      for (let i = 0; i < bytes.length;) {
        const b = bytes[i];
        let code, size;
        if (b < 0x80) { code = b; size = 1; }
        else if ((b & 0xe0) === 0xc0) { code = b & 0x1f; size = 2; }
        else if ((b & 0xf0) === 0xe0) { code = b & 0x0f; size = 3; }
        else if ((b & 0xf8) === 0xf0) { code = b & 0x07; size = 4; }
        else { if (this.fatal) throw new TypeError('Invalid UTF-8 byte'); out += '\uFFFD'; i++; continue; }
        if (i + size > bytes.length || (size > 1 && (bytes[i + 1] & 0xc0) !== 0x80)) {
          if (this.fatal) throw new TypeError('Invalid UTF-8 sequence');
          out += '\uFFFD';
          i++;
          continue;
        }
        for (let j = 1; j < size; j++) code = (code << 6) | (bytes[i + j] & 0x3f);
        if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
          if (this.fatal) throw new TypeError('Invalid UTF-8 code point');
          out += '\uFFFD';
        } else out += String.fromCodePoint(code);
        i += size;
      }
      if (!this.ignoreBOM && out.charCodeAt(0) === 0xfeff) out = out.slice(1);
      return out;
    }
  };
}
