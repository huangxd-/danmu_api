// Portable pure-JS port of github.com/beilunyang/openhongguo v0.4.1
// internal/protocol/sign (x-gorgon / x-helios / x-medusa / x-ladon / x-argus stubs).
// No Node-only APIs and no external dependencies.

const u32 = (x) => x >>> 0;

const rol32 = (value, count) => {
  const n = count & 31;
  return n === 0 ? value >>> 0 : (((value << n) | (value >>> (32 - n))) >>> 0);
};

const ror32 = (value, count) => {
  const n = count & 31;
  return n === 0 ? value >>> 0 : (((value >>> n) | (value << (32 - n))) >>> 0);
};

const MASK64 = (1n << 64n) - 1n;

const ror64 = (value, count) => {
  const n = count & 63;
  if (n === 0) return value & MASK64;
  return ((value >> BigInt(n)) | (value << BigInt(64 - n))) & MASK64;
};

const rol64 = (value, count) => ror64(value, 64 - (count & 63));

const reverseBits = (value) => {
  let result = 0;
  for (let i = 0; i < 8; i++) {
    result = ((result << 1) | ((value >> i) & 1)) & 0xff;
  }
  return result;
};

const rol8 = (value, count) => {
  const n = count & 7;
  return ((value << n) | (value >>> (8 - n))) & 0xff;
};

const ror8 = (value, count) => {
  const n = count & 7;
  return ((value >>> n) | (value << (8 - n))) & 0xff;
};

const zigzag = (value) => {
  const v = BigInt(value);
  return ((v << 1n) ^ (v >> 63n)) & MASK64;
};

const le32 = (value) => {
  const out = new Uint8Array(4);
  const v = value >>> 0;
  out[0] = v & 255;
  out[1] = (v >>> 8) & 255;
  out[2] = (v >>> 16) & 255;
  out[3] = (v >>> 24) & 255;
  return out;
};

const be32 = (value) => {
  const out = new Uint8Array(4);
  const v = value >>> 0;
  out[0] = (v >>> 24) & 255;
  out[1] = (v >>> 16) & 255;
  out[2] = (v >>> 8) & 255;
  out[3] = v & 255;
  return out;
};

const le64 = (value) => {
  const out = new Uint8Array(8);
  let v = value & MASK64;
  for (let i = 0; i < 8; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
};

const be64 = (value) => {
  const out = new Uint8Array(8);
  let v = value & MASK64;
  for (let i = 7; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
};

const readLE64 = (bytes, offset) => {
  let v = 0n;
  for (let i = 7; i >= 0; i--) {
    v = (v << 8n) | BigInt(bytes[offset + i]);
  }
  return v;
};

const concat = (...parts) => {
  let size = 0;
  for (const part of parts) size += part.length;
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

const xorBytes = (a, b) => {
  const out = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i] ^ b[i % b.length];
  return out;
};

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const bytesToBase64 = (bytes) => {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64_ALPHABET[b0 >>> 2];
    out += B64_ALPHABET[((b0 & 3) << 4) | (b1 >>> 4)];
    out += i + 1 < bytes.length ? B64_ALPHABET[((b1 & 15) << 2) | (b2 >>> 6)] : '=';
    out += i + 2 < bytes.length ? B64_ALPHABET[b2 & 63] : '=';
  }
  return out;
};

const base64ToBytes = (s) => {
  const clean = String(s).replace(/[\s=]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let acc = 0;
  let bits = 0;
  let at = 0;
  for (let i = 0; i < clean.length; i++) {
    const idx = B64_ALPHABET.indexOf(clean[i]);
    if (idx < 0) throw new TypeError('invalid base64 character');
    acc = (acc << 6) | idx;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[at++] = (acc >>> bits) & 0xff;
    }
  }
  return out.subarray(0, at);
};

const bytesToHex = (bytes) => {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
};

const hexToBytes = (hex) => {
  const s = String(hex).replace(/\s+/g, '');
  if (s.length % 2 !== 0) throw new TypeError('invalid hex length');
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
};

const stringToUtf8Bytes = (str) => {
  const out = [];
  for (let i = 0; i < str.length; i++) {
    let cp = str.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < str.length) {
      const low = str.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (low - 0xdc00);
        i++;
      }
    }
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
  }
  return Uint8Array.from(out);
};

const utf8BytesToString = (bytes) => {
  let out = '';
  for (let i = 0; i < bytes.length; ) {
    const b0 = bytes[i++];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (bytes[i++] & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f));
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
      const cp = ((b0 & 0x07) << 18) | ((bytes[i++] & 0x3f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
      const v = cp - 0x10000;
      out += String.fromCharCode(0xd800 + (v >> 10), 0xdc00 + (v & 0x3ff));
    } else {
      out += String.fromCharCode(b0);
    }
  }
  return out;
};

// --- prim.go ---

const MD5_K = new Uint32Array([
  0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
  0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
  0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
  0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
  0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
  0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
  0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
  0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
]);

const MD5_S = new Uint8Array([
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
]);

const md5Raw = (value) => {
  const bitLen = BigInt(value.length) * 8n;
  const padded = new Uint8Array(Math.ceil((value.length + 9) / 64) * 64);
  padded.set(value);
  padded[value.length] = 0x80;
  const lenBytes = le64(bitLen);
  padded.set(lenBytes, padded.length - 8);

  let a = 0x67452301;
  let b = 0xefcdab89;
  let c = 0x98badcfe;
  let d = 0x10325476;
  const m = new Uint32Array(16);

  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) {
      const p = off + i * 4;
      m[i] = (padded[p] | (padded[p + 1] << 8) | (padded[p + 2] << 16) | (padded[p + 3] << 24)) >>> 0;
    }
    let aa = a, bb = b, cc = c, dd = d;
    for (let i = 0; i < 64; i++) {
      let f, g;
      if (i < 16) {
        f = (bb & cc) | (~bb & dd);
        g = i;
      } else if (i < 32) {
        f = (dd & bb) | (~dd & cc);
        g = (5 * i + 1) & 15;
      } else if (i < 48) {
        f = bb ^ cc ^ dd;
        g = (3 * i + 5) & 15;
      } else {
        f = cc ^ (bb | ~dd);
        g = (7 * i) & 15;
      }
      const next = (bb + rol32((aa + f + MD5_K[i] + m[g]) >>> 0, MD5_S[i])) >>> 0;
      aa = dd;
      dd = cc;
      cc = bb;
      bb = next;
    }
    a = (a + aa) >>> 0;
    b = (b + bb) >>> 0;
    c = (c + cc) >>> 0;
    d = (d + dd) >>> 0;
  }
  return concat(le32(a), le32(b), le32(c), le32(d));
};

const getIV = (iv, data) => {
  let value = iv >>> 0;
  for (let i = 0; i < data.length; i++) {
    if ((i & 1) === 0) {
      value = ((value >>> 4) ^ value ^ (value << 6) ^ data[i]) >>> 0;
    } else {
      const inner = ((value >>> 7) ^ value ^ (data[i] | (value << 12))) >>> 0;
      value = (~inner) >>> 0;
    }
  }
  return value >>> 0;
};

const sumMD5 = (data) => {
  let check = 0x20220420;
  for (let i = 0; i < 12; i++) {
    let temp;
    if ((i & 1) === 0) {
      temp = ((check >>> 3) ^ check) >>> 0;
      check = (data[i] ^ (check << 7)) >>> 0;
    } else {
      temp = ((check >>> 5) ^ check) >>> 0;
      check = (data[i] | (check << 11)) >>> 0;
      check = (~check) >>> 0;
    }
    check = (check ^ temp) >>> 0;
  }
  return ((check | 4) ^ 0x01000000) >>> 0;
};

// --- sm3.go ---

const sm3P0 = (x) => (x ^ rol32(x, 9) ^ rol32(x, 17)) >>> 0;
const sm3P1 = (x) => (x ^ rol32(x, 15) ^ rol32(x, 23)) >>> 0;

