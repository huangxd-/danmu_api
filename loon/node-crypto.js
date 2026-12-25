// node:crypto 垫片：构建时替换。仅覆盖仓内实际用到的 createHash('sha256')
// 与 randomUUID。sha256 复用 codec-util 的纯 JS 实现，入参先按 UTF-8 编码
// 转 latin1 字节串，与服务端 createHash('sha256').update(str) 结果一致。
import { sha256 } from '../danmu_api/utils/codec-util.js';

export function createHash(algorithm) {
  if (String(algorithm).toLowerCase() !== 'sha256') {
    throw new Error(`Loon 构建不支持的 hash 算法: ${algorithm}`);
  }
  const chunks = [];
  return {
    update(data) {
      chunks.push(typeof data === 'string' ? data : new TextDecoder().decode(data));
      return this;
    },
    digest(encoding = 'hex') {
      const bytes = new TextEncoder().encode(chunks.join(''));
      let latin1 = '';
      for (let i = 0; i < bytes.length; i += 8192) {
        latin1 += String.fromCharCode(...bytes.subarray(i, i + 8192));
      }
      const hex = sha256(latin1).map(byte => byte.toString(16).padStart(2, '0')).join('');
      if (encoding === 'hex') return hex;
      const out = new Uint8Array(hex.length / 2);
      for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
      return out;
    },
  };
}

export function randomUUID() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export default { createHash, randomUUID };
