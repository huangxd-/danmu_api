// LiteRecord 不保留 B 站原始 mode，必须在适配器读取载荷之前识别高级弹幕。
// 仅处理已确认的 mode 7/8/9，不对普通模式的 JSON/代码文本作猜测，不加载 Full。
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const isNativeMode = mode => mode === 7 || mode === 8 || mode === 9;

// BAS 中只读取 def text 块的 content 字符串，不解释或执行脚本。
function basText(text) {
  const tokens = text.matchAll(/\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|[A-Za-z_][\w]*|[^\s]/g);
  const texts = [];
  let state = 0, depth = 0, prop = 0;
  for (const [token] of tokens) {
    if (token.startsWith('//') || token.startsWith('/*')) continue;
    if (depth === 0) {
      if (state === 0) state = token === 'def' ? 1 : 0;
      else if (state === 1) state = token === 'text' ? 2 : token === 'def' ? 1 : 0;
      else if (state === 2) state = /^[A-Za-z_]\w*$/.test(token) ? 3 : 0;
      else {
        depth = token === '{' ? 1 : 0;
        state = 0;
        prop = 0;
      }
      continue;
    }
    if (token === '{') { depth++; prop = 0; continue; }
    if (token === '}') { depth--; prop = 0; continue; }
    if (depth !== 1) continue;
    if (prop === 0) prop = token === 'content' ? 1 : 0;
    else if (prop === 1) prop = token === '=' ? 2 : token === 'content' ? 1 : 0;
    else {
      if (token.startsWith('"')) {
        try {
          const body = JSON.parse(token);
          if (typeof body === 'string' && body.trim()) texts.push(body);
        } catch { /* 不可安全提取的字符串不展示脚本原文 */ }
      }
      prop = 0;
    }
  }
  return texts.join('\n');
}