const sm3Sum = (msg) => {
  const h = new Uint32Array([
    0x7380166f, 0x4914b2b9, 0x172442d7, 0xda8a0600,
    0xa96f30bc, 0x163138aa, 0xe38dee4d, 0xb0fb0e4e,
  ]);
  const bitLen = BigInt(msg.length) * 8n;
  const padded = new Uint8Array(Math.ceil((msg.length + 9) / 64) * 64);
  padded.set(msg);
  padded[msg.length] = 0x80;
  padded.set(be64(bitLen), padded.length - 8);

  const w = new Uint32Array(68);
  const wp = new Uint32Array(64);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) {
      const p = off + i * 4;
      w[i] = ((padded[p] << 24) | (padded[p + 1] << 16) | (padded[p + 2] << 8) | padded[p + 3]) >>> 0;
    }
    for (let j = 16; j < 68; j++) {
      const x = (w[j - 16] ^ w[j - 9] ^ rol32(w[j - 3], 15)) >>> 0;
      w[j] = (sm3P1(x) ^ rol32(w[j - 13], 7) ^ w[j - 6]) >>> 0;
    }
    for (let j = 0; j < 64; j++) wp[j] = (w[j] ^ w[j + 4]) >>> 0;

    let a = h[0], b = h[1], c = h[2], d = h[3];
    let e = h[4], f = h[5], g = h[6], hh = h[7];
    for (let j = 0; j < 64; j++) {
      const tj = j < 16 ? 0x79cc4519 : 0x7a879d8a;
      const ss1 = rol32((rol32(a, 12) + e + rol32(tj, j)) >>> 0, 7);
      const ss2 = (ss1 ^ rol32(a, 12)) >>> 0;
      const ff = j < 16 ? (a ^ b ^ c) : ((a & b) | (a & c) | (b & c));
      const gg = j < 16 ? (e ^ f ^ g) : ((e & f) | (~e & g));
      const tt1 = (ff + d + ss2 + wp[j]) >>> 0;
      const tt2 = (gg + hh + ss1 + w[j]) >>> 0;
      d = c;
      c = rol32(b, 9);
      b = a;
      a = tt1;
      hh = g;
      g = rol32(f, 19);
      f = e;
      e = sm3P0(tt2);
    }
    h[0] = (h[0] ^ a) >>> 0;
    h[1] = (h[1] ^ b) >>> 0;
    h[2] = (h[2] ^ c) >>> 0;
    h[3] = (h[3] ^ d) >>> 0;
    h[4] = (h[4] ^ e) >>> 0;
    h[5] = (h[5] ^ f) >>> 0;
    h[6] = (h[6] ^ g) >>> 0;
    h[7] = (h[7] ^ hh) >>> 0;
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i++) out.set(be32(h[i]), i * 4);
  return out;
};

// --- sha256 (medusa_device.go) ---

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const sha256Sum = (msg) => {
  const bitLen = BigInt(msg.length) * 8n;
  const padded = new Uint8Array(Math.ceil((msg.length + 9) / 64) * 64);
  padded.set(msg);
  padded[msg.length] = 0x80;
  padded.set(be64(bitLen), padded.length - 8);

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) {
      const p = off + i * 4;
      w[i] = ((padded[p] << 24) | (padded[p + 1] << 16) | (padded[p + 2] << 8) | padded[p + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = (ror32(w[i - 15], 7) ^ ror32(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>> 0;
      const s1 = (ror32(w[i - 2], 17) ^ ror32(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0;
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h[0], b = h[1], c = h[2], d = h[3];
    let e = h[4], f = h[5], g = h[6], hh = h[7];
    for (let i = 0; i < 64; i++) {
      const s1 = (ror32(e, 6) ^ ror32(e, 11) ^ ror32(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const t1 = (hh + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const s0 = (ror32(a, 2) ^ ror32(a, 13) ^ ror32(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const t2 = (s0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i++) out.set(be32(h[i]), i * 4);
  return out;
};

// --- const.go + playback_v5_constants.go ---

const SBOX_B64 = '+n0Ia5xZs0sEXznQOEqRmQBnpiCf9U2Ccybu3xhmgzOAAxn72f6uqqmwUsYL83klTni0NqxdGieeiNu9PGPsSRXBMB/cuFbUbM3KCUPINaPvHvSW0vwOcnuUhNHqRVpiAj/TEoE0K91+5ijypUYTATsh9mE3KSoN7Yyvv51cuyR2D3XkU4nhmI2xmmVwT1RMWKtub4sjxAcRDLrPoKSO2AU9FLLadMPX577Wf95IFj6FkKFVt3dCIsmGUC4X+WQxLJvxbRxEaOPpqJOXyzJX6+Vxaq3AzMfF/WAdoi1Hp+JRaV56zgpBtpWP97mH4DoGEIq1+FvV8LyS/3wvwugbQOwb2r26mJEMsiuDQTRn+wrYdrVGBVlhI3WQhyrjUBVMrLF5667llUcEaPCGPVGLD8qO5LlO8hKCvA7V9+8oJc9bXelqVQLhM76T5/WtnT45JKji+hdX0HoNCDDWuKON/QeaxB5uImSX0h2wv0VmP2zd2yeApxHcpsVS+MC2yFwAc2B7oBkTqsk1SEvTpM2fmfMQREBUfin0Bh+iq6EvPPavhWI2IX9e3yAas7Tm/3KEj2UmlFp36kN4x0rMLBRrxuh0U/zUHM4xcAMYjJY4MonxOl/X+alpt2M3WMI7w3HLnpIBigtNiJu7T21v4P6lSd5WFgntnMEt7oF92XzRLkJbTcGmXepE/UVOG6E/0YnhfS+q26utWcuxzpooyeD2cDlK1/8w9d28VzsRjbLuALbmGlp8+d7EzS6Au7lMpZ+ECMZvQmzwJ+eLOpxR+2chdUExp8ogQyq3v9l68rX4jCwjg0+PYKAEEzcU4wHFY2ZcdIHfWL1okD3SszT0GZMyKdZJrg1L2AeerB4tC0C4crp2EHGo5FYdSP7lwkeR2ocmnR+Ia8CYviUJlzOjhRZef9xuVOn3qcjow3fQgivsAmKKkg4+sA8F8/GWeDiGNhg8JM8KtFPMYWWkx5TVFX5t73kiNRJqjlIGVXtGZFCV4gzt0xcDopuZ6xz8r9Rzafpf9ywev8jh8592gHFIqpStZPuJxmDDMrNN0uBE3V+oscdoIzTJbRJ/t+sVvqnReJOgDJKk10fjisJwqyZBmnmn2BSFj8BvVtCMEbkuPOKdzw7eA11GPs04Qw8zWtkaZWwiO/wwpojqN6K0jY5RnNZA7vn4hPSul+nKCkVnVwQvg1zVxcSCtqORmB9KrJaBbssbCQivGJVJfVTt+hYxOtq4ZvWl8f4QAQZ0zGPffCgl9s6yT4vlvIdpu4YhBwA25wtQWZsc6GJYGWHyvSdeuh3mmUI9DSq13Fsp8C1MU3tqc04/df9LoTUXVXI5INOw/e8C7Hd+5CvbkMEFnnrUUmskEw==';
const MEDUSA_SIGN_KEY = hexToBytes('8ebdfa3806ecc5cee79423e6029ed82540bc2218bb7eaef71cb691f7aa8aa2f5');
const MEDUSA_AES_KEY = hexToBytes('f1593376766ea98d34f31b057a9d5be4');
const MEDUSA_AES_IV = hexToBytes('1fe109a4125283f418de9e051a969e12');
const APP_ID = '8662';

const PLAYBACK_V5_LICENSE = '646637794';
const PLAYBACK_V5_MAGIC = hexToBytes('2d4b4fca49750d433fb5ae2c226dcc56');
const PLAYBACK_V5_SIGN_KEY = hexToBytes('b23c2a470a20d105dc3f8c4438f8272ed46d6c89ffdcdedd5108698d26e9489d');
const PLAYBACK_V5_SBOX = hexToBytes('53290fe9e51f316f90f74a7e034d367784ab49237cd0135cdc632c322fd3be0e2624a417ecd9151a7ff64f60730a87f9445ec6ada2f865d22b696c4188f24c0df37b75510b939f6bc2fe6883e68bc8c722181ba0bdb08c9871b50c9a16b46eea8eed20ba4b8a14e0fcf1468dbbef05a93e5a9d7dcf06898635c1fd99f5de287a80c594daaab19b6279fbd75070cb52eb2555c456e39e7839853874e2f0013ac0b64742d8ca10e4b79c955de8b843ce4ed464a6a72ed508091c92e7b3eedd1e1dd12afac321618fa3d65f9167c982f43d66a53c6a1997585b346dbf9672ff37cdbc073b2dae11453304df00815476b2a13fccdb30b957a8acafe127400248591238922563e36406d37a24100b7902a028044e218453c2a399199c9d13dc40c55ba67e502273850ebdc1a2e2188b8f2d9e3cb909b8c46a2a9f4a6dd93007eafa65b7b3a881aa908cc74f0ad76bbbb58617c37012ca05a469fd44e62eecf1e4272ce860c0ae5eadf99b20d8f0234174006f3f110d7657d01645d4eff8f71471cbfe1cb2f52648727bf3c9de55153e031b4d61757db63dbf7782eeafe9018a8891362fb14759ac32bab03b349aeb5a377c5156be4c8dfbe13a684bda39cf836697c894545fe0f2491acea9fc6252f4ff1e0fe72bd2df6e67a7f635e5bcc6d1a5dd951d89960887a18eb40c785cdb1f80ed42299333ab98cdd67f316cd54346585dccd759fb722789b08807cc0fda293f7e5e1819bb0353517020b31d3d00374952bea2c421e862040a9ec892a05b266b7a0d0cc316f483b81af39715657ffe32ad8de0c13077646035236ee5363e5f900e9a7cf850a81cd9960b6df73317226f99eaa6fff15cec34acb98246639b918ab2851466a7cdfc4ad1b52c2ae95a58d3734e47ddd5b7560193f644ef9c408b7dee39b4d6aabf4de761e3252d4c7ba3843187745d55e6a5db05d42b45caed43c0c5d0b64bfa9d94a4a9d8f2f0e1a108dcfd288fd2bc1fc7bd675412138169cb09249875ba3b68cfb11180afae104fc9789571c6dfce02413886796ae21e3c488cc21b9f423a066c2eabf98e2fdeeb5776e4f5d09a515ba58cbbab3e37b09fd4f6d9244df80512e84cd7956be301cf64f1429d58577cc241f3a2c655144f81aaf95a4e108da894b38970561ae9002619fbbac91fa922ed202bfc62cb08e0de2a7f3631435f8b47c8a3c563b4db4071ce74c46da6fa696a9e282d1e825d663b93bfd56c48dce1884bb10fccea063929f746443fd830a4232e53da21a1f2d1bdfebc3a02c10a1b8ad31d04fd616590d272ac737e98eb33af60528716bee78ec0ee8699031177277d9cff32542c67caf5f44591681335ae0e178f3409a7803db83892dde5b9b7f0c750e24aef077badd678a09b850b84ec1597e4963cb5e675df1c0d6fb618496ecd76c35c798325590c2fb27a5e');

const MEDUSA_EMULATOR_FLAGS = Uint8Array.from([0x08, 0, 0, 0, 0, 0, 0, 0]);
const MEDUSA_DEVICE_FLAGS = Uint8Array.from([0x04, 0x05, 0, 0, 0, 0, 0, 0]);
const MEDUSA_INSTALL_ANCHOR = 1795440816000;
const NO_PERM = '!noperm!';
const NO_PERM_INT = -888888;
const NOT_SET = '!notset!';
const UNSET_INT = -999999;
const MEDUSA_V5_VERSION = 5;
const MEDUSA_V5_SDK_VERSION = 'v04.10.03-ml-android';
const MEDUSA_V5_SDK_CODE = 0x040a0300;
const MEDUSA_V5_ENV_VERSION = 'v04.10.03.04-bugfix';
const MEDUSA_V5_PACKED_HEAD = 0xca;
const MEDUSA_DEVICE_STATUS = 369;
const MEDUSA_EMULATOR_STATUS = 377;
const MEDUSA_V5_UNSET = 694367;

// --- aes.go + playback_v5_aes.go ---

const AES_CON2 = [
  [1, 0, 2, 3],
  [2, 0, 3, 1],
  [0, 1, 3, 2],
  [1, 0, 2, 3],
];

const AES_ORDER = [
  [0, 9, 14, 11, 4, 13, 2, 7, 8, 1, 6, 15, 12, 5, 10, 3],
  [0, 9, 14, 15, 4, 13, 2, 7, 8, 1, 6, 3, 12, 5, 10, 11],
  [0, 9, 14, 7, 4, 13, 2, 11, 8, 1, 6, 3, 12, 5, 10, 15],
  [0, 9, 14, 11, 4, 13, 2, 7, 8, 1, 6, 15, 12, 5, 10, 3],
];

const AES_INIT_WORD = new Uint32Array([0xca025ddc, 0x823dc546, 0xc9420583, 0xc298225f]);

const expandAESWith = (key, init, box) => {
  const initial = new Uint8Array(16);
  const le = le32(init);
  for (let i = 0; i < 4; i++) initial.set(le, i * 4);
  const expanded = new Uint8Array(48);
  expanded.set(xorBytes(initial, key));
  let rounds = 8;
  for (let i = 4; i < 12; i++) {
    const at = 4 * (i - 1);
    let a = expanded[at], b = expanded[at + 1], c = expanded[at + 2], d = expanded[at + 3];
    if (i % 4 === 0) {
      const t = ((init >>> (rounds & 24)) ^ box[b]) & 255;
      b = box[c];
      c = box[d];
      d = box[a];
      a = t;
    }
    rounds += 2;
    expanded[at + 4] = a ^ expanded[at - 12];
    expanded[at + 5] = b ^ expanded[at - 11];
    expanded[at + 6] = c ^ expanded[at - 10];
    expanded[at + 7] = d ^ expanded[at - 9];
  }
  const keys = [];
  for (let i = 0; i < 12; i++) keys.push(expanded.subarray(i * 4, i * 4 + 4));
  return keys;
};

const makeAesV3 = (box, con2, order, keys) => {
  const addCon = (state, roundKeys) => {
    for (let i = 0; i < 4; i++) {
      const rk = roundKeys[i];
      for (let j = 0; j < 4; j++) state[i * 4 + j] ^= rk[con2[j]];
    }
  };
  const sub = (state) => {
    for (let i = 0; i < 16; i++) state[i] = box[state[i]];
    const old = state.slice();
    for (let i = 0; i < 4; i++) state.set(old.subarray(con2[i] * 4, con2[i] * 4 + 4), i * 4);
  };
  const shift = (state) => {
    const flat = state.slice();
    for (let i = 0; i < 16; i++) state[i] = flat[order[i]];
  };
  const shiftCon = (state) => {
    const old = state.slice();
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) state[i * 4 + j] = old[i * 4 + con2[j]];
    }
  };
  const mixColumns = (state) => {
    const xt = (x) => (((x << 1) ^ (x & 128 ? 0x1b : 0)) & 255);
    for (let i = 0; i < 4; i++) {
      const t = state[i] ^ state[4 + i] ^ state[8 + i] ^ state[12 + i];
      const u = state[i];
      state[i] ^= t ^ xt(state[i] ^ state[4 + i]);
      state[4 + i] ^= t ^ xt(state[4 + i] ^ state[8 + i]);
      state[8 + i] ^= t ^ xt(state[8 + i] ^ state[12 + i]);
      state[12 + i] ^= t ^ xt(state[12 + i] ^ u);
    }
  };
  return {
    block(value) {
      const state = Uint8Array.from(value.subarray(0, 16));
      addCon(state, keys.slice(0, 4));
      for (let i = 1; i < 3; i++) {
        sub(state);
        shift(state);
        if (i === 1) {
          shiftCon(state);
          mixColumns(state);
        }
        addCon(state, keys.slice(i * 4, i * 4 + 4));
      }
      for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) state[i * 4 + j] ^= keys[4 + i][j];
      }
      return state;
    },
  };
};

const newAESV3 = (key, khronos) => {
  const all = base64ToBytes(SBOX_B64);
  const word = khronos & 3;
  const box = all.subarray(word * 256, word * 256 + 256);
  return makeAesV3(box, AES_CON2[word], AES_ORDER[word], expandAESWith(key, AES_INIT_WORD[word], box));
};

const aesV3Encrypt = (a, data, iv) => {
  const source = Uint8Array.from(data);
  const plaintext = new Uint8Array(32);
  for (let i = 0; i < 31; i++) {
    const at = i * 8;
    const n0 = (source[at] >> 4) & 2;
    const n1 = n0 | (source[at + 1] & 64);
    const n2 = n1 | ((source[at + 2] >> 2) & 1);
    const n3 = n2 | ((source[at + 3] << 3) & 128);
    const n4 = n3 | ((source[at + 4] >> 1) & 4);
    const n5 = n4 | ((source[at + 5] << 3) & 16);
    const n6 = n5 | ((source[at + 6] << 5) & 32);
    plaintext[i] = n6 | ((source[at + 7] >> 4) & 8);
  }
  plaintext[31] = 1;
  const blocks = new Uint8Array(32);
  let previous = Uint8Array.from(iv);
  for (let off = 0; off < 32; off += 16) {
    const value = a.block(xorBytes(plaintext.subarray(off, off + 16), previous));
    blocks.set(value, off);
    previous = value;
  }
  for (let i = 0; i < 31; i++) {
    const at = i * 8;
    const k = blocks[i];
    source[at] &= 0xdf;
    source[at] |= (k << 4) & 32;
    source[at + 1] &= 0xbf;
    source[at + 1] |= k & 64;
    source[at + 2] &= 0xfb;
    source[at + 2] |= (k << 2) & 4;
    source[at + 3] &= 0xef;
    source[at + 3] |= (k >> 3) & 16;
    source[at + 4] &= 0xf7;
    source[at + 4] |= (k + k) & 8;
    source[at + 5] &= 0xfd;
    source[at + 5] |= (k >> 3) & 2;
    source[at + 6] &= 0xfe;
    source[at + 6] |= (k >> 5) & 1;
    source[at + 7] &= 0x7f;
    source[at + 7] |= (k << 4) & 128;
  }
  return concat(Uint8Array.of(blocks[31]), source);
};

const PLAYBACK_V5_CON2 = [
  [2, 0, 3, 1],
  [1, 3, 2, 0],
  [3, 2, 1, 0],
  [2, 3, 1, 0],
];

const PLAYBACK_V5_ORDER = [
  [0, 9, 14, 15, 4, 13, 2, 7, 8, 1, 6, 3, 12, 5, 10, 11],
  [0, 9, 14, 11, 4, 13, 2, 3, 8, 1, 6, 15, 12, 5, 10, 7],
  [0, 9, 14, 3, 4, 13, 2, 15, 8, 1, 6, 11, 12, 5, 10, 7],
  [0, 9, 14, 15, 4, 13, 2, 3, 8, 1, 6, 11, 12, 5, 10, 7],
];

const PLAYBACK_V5_INIT_WORD = new Uint32Array([0xbbb5de72, 0xd4638d5b, 0x92a5f73b, 0x89f8a1c9]);
const PLAYBACK_V5_WIRE = [6, 5, 3, 4, 2, 7, 1, 0];
const PLAYBACK_V5_COMPACT = [1, 7, 3, 6, 2, 0, 4, 5];

const encryptPlaybackV5 = (data, key, iv, timestamp) => {
  const word = timestamp & 3;
  const box = PLAYBACK_V5_SBOX.subarray(word * 256, word * 256 + 256);
  const cipher = makeAesV3(
    box,
    PLAYBACK_V5_CON2[word],
    PLAYBACK_V5_ORDER[word],
    expandAESWith(key, PLAYBACK_V5_INIT_WORD[word], box)
  );
  const plain = new Uint8Array(32);
  for (let i = 0; i < 31; i++) {
    for (let j = 0; j < 8; j++) {
      const at = i * 8 + j;
      if (at < data.length) {
        plain[i] |= ((data[at] >> PLAYBACK_V5_WIRE[j]) & 1) << PLAYBACK_V5_COMPACT[j];
      }
    }
  }
  plain[31] = 1;
  const first = cipher.block(xorBytes(plain.subarray(0, 16), iv));
  const bits = concat(first, cipher.block(xorBytes(plain.subarray(16), first)));
  const out = Uint8Array.from(data);
  for (let i = 0; i < 31; i++) {
    for (let j = 0; j < 8; j++) {
      const at = i * 8 + j;
      if (at < out.length) {
        out[at] = (out[at] & ~(1 << PLAYBACK_V5_WIRE[j])) | (((bits[i] >> PLAYBACK_V5_COMPACT[j]) & 1) << PLAYBACK_V5_WIRE[j]);
      }
    }
  }
  return concat(Uint8Array.of(bits[31]), out);
};

// --- proto.go ---

const varint = (value) => {
  const out = [];
  let v = value;
  while (v > 127n) {
    out.push(Number(v & 127n) | 128);
    v >>= 7n;
  }
  out.push(Number(v));
  return Uint8Array.from(out);
};

const protoKey = (tag, wire) => varint((BigInt(tag) << 3n) | BigInt(wire));

const protoBytes = (tag, body) => {
  if (body.length === 0) return new Uint8Array(0);
  return concat(protoKey(tag, 2), varint(BigInt(body.length)), body);
};

const protoString = (tag, s) => protoBytes(tag, stringToUtf8Bytes(s));

const protoSInt = (tag, value) => concat(protoKey(tag, 0), varint(zigzag(value)));

const protoFloat = (tag, value) => {
  const buf = new ArrayBuffer(4);
  new DataView(buf).setFloat32(0, value, true);
  return concat(protoKey(tag, 5), new Uint8Array(buf));
};

const protoEmpty = (tag) => concat(protoKey(tag, 2), Uint8Array.of(0));

// --- f13.go ---

const BRANCH0_TT = new Uint32Array([
  0xebb64faf, 0x07aadcc2, 0xcf3187bf, 0xe01138ff, 0x6d0bfcff, 0x5a30a3be, 0xb41ad638, 0x34180eb8,
  0xf233eb6f, 0xb1a584cc, 0xccc30dc7, 0x47d1db51, 0xd55653de, 0x70a84fa1, 0x57473c12, 0xf76f0288,
  0x2c077f0a, 0xda0dcad0, 0xfbb86f6c, 0xfdc4cf00, 0x688a020d, 0xe676c6a6, 0x8cd6338b, 0x1a3c8d0e,
  0xcce8b06b, 0x6ad0ed0b, 0xa0522717, 0xdc71ac83, 0x2285db71, 0xd5b4dda6, 0x736f8650, 0x6560306c,
  0x617ce2a6, 0xe423417e, 0x0a40e143, 0x544e4032, 0x88dffb2a, 0x716c1ae0, 0x4c467a88, 0x05b23bb3,
  0xe1d0b866, 0xbaa3dcb8, 0xae3374d3, 0xc3381a50, 0x1702f75b, 0xfe6da368, 0xf0b4cf48, 0x4e0ffbb8,
  0x72aad10d, 0x26c53a3d, 0xf2bce0f6, 0xb4557581, 0x4a257fdd, 0x8c3182a2, 0xab0b3b86, 0x3d5dfb14,
  0x4f103634, 0xd37b52d7, 0x444eff16, 0xeb0a33d1, 0x6ca86f6e, 0x00284ba7, 0x08387cfa, 0x5fb37586,
]);

const BRANCH0_INIT = new Uint32Array([
  0x7aba4fc8, 0x67166507, 0x6403fa00, 0x340f512f,
  984304912, 3005047866, 2874125293, 2152413264,
]);

const expandWords = (data) => {
  const di = new Uint32Array(128);
  for (let off = 0; off + 4 <= data.length; off += 4) {
    di[off / 4] = ((data[off] << 24) | (data[off + 1] << 16) | (data[off + 2] << 8) | data[off + 3]) >>> 0;
  }
  let di0 = di[0];
  for (let i = 0; i < 112; i++) {
    const di1 = di[i + 1];
    const di14 = di[i + 14];
    const r1 = (rol32(di1, 14) ^ rol32(di1, 25) ^ (di1 >>> 3)) >>> 0;
    const r2 = (rol32(di14, 13) ^ rol32(di14, 15) ^ (di14 >>> 10)) >>> 0;
    di[i + 16] = (di0 + di[i + 9] + r1 + r2) >>> 0;
    di0 = di1;
  }
  return di;
};

const mixRounds = (state, rounds, di, tt, ivV1) => {
  const s = Uint32Array.from(state);
  for (let i = 0; i < rounds[0]; i++) {
    const base = (ivV1 + i) >>> 0;
    const w = di[base & 127];
    const i1 = rounds[1], i2 = rounds[2], i3 = rounds[3], i4 = rounds[4];
    const i5 = rounds[5], i6 = rounds[6], i7 = rounds[7], i8 = rounds[8];
    const i9 = rounds[9], i10 = rounds[10];
    const n1 = (((s[i3] ^ s[i4]) & s[i1]) ^ s[i3]) >>> 0;
    const n2 = (rol32(s[i1], 26) ^ rol32(s[i1], 21) ^ rol32(s[i1], 7)) >>> 0;
    const n4 = (w + n1 + n2 + tt[base & 63] + s[i5]) >>> 0;
    const n5 = (rol32(s[i2], 30) ^ rol32(s[i2], 19) ^ rol32(s[i2], 10)) >>> 0;
    const n6 = ((s[i2] & s[i6]) | ((s[i2] | s[i6]) & s[i7])) >>> 0;
    const n7 = (n5 + n6) >>> 0;
    const old = s[i9];
    const last = s[s.length - 1];
    for (let k = s.length - 1; k > 0; k--) s[k] = s[k - 1];
    s[0] = last;
    s[i10] = (n7 + n4) >>> 0;
    s[i8] = (old + n4) >>> 0;
  }
  return s;
};

// --- f13_v5.go ---

const F13_V5_IV = new Uint32Array([0x79e0f2fb, 0xc8b52570, 0xebc2f8cd, 0x7c104d93]);
const F13_V5_FINAL = new Uint32Array([0x19be4866, 0xe85986b4, 0xe19b326e, 0x71d1d7d4]);
const F13_V5_PAD = Uint8Array.from([0x84, 0x96, 0x77, 0x9d, 0xd4, 0x15, 0x0b, 0xf8]);
const F13_V5_K = new Uint32Array([
  0xa7aefe20, 0x7149f1d6, 0x47e4ca07, 0xe9b58f67, 0x93b924de, 0xc614d0f5, 0x38afe0ef, 0xb2bbad73,
  0xe24444c3, 0x9d3aec9b, 0xdf7b37e4, 0xd8b16d40, 0xf8ac31b8, 0x76b9a90b, 0x31d833ee, 0x953fce64,
  0x6a6b2b48, 0x8c138276, 0x6d24a010, 0x18da124b, 0xbbeb82ee, 0x39f7ea56, 0x149f4fe1, 0x229946bc,
  0x0327f309, 0xf4f50e66, 0x62d569aa, 0x78419f92, 0x4db088a7, 0x7430a018, 0xf31d88f4, 0x2f4ed651,
  0x9b13fe59, 0x45c5910d, 0x374bf0ec, 0xd5a5b69e, 0xefaceb16, 0x714f4811, 0x4c98233b, 0xc9e6e7b1,
  0xd0623b3f, 0xdf5e4f6f, 0xccb31244, 0xaddab856, 0x6faf9c9e, 0x62804e10, 0x6fa7e29d, 0x7e429d51,
  0xcdb31e01, 0xb339e419, 0xe497a8a3, 0xebeca6bc, 0x1746cd57, 0xfbf4f54a, 0xd5ea2a8b, 0xb4f02ed2,
  0x0512b192, 0xefad4d29, 0xd59bec05, 0x2a1436e2, 0xfaea73c1, 0x1ebdbae8, 0x8ff257bd, 0x2d59351d,
]);
const F13_V5_ORDER = Uint8Array.from([
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
  0, 10, 5, 14, 3, 4, 15, 13, 6, 1, 12, 8, 9, 7, 11, 2,
  8, 10, 3, 1, 14, 3, 7, 2, 5, 0, 13, 9, 11, 4, 15, 12,
  8, 9, 15, 10, 2, 6, 5, 13, 13, 1, 7, 3, 11, 14, 4, 12,
]);
const F13_V5_SHIFT = Uint8Array.from([
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
]);

const f13V5Variant = (querySM3, bodyMD5, ts) =>
  getIV(getIV(getIV(0x20230928, querySM3), bodyMD5), le32(ts)) & 15;

const f13V5Supported = (variant) => variant === 5 || variant === 12;

const f13V5Tail = (head) => {
  let h = 0x20220420;
  for (let i = 0; i < 8; i++) {
    const cb = head[i];
    if ((i & 1) === 0) {
      h = (((h << 7) ^ cb ^ (h >>> 3) ^ h) >>> 0);
    } else {
      h = (~(((h << 11) | cb) ^ (h >>> 5) ^ h)) >>> 0;
    }
  }
  const out = le32(h);
  out[0] &= 0xdb;
  out[3] ^= 1;
  return out;
};

const f13V5HeadMD5 = (querySM3, bodyMD5, ts) => {
  const t = ts >>> 0;
  const inBuf = new Uint8Array(52);
  inBuf.set(querySM3, 0);
  inBuf.set(bodyMD5, 32);
  inBuf.set(le32(t), 48);
  const w = (at) => (inBuf[at] | (inBuf[at + 1] << 8) | (inBuf[at + 2] << 16) | (inBuf[at + 3] << 24)) >>> 0;
  const pad = new Uint8Array(8);
  for (let i = 0; i < 8; i++) pad[i] = ror8(F13_V5_PAD[i], (t - 1) & 7);
  const m = new Uint32Array([
    w(36), w(32), (pad[0] | (pad[1] << 8) | (pad[2] << 16) | (pad[3] << 24)) >>> 0, w(24),
    w(40), w(28), (pad[4] | (pad[5] << 8) | (pad[6] << 16) | (pad[7] << 24)) >>> 0, w(44),
    w(0), w(4), w(8), 0x1a0,
    w(48), w(16), w(20), w(12),
  ]);
  const iv = new Uint32Array(4);
  for (let i = 0; i < 4; i++) iv[i] = ror32(F13_V5_IV[i], (t + 2) & 31);
  let a = iv[0], b = iv[1], c = iv[2], d = iv[3];
  for (let i = 0; i < 64; i++) {
    let f;
    const round = (i / 16) | 0;
    if (round === 0) f = (d ^ (b & (c ^ d))) >>> 0;
    else if (round === 1) f = (c ^ (d & (b ^ c))) >>> 0;
    else if (round === 2) f = (b ^ c ^ d) >>> 0;
    else f = (c ^ (b | (~d >>> 0))) >>> 0;
    const k = ror32(F13_V5_K[i], (t + 3 + round) & 31);
    const x = (a + f + m[F13_V5_ORDER[i]] + k) >>> 0;
    a = d;
    d = c;
    c = b;
    b = (b + rol32(x, F13_V5_SHIFT[i])) >>> 0;
  }
  const state = [a, b, c, d];
  const out = new Uint8Array(16);
  for (let i = 0; i < 4; i++) {
    out.set(le32(((iv[i] + state[i]) ^ ror32(F13_V5_FINAL[i], (t + 8) & 31)) >>> 0), i * 4);
  }
  return out;
};

const f13V5HeadSHA = (querySM3, bodyMD5, ts) => {
  const seed = 0x9d4a97c2;
  const count = (seed + (ts >>> 0)) >>> 0;
  const table = new Uint32Array(BRANCH0_TT.length);
  for (let i = 0; i < BRANCH0_TT.length; i++) table[i] = ror32(BRANCH0_TT[i], count + 1);
  const padSrc = [0xfa, 0x45, 0x61, 0xd7];
  const pad = new Uint8Array(4);
  for (let i = 0; i < 4; i++) {
    pad[i] = ((padSrc[i] | (padSrc[i] << 8)) & 0xffff) >>> ((count + 2) & 7);
  }
  const words = expandWords(concat(querySM3, bodyMD5, le32(ts), pad, Uint8Array.from([0, 0, 0, 0, 0, 0, 1, 0xa0])));
  const initial = new Uint32Array(BRANCH0_INIT.length);
  for (let i = 0; i < BRANCH0_INIT.length; i++) initial[i] = ror32(BRANCH0_INIT[i], count);
  const state = mixRounds(initial, [96, 1, 3, 4, 0, 6, 5, 2, 0, 7, 7], words, table, seed);
  const result = new Uint8Array(32);
  for (let i = 0; i < 8; i++) result.set(be32((state[i] + initial[i]) >>> 0), i * 4);
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = result[i] ^ result[i + 16];
  return out;
};

const f13V5 = (querySM3, bodyMD5, ts) => {
  const variant = f13V5Variant(querySM3, bodyMD5, ts);
  if (variant === 5) return concat(f13V5HeadMD5(querySM3, bodyMD5, ts), f13V5Tail(f13V5HeadMD5(querySM3, bodyMD5, ts)));
  if (variant === 12) return concat(f13V5HeadSHA(querySM3, bodyMD5, ts), f13V5Tail(f13V5HeadSHA(querySM3, bodyMD5, ts)));
  return null;
};

// --- gorgon.go ---

const rc4Gorgon = (data, key) => {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i++) s[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    s[i] = s[j];
  }
  const out = new Uint8Array(data.length);
  let ii = 0, jj = 0;
  for (let idx = 0; idx < data.length; idx++) {
    ii = (ii + 1) & 255;
    const x = s[ii];
    jj = (jj + x) & 255;
    const y = s[jj];
    s[ii] = y;
    out[idx] = data[idx] ^ s[(y + y) & 255];
  }
  return out;
};

const xGorgonFlags = (query, body, hasBody, khronos, random, flags, bodyMD5Override) => {
  const queryMD5 = md5Raw(stringToUtf8Bytes(query));
  const bodyMD5 = bodyMD5Override || (hasBody ? md5Raw(body) : new Uint8Array(16));
  const input = concat(
    queryMD5.subarray(0, 4),
    bodyMD5.subarray(0, 4),
    Uint8Array.of(0, 0, 0, 0),
    le32(MEDUSA_V5_SDK_CODE),
    be32(khronos)
  );
  const key = Uint8Array.from([
    0x4a, flags[0], 0x16, (random >>> 8) & 255, 0x47, 0x6c, flags[1], random & 255,
  ]);
  const out = rc4Gorgon(input, key);
  const n = out.length;
  for (let i = 0; i < n; i++) {
    const value = out[i];
    const swapped = ((value >>> 4) | (value << 4)) & 0xff;
    const next = i + 1 < n ? out[i + 1] : out[0];
    out[i] = (~(reverseBits(next ^ swapped) ^ 20)) & 0xff;
  }
  return bytesToHex(concat(
    Uint8Array.from([0x84, 0x04, random & 255, (random >>> 8) & 255, flags[0], flags[1]]),
    out
  ));
};

// --- helios.go ---

const diffuse = (words) => {
  const table = [words[0]];
  let b0 = words[0];
  let b8 = words[1];
  const queue = words.slice(2);
  for (let i = 0n; i < 34n; i++) {
    let x8 = (ror64(b8, 8) + b0) & MASK64;
    x8 ^= i;
    queue.push(x8);
    x8 ^= ror64(b0, 61);
    table.push(x8);
    b0 = x8;
    b8 = queue.shift();
  }
  return table;
};

const heliosV5 = (ts, random) => {
  const t = ts >>> 0;
  const r = random >>> 0;
  const seed = md5Raw(concat(le32(r), stringToUtf8Bytes(APP_ID)));
  const ascii = stringToUtf8Bytes(bytesToHex(seed));
  const words = [];
  for (let i = 0; i < 4; i++) words.push(readLE64(ascii, i * 8));
  const table = diffuse(words);
  const text = stringToUtf8Bytes(`${t}-${PLAYBACK_V5_LICENSE}-${APP_ID}`);
  const padding = 16 - (text.length % 16);
  const padded = new Uint8Array(text.length + padding);
  padded.set(text);
  padded.fill(padding, text.length);
  const out = [le32(r)];
  for (let at = 0; at < padded.length; at += 16) {
    let a = readLE64(padded, at);
    let b = readLE64(padded, at + 8);
    for (let k = 0; k < 34; k++) {
      const key = table[k];
      b = (key ^ (a + ror64(b, 8))) & MASK64;
      a = (b ^ ror64(a, 61)) & MASK64;
    }
    out.push(le64(a), le64(b));
  }
  return bytesToBase64(concat(...out));
};

// --- medusa.go ---

const xmxor = (data, key) => {
  const n = data.length;
  const encoded = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const at = (i * 4) & 28;
    const d0 = key[at];
    const d1 = key[at + 1];
    let d2 = ((((data[i] << 4) | (data[i] >> 4)) & 0xff) + d0) & 0xff;
    d2 = ((~d2) & 0xff) ^ d1;
    d2 = rol8(d2, 3);
    d2 = (d2 + d1) & 0xff;
    d2 ^= d0;
    encoded[n - i - 1] = (~d2) & 0xff;
  }
  const last = encoded[n - 1] ^ encoded[n - 2];
  const first = encoded[0];
  encoded[0] = ((~last & 0xff) + first) & 0xff;
  encoded[1] = ((encoded[0] ^ encoded[n - 1] ^ 254) + encoded[1]) & 0xff;
  const shifted = rol8(encoded[1], 3);
  const fix2 = ((last - first) & 0xff) ^ (shifted ^ 2);
  encoded[2] = (encoded[2] + fix2) & 0xff;
  for (let i = 0; i < n - 4; i++) {
    const sh = rol8(encoded[i + 2], 3);
    const temp = sh ^ encoded[i + 1] ^ ((i + 3) & 255);
    encoded[i + 3] = ((~temp & 0xff) + encoded[i + 3]) & 0xff;
  }
  encoded[n - 1] ^= encoded[n - 2];
  let sum = 0;
  for (let i = 1; i < n; i++) sum += encoded[i];
  encoded[0] = ((encoded[0] ^ encoded[1]) + (sum & 255)) & 0xff;
  return encoded;
};

const keyHash = (signKey, random) => {
  const r = random >>> 0;
  const buf = concat(signKey, le32(r), signKey);
  const hash = sm3Sum(buf);
  const d1 = (r >>> 16) & 255;
  let d2 = (((d1 << 11) | (r >>> 24)) >>> 0);
  d2 = (d2 ^ (d1 >>> 5)) >>> 0;
  d2 = (d2 ^ d1) >>> 0;
  d2 = (~d2) >>> 0;
  return { hash, seed: le32(d2) };
};

// --- medusa_device.go ---

const medusaDeviceOf = (query, deviceID) => {
  const model = queryValue(query, 'device_type');
  if (!model) return null;
  const h = sha256Sum(stringToUtf8Bytes(`medusa-device\0${deviceID}`));
  const pick = (i, n) => {
    let v = 0;
    for (let k = 3; k >= 0; k--) v = (v * 256 + h[i * 4 + k]) >>> 0;
    return v % n;
  };
  const storageBases = [106.83, 108.57, 229.36, 233.91, 487.62];
  const memoryBases = [5.37, 7.42, 11.18, 15.07];
  const storage = Math.fround(storageBases[pick(0, 5)] + Math.fround(Math.fround(pick(1, 400)) / 1000));
  const memory = Math.fround(memoryBases[pick(2, 4)] + Math.fround(Math.fround(pick(3, 90)) / 1000));
  const day = 24 * 60 * 60 * 1000;
  return {
    appVersion: queryValue(query, 'version_name'),
    model,
    brand: queryValue(query, 'device_brand'),
    osVersion: queryValue(query, 'os_version'),
    installMillis: MEDUSA_INSTALL_ANCHOR - day - pick(4, 20 * day),
    storageGB: storage,
    storageFreeGB: Math.fround(storage * Math.fround(0.25 + Math.fround(Math.fround(pick(5, 500)) / 1000))),
    memoryGB: memory,
    memoryFreeGB: Math.fround(0.35 + Math.fround(Math.fround(pick(6, 900)) / 1000)),
  };
};

let medusaCounter = null;
const nextMedusaCount = () => {
  if (medusaCounter === null) {
    medusaCounter = 20 + Number((BigInt(Date.now()) * 1000000n) % 100n);
  }
  return ++medusaCounter;
};

const medusaV5DeviceBlock = (deviceID, env, nowMillis) => {
  const d = env.device;
  const str = (tag, s) => protoString(tag, s === '' ? NOT_SET : s);
  return concat(
    protoSInt(1, 1),
    protoString(3, APP_ID),
    protoString(4, deviceID),
    protoString(5, NOT_SET),
    protoString(6, NO_PERM),
    protoSInt(7, NO_PERM_INT),
    protoSInt(8, NO_PERM_INT),
    protoSInt(9, 2),
    protoSInt(10, NO_PERM_INT),
    protoString(11, NOT_SET),
    protoString(12, 'Asia/Shanghai,8'),
    protoString(13, 'zh_CN'),
    protoSInt(14, 8),
    protoFloat(16, d.storageGB),
    protoFloat(17, d.storageFreeGB),
    protoFloat(18, d.memoryGB),
    protoFloat(19, d.memoryFreeGB),
    protoFloat(20, Math.fround(d.storageGB * 2)),
    protoFloat(21, Math.fround(d.storageFreeGB * 2)),
    str(22, d.osVersion),
    protoSInt(23, 60),
    protoSInt(24, 10),
    protoSInt(25, d.installMillis),
    protoSInt(26, env.launchMillis + 540),
    protoSInt(27, d.installMillis),
    protoSInt(28, nowMillis),
    protoSInt(29, 1),
    str(30, d.model),
    str(31, d.brand),
    protoString(32, NOT_SET),
    protoString(33, NOT_SET),
    protoString(34, NOT_SET),
    str(35, d.brand),
    protoString(36, NOT_SET),
    protoSInt(38, 3),
    protoSInt(40, env.launchMillis)
  );
};

// --- medusa_v5.go ---

const defaultMedusaEnv = (launchMillis) => ({
  pid: 4321,
  ppid: 1234,
  launchMillis,
  clock18: 766353820,
  clock19: 16,
  clock20: -1072050540,
  channel: 'xiaomi_8662_64',
  unH: 2398682137,
  sts: 27,
  fkd: 1963693275,
  pd: 1442983616,
  lp: '2|520830913092|521433182354|2078052786776|1081701896',
  fl: '0|0|2523408538|2586339478|997724116|0|0|0|0|606600138',
  status: MEDUSA_DEVICE_STATUS,
  device: null,
});

const medusaFlags = (env) => (env.device ? MEDUSA_DEVICE_FLAGS : MEDUSA_EMULATOR_FLAGS);

const newMedusaV5Input = (query, body, ts, bodyMD5Override) => {
  const t = ts >>> 0;
  const querySM3 = sm3Sum(stringToUtf8Bytes(query));
  const bodyMD5 = bodyMD5Override || (body != null ? md5Raw(body) : new Uint8Array(16));
  const digest = f13V5(querySM3, bodyMD5, t);
  if (!digest) return null;
  return { querySM3, bodyMD5, digest, ts: t };
};

const medusaV5Device = (deviceID, env) => {
  let out = concat(protoSInt(1, 1), protoString(3, APP_ID), protoString(4, deviceID));
  for (let tag = 5; tag <= 40; tag++) {
    if (tag === 5 || tag === 6 || (tag >= 11 && tag <= 13) || tag === 15 || tag === 22 || (tag >= 30 && tag <= 37)) {
      out = concat(out, protoString(tag, NOT_SET));
    } else if ((tag >= 7 && tag <= 10) || tag === 14 || (tag >= 23 && tag <= 25) || tag === 27 || tag === 29 || tag === 38) {
      out = concat(out, protoSInt(tag, UNSET_INT));
    } else if (tag >= 16 && tag <= 21) {
      out = concat(out, protoFloat(tag, UNSET_INT));
    } else if (tag === 26 || tag === 28 || tag === 40) {
      out = concat(out, protoSInt(tag, env.launchMillis));
    }
  }
  return out;
};

const medusaV5Env = (ts, deviceID, env, rnd) => {
  const t = ts >>> 0;
  if (env.device) {
    let uptime = t - Math.floor(env.launchMillis / 1000);
    if (uptime < 1) uptime = 1;
    const version = env.device.appVersion || NOT_SET;
    return concat(
      protoSInt(1, uptime),
      protoString(6, MEDUSA_V5_ENV_VERSION),
      protoSInt(7, env.pid),
      protoString(8, env.channel),
      protoBytes(12, medusaV5DeviceBlock(deviceID, env, t * 1000 + (rnd.message % 1000))),
      protoEmpty(13),
      protoString(14, version),
      protoSInt(15, env.ppid),
      protoSInt(18, t + env.clock18),
      protoSInt(19, t + env.clock19),
      protoSInt(20, t + env.clock20)
    );
  }
  return concat(
    protoString(6, MEDUSA_V5_ENV_VERSION),
    protoSInt(7, env.pid),
    protoString(8, env.channel),
    protoBytes(12, medusaV5Device(deviceID, env)),
    protoEmpty(13),
    protoString(14, NOT_SET),
    protoSInt(15, env.ppid),
    protoSInt(18, t + env.clock18),
    protoSInt(19, t + env.clock19),
    protoSInt(20, t + env.clock20)
  );
};

const medusaV5JSON = (env) =>
  `{"cmr":16777216,"cmr2":16777216,"un_h":${env.unH},"vpn":0,"sts":${env.sts},"kd":0,"fkd":${env.fkd},"pd":${env.pd},"lp":${JSON.stringify(env.lp)},"fl":${JSON.stringify(env.fl)},"dyn":"","do":0,"tk":true}`;

const medusaV5Message = (inData, deviceID, env, rnd) => {
  const ts = inData.ts;
  let counters = concat(
    protoSInt(1, MEDUSA_V5_UNSET),
    protoSInt(2, MEDUSA_V5_UNSET),
    protoSInt(3, MEDUSA_V5_UNSET),
    protoSInt(5, MEDUSA_V5_UNSET)
  );
  let appVersion = new Uint8Array(0);
  if (env.device) {
    counters = concat(
      protoSInt(1, nextMedusaCount()),
      protoSInt(2, 5),
      protoSInt(3, MEDUSA_V5_UNSET),
      protoSInt(5, MEDUSA_V5_UNSET)
    );
    appVersion = protoString(7, env.device.appVersion);
  }
  return concat(
    protoBytes(1, PLAYBACK_V5_MAGIC),
    protoSInt(2, MEDUSA_V5_VERSION),
    protoSInt(3, rnd.message),
    protoString(4, APP_ID),
    protoString(5, deviceID),
    protoString(6, PLAYBACK_V5_LICENSE),
    appVersion,
    protoString(8, MEDUSA_V5_SDK_VERSION),
    protoSInt(9, MEDUSA_V5_SDK_CODE),
    protoBytes(10, medusaFlags(env)),
    protoSInt(12, ts),
    protoBytes(13, inData.digest),
    protoBytes(14, inData.querySM3.subarray(0, 6)),
    protoBytes(15, counters),
    protoSInt(17, ts),
    protoString(20, 'none'),
    protoSInt(21, env.status),
    protoBytes(23, medusaV5Env(ts, deviceID, env, rnd)),
    protoString(24, medusaV5JSON(env))
  );
};

const sealMedusaV5 = (message, inData, rnd, flags) => {
  const ts = inData.ts;
  const { hash, seed } = keyHash(PLAYBACK_V5_SIGN_KEY, rnd.key);
  let transformed = concat(flags, xmxor(message, hash));
  transformed = Uint8Array.from(transformed).reverse();
  for (let i = 0; i < transformed.length; i++) transformed[i] ^= seed[(~i) & 3];
  const check = (0x18000001 | ((inData.querySM3[0] & 63) << 14) | ((inData.digest[0] & 63) << 8)) >>> 0;
  const packed = concat(
    Uint8Array.of(MEDUSA_V5_PACKED_HEAD),
    le32(rnd.packed),
    le32(check),
    transformed,
    Uint8Array.from([(rnd.key >>> 16) & 255, (rnd.key >>> 24) & 255])
  );
  const key = md5Raw(PLAYBACK_V5_SIGN_KEY.subarray(0, 16));
  const iv = md5Raw(PLAYBACK_V5_SIGN_KEY.subarray(16));
  const encrypted = encryptPlaybackV5(packed, key, iv, ts);
  const prefix = concat(le32(MEDUSA_V5_VERSION), PLAYBACK_V5_MAGIC);
  for (let i = 0; i < prefix.length; i++) prefix[i] ^= (ts >>> ((i & 3) * 8)) & 255;
  return bytesToBase64(concat(
    prefix,
    Uint8Array.from([rnd.key & 255, (rnd.key >>> 8) & 255, 0, 1]),
    encrypted
  ));
};

const assembleMedusaV5 = (inData, deviceID, env, rnd) =>
  sealMedusaV5(medusaV5Message(inData, deviceID, env, rnd), inData, rnd, medusaFlags(env));

// --- request.go ---

const encodeComponent = (s) => {
  const bytes = stringToUtf8Bytes(String(s));
  const unreserved = "-_.!~*'()";
  let out = '';
  for (const b of bytes) {
    const c = String.fromCharCode(b);
    if ((b >= 65 && b <= 90) || (b >= 97 && b <= 122) || (b >= 48 && b <= 57) || unreserved.includes(c)) {
      out += c;
    } else {
      out += '%' + b.toString(16).toUpperCase().padStart(2, '0');
    }
  }
  return out;
};

const encodeQuery = (pairs) => pairs.map(([k, v]) => `${encodeComponent(k)}=${encodeComponent(v)}`).join('&');

const queryValue = (query, name) => {
  for (const part of query.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    const rawKey = eq < 0 ? part : part.slice(0, eq);
    const rawVal = eq < 0 ? '' : part.slice(eq + 1);
    let key, val;
    try {
      key = decodeURIComponent(rawKey.replace(/\+/g, ' '));
      val = decodeURIComponent(rawVal.replace(/\+/g, ' '));
    } catch {
      return '';
    }
    if (key === name) return val;
  }
  return '';
};

const medusaRandom = (ent) => ({
  message: ent.messageRandom & 0x7fffffff,
  key: ent.random & 0x7fffffff,
  packed: ent.packedRandom & 0x7fffffff,
});

let processEnv = null;
const getProcessMedusaEnv = () => {
  if (processEnv === null) {
    const launchMillis = Date.now();
    const nano = BigInt(launchMillis) * 1000000n + BigInt(Math.floor(Math.random() * 1000000));
    processEnv = defaultMedusaEnv(launchMillis);
    processEnv.pid = 3000 + Number(nano % 25000n);
    processEnv.ppid = 500 + Number((nano / 25000n) % 700n);
  }
  return processEnv;
};

const requestMedusaEnv = (query, deviceID) => {
  const env = { ...getProcessMedusaEnv() };
  env.device = medusaDeviceOf(query, deviceID);
  return env;
};

const drawEntropyFromBytes = (buf, nowMillis) => {
  const le16 = (at) => buf[at] | (buf[at + 1] << 8);
  const le32At = (at) => (buf[at] | (buf[at + 1] << 8) | (buf[at + 2] << 16) | (buf[at + 3] << 24)) >>> 0;
  const n = BigInt(le32At(0)) | (BigInt(le32At(4)) << 32n);
  return {
    envLaunch: 100 + Number(n % 21n),
    envPID: 10001 + (le16(8) % 2000),
    nowSecs: Math.floor(nowMillis / 1000),
    messageRandom: le32At(0),
    random: le32At(4),
    packedRandom: le32At(8),
    gorgonRandom: le16(12),
    heliosRandom: le32At(12),
  };
};

const drawEntropy = (nowMillis) => {
  const buf = new Uint8Array(16);
  for (let i = 0; i < 16; i++) buf[i] = Math.floor(Math.random() * 256);
  return drawEntropyFromBytes(buf, nowMillis);
};

const buildRequest = (pairs, nowMillis, deviceID, body, ent) => {
  const base = Math.trunc(nowMillis);
  const hasBody = body != null;
  let ticket = base;
  let khronos = Math.floor(ticket / 1000) >>> 0;
  let query = '';
  let medusaIn = null;
  const bodyMD5 = hasBody ? md5Raw(body) : new Uint8Array(16);
  // _rticket branch-0 loop: offset < 256, stepping by 1 ms until f13V5 supports the variant.
  for (let offset = 0; offset < 256; offset++) {
    ticket = base + offset;
    khronos = Math.floor(ticket / 1000) >>> 0;
    const withTicket = pairs.slice();
    withTicket.push(['ts', String(khronos)], ['_rticket', String(ticket)]);
    query = encodeQuery(withTicket);
    medusaIn = newMedusaV5Input(query, hasBody ? body : null, khronos, bodyMD5);
    if (medusaIn) break;
  }
  if (!medusaIn) throw new Error('hongguo portable sign: no supported f13V5 branch in 256 ms');
  const env = requestMedusaEnv(query, deviceID);
  const headers = {
    Accept: 'application/json; charset=utf-8,application/x-protobuf',
    'x-xs-from-web': '0',
    'x-ss-req-ticket': String(ticket),
    'x-tt-request-tag': 't=0;n=0',
    'sdk-version': '2',
    'passport-sdk-version': '50561',
    'x-vc-bdturing-sdk-version': '3.7.2.cn',
    'x-khronos': String(khronos),
    'x-ladon': bytesToBase64(be32(khronos)),
    'x-argus': bytesToBase64(le32(khronos)),
    'x-gorgon': xGorgonFlags(query, hasBody ? body : null, hasBody, khronos, ent.gorgonRandom, medusaFlags(env), bodyMD5),
    'x-helios': heliosV5(khronos, ent.heliosRandom),
    'x-medusa': assembleMedusaV5(medusaIn, deviceID, env, medusaRandom(ent)),
    'x-tt-dt': '',
  };
  if (hasBody) {
    headers['Content-Type'] = 'application/json; charset=UTF-8';
    headers['x-ss-stub'] = bytesToHex(bodyMD5).toUpperCase();
  }
  return { query, headers };
};

const normalizeBody = (bodyBytes) => {
  if (bodyBytes == null) return null;
  if (typeof bodyBytes === 'string') return stringToUtf8Bytes(bodyBytes);
  if (bodyBytes instanceof Uint8Array) return bodyBytes;
  if (ArrayBuffer.isView(bodyBytes)) return new Uint8Array(bodyBytes.buffer, bodyBytes.byteOffset, bodyBytes.byteLength);
  if (bodyBytes instanceof ArrayBuffer) return new Uint8Array(bodyBytes);
  return Uint8Array.from(bodyBytes);
};

export function signHongguoPortableRequest(path, pairs, nowMillis, deviceId, versionName, bodyBytes) {
  void path;
  void versionName;
  return buildRequest(pairs, nowMillis, deviceId, normalizeBody(bodyBytes), drawEntropy(nowMillis));
}

// Deterministic entry point used by tests (fixed entropy mirrors Go's Entropy struct).
export function signHongguoPortableRequestWithEntropy(path, pairs, nowMillis, deviceId, versionName, bodyBytes, entropy) {
  void path;
  void versionName;
  return buildRequest(pairs, nowMillis, deviceId, normalizeBody(bodyBytes), entropy || drawEntropy(nowMillis));
}

export const hongguoPortableInternals = {
  concat, xorBytes, u32, rol32, ror32, ror64, reverseBits, zigzag, le32, be32, getIV, sumMD5,
  md5Raw, sm3Sum, sha256Sum, stringToUtf8Bytes, utf8BytesToString, bytesToBase64, base64ToBytes, bytesToHex, hexToBytes,
  sbox: () => base64ToBytes(SBOX_B64),
  playbackV5Sbox: () => PLAYBACK_V5_SBOX,
  newAESV3, aesV3Encrypt, encryptPlaybackV5,
  varint, protoKey, protoBytes, protoString, protoSInt, protoFloat, protoEmpty,
  expandWords, mixRounds, BRANCH0_TT, BRANCH0_INIT,
  f13V5Variant, f13V5Supported, f13V5, f13V5Tail, f13V5HeadMD5, f13V5HeadSHA,
  rc4Gorgon, xGorgonFlags, diffuse, heliosV5, xmxor, keyHash,
  medusaDeviceOf, medusaV5DeviceBlock, defaultMedusaEnv, requestMedusaEnv,
  newMedusaV5Input, medusaV5Message, medusaV5Env, medusaV5Device, medusaV5JSON, sealMedusaV5, assembleMedusaV5,
  encodeComponent, encodeQuery, queryValue, drawEntropyFromBytes, drawEntropy, medusaRandom,
  setMedusaCounter: (value) => { medusaCounter = value; },
  setProcessMedusaEnv: (env) => { processEnv = env; },
};