export function downgradeBiliNativeText(text, mode, policy = 'raw_text') {
  if (!isNativeMode(mode) || policy === 'off') return text;
  if (mode === 7) {
    try {
      const value = JSON.parse(text);
      if (Array.isArray(value) && typeof value[4] === 'string' && value[4].trim()) return value[4];
      // 未知 JSON 结构不可显示原始载荷。
      return null;
    } catch {
      // 只有确实是可打印、非结构化文本才保留，避免原始高级 JSON 刷屏。
      if (policy === 'raw_text' && text.trim() && !/^[\s]*[\[{"']/.test(text)
        && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) return text;
    }
  } else if (mode === 9) {
    const body = basText(text);
    if (body.trim()) return body;
  }
  // mode 8 是代码；未知/无法提取的高级弹幕不展示原始脚本。
  return null;
}

// 只扫描 protobuf wire 元数据，原始普通记录保持字节级原样。
// 长度/字段号需要安全整数；id 等大整数仅跳过（不解码成业务数值）。
function varint(bytes, pos, end) {
  let value = 0, multiplier = 1;
  for (let i = 0; i < 10 && pos < end; i++) {
    const byte = bytes[pos++];
    value += (byte & 127) * multiplier;
    if (!(byte & 128)) return { value, pos };
    multiplier *= 128;
  }
  throw new Error('Malformed Bilibili protobuf varint');
}
function field(bytes, pos, end) {
  const start = pos;
  const tag = varint(bytes, pos, end);
  const wire = tag.value % 8;
  const id = Math.floor(tag.value / 8);
  let value, valueStart = tag.pos, next;
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('Malformed Bilibili protobuf field');
  if (wire === 0) {
    const v = varint(bytes, valueStart, end);
    value = v.value;
    next = v.pos;
  } else if (wire === 2) {
    const len = varint(bytes, valueStart, end);
    valueStart = len.pos;
    next = valueStart + len.value;
  } else if (wire === 1 || wire === 5) {
    next = valueStart + (wire === 1 ? 8 : 4);
  } else {
    throw new Error('Unsupported Bilibili protobuf wire type');
  }
  if (!Number.isSafeInteger(next) || next > end || next <= start) throw new Error('Truncated Bilibili protobuf');
  return { id, wire, start, value, valueStart, end: next };
}
function lenBytes(n) {
  const out = [];
  while (n >= 128) { out.push(n % 128 + 128); n = Math.floor(n / 128); }
  out.push(n);
  return Uint8Array.from(out);
}
function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let pos = 0;
  for (const part of parts) { out.set(part, pos); pos += part.length; }
  return out;
}

function downgradePb(bytes, policy) {
  const pieces = [];
  let copied = 0;
  for (let pos = 0; pos < bytes.length;) {
    const outer = field(bytes, pos, bytes.length);
    pos = outer.end;
    if (outer.id !== 1 || outer.wire !== 2) continue;
    let mode = 1, content = null;
    for (let inner = outer.valueStart; inner < outer.end;) {
      const f = field(bytes, inner, outer.end);
      inner = f.end;
      if (f.id === 3 && f.wire === 0) mode = f.value;
      else if (f.id === 7 && f.wire === 2) content = f;
    }
    if (!isNativeMode(mode)) continue;
    const body = content ? downgradeBiliNativeText(decoder.decode(bytes.subarray(content.valueStart, content.end)), mode, policy) : null;
    pieces.push(bytes.subarray(copied, outer.start));
    copied = outer.end;
    if (body === null) continue; // 删除整个无可读正文的 elem
    const replacement = encoder.encode(body);
    // 保留未知字段、ID、时间戳、颜色；重写 mode 和 content。
    const innerPieces = [];
    let cursor = outer.valueStart;
    for (let inner = outer.valueStart; inner < outer.end;) {
      const f = field(bytes, inner, outer.end);
      inner = f.end;
      if ((f.id === 3 && f.wire === 0) || (f.id === 7 && f.wire === 2)) {
        innerPieces.push(bytes.subarray(cursor, f.start));
        cursor = f.end;
        // 保留最后一个字段语义，不重复输出原始 native payload。
        if (f.id === 3) innerPieces.push(Uint8Array.of(24, 1));
        else innerPieces.push(Uint8Array.of(58), lenBytes(replacement.length), replacement);
      }
    }
    innerPieces.push(bytes.subarray(cursor, outer.end));
    const rewritten = concat(innerPieces);
    pieces.push(Uint8Array.of(10), lenBytes(rewritten.length), rewritten);
  }
  if (!pieces.length) return bytes;
  pieces.push(bytes.subarray(copied));
  return concat(pieces);
}

function decodeXml(text) {
  return text.replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, entity => {
    const named = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };
    if (entity in named) return named[entity];
    const n = entity[2].toLowerCase() === 'x' ? parseInt(entity.slice(3, -1), 16) : Number(entity.slice(2, -1));
    return Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : entity;
  });
}
function escapeXml(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function downgradeXml(text, policy) {
  return text.replace(/<d\b([^>]*?)>([\s\S]*?)<\/d\s*>/gi, (whole, attrs, raw) => {
    const p = /(?:^|\s)p\s*=\s*(["'])(.*?)\1/i.exec(attrs);
    if (!p) return whole;
    const values = p[2].split(',');
    const mode = Number(values[1]);
    if (!isNativeMode(mode)) return whole;
    const body = downgradeBiliNativeText(decodeXml(raw), mode, policy);
    if (body === null) return '';
    values[1] = '1';
    const updated = attrs.slice(0, p.index) + p[0].replace(p[2], values.join(',')) + attrs.slice(p.index + p[0].length);
    return '<d' + updated + '>' + escapeXml(body) + '</d>';
  });
}

export function downgradeLiteNativeInput(adapterId, input, policy = 'raw_text') {
  if (policy === 'off') return input;
  if ((adapterId === 'dan_any.adapter.bili-pb' || adapterId === 'dan_any.adapter.bili-pb-bstar') && input instanceof Uint8Array) {
    return downgradePb(input, policy);
  }
  if (adapterId === 'dan_any.adapter.bili-xml' && (typeof input === 'string' || input instanceof Uint8Array)) {
    return downgradeXml(typeof input === 'string' ? input : decoder.decode(input), policy);
  }
  return input;
}
