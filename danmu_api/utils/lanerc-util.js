import { aesEcbDecrypt, base64ToBytes, md5, stringToUtf8Bytes, utf8BytesToString } from './codec-util.js';

// =====================
// Lanerc 接口工具
// =====================

export const LANERC_API_KEY = '8f81c2519e3b661834219e7142000093';
export const LANERC_DOH_KEY = '2dd30ebfb8ed481a3317036eaf7ed3da';
export const LANERC_SIGN_SECRET = '4x2g5efd84fb46a9';

export const LANERC_DOH_NAMES = [
  'dohx.lanerc.moe',
  'doh.lanercdns1.cc',
  'doh.uminadns2.cc'
];

export const LANERC_DOH_RESOLVERS = [
  'https://doh.pub/',
  'https://dns.alidns.com/',
  'https://doh.360.cn/',
  'https://1.12.12.12/',
  'https://223.5.5.5/',
  'https://dns.google/'
];

export const LANERC_FALLBACK_HOSTS = [
  'https://api777.jngaoke.cn/',
  'https://lol.jngaoke.cn/',
  'https://server.jngaoke.cn/',
  'https://v3.yyghk.com/'
];

/**
 * Lanerc 的响应密文使用置换后的 Base64 字母表。
 * 站点实现是逐条 replace，替换顺序会影响最终结果，不能直接做字符映射表。
 */
export function restoreLanercAlphabet(value) {
  return String(value || '')
    .replace(/1/g, '!')
    .replace(/5/g, '@')
    .replace(/9/g, '#')
    .replace(/\//g, '*')
    .replace(/-/g, '&')
    .replace(/!/g, '9')
    .replace(/@/g, '1')
    .replace(/#/g, '5')
    .replace(/\*/g, '+')
    .replace(/&/g, '/');
}

function unpadPkcs7(bytes) {
  if (!bytes || bytes.length === 0) {
    throw new Error('Lanerc 密文为空');
  }
  const padding = bytes[bytes.length - 1];
  if (padding < 1 || padding > 16 || padding > bytes.length) {
    throw new Error('Lanerc PKCS#7 填充无效');
  }
  for (let i = bytes.length - padding; i < bytes.length; i++) {
    if (bytes[i] !== padding) {
      throw new Error('Lanerc PKCS#7 填充无效');
    }
  }
  return bytes.subarray(0, bytes.length - padding);
}

function decryptLanercBase64(value, key) {
  let cipher = String(value || '').replace(/\s+/g, '');
  while (cipher.length % 4 !== 0) cipher += '=';
  const decrypted = aesEcbDecrypt(base64ToBytes(cipher), stringToUtf8Bytes(key));
  return utf8BytesToString(unpadPkcs7(decrypted));
}

/**
 * 解密 app/vod/*、app/v2/vod/* 等接口返回的加密数据。
 * @returns {Object|null} 解密后的 JSON；失败时返回 null
 */
export function decryptLanercPayload(value, key = LANERC_API_KEY) {
  try {
    const cipher = restoreLanercAlphabet(String(value || '').replace(/\s+/g, ''));
    const plain = decryptLanercBase64(cipher, key);
    return JSON.parse(plain);
  } catch {
    return null;
  }
}

/**
 * DNS TXT 中的 API 地址使用标准 Base64 + AES-256-ECB，不做字母表置换。
 */
export function decryptLanercDohText(value, key = LANERC_DOH_KEY) {
  try {
    const clean = String(value || '')
      .replace(/^['"]+|['"]+$/g, '')
      .replace(/"\s+"/g, '')
      .replace(/[^A-Za-z0-9+/=]/g, '');
    return clean ? decryptLanercBase64(clean, key) : '';
  } catch {
    return '';
  }
}

/**
 * 兼容明文响应和 code=201 加密响应。
 */
export function decodeLanercResponse(value) {
  let response = value;
  if (typeof response === 'string') {
    try {
      response = JSON.parse(response);
    } catch {
      return null;
    }
  }
  if (!response || typeof response !== 'object' || Array.isArray(response)) {
    return response;
  }
  if (Number(response.code) === 201 && typeof response.data === 'string') {
    return decryptLanercPayload(response.data);
  }
  return response;
}

/**
 * 去掉接口常见的多层 { data: ... } 包装。
 */
export function unwrapLanercData(value) {
  let current = value;
  for (let i = 0; i < 4; i++) {
    if (!current || typeof current !== 'object' || Array.isArray(current) || !('data' in current)) {
      break;
    }
    current = current.data;
  }
  return current;
}

function createLanercNonce() {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let nonce = '';
  for (let i = 0; i < 6; i++) {
    nonce += alphabet.charAt(Math.floor(Math.random() * alphabet.length));
  }
  return nonce;
}

export function createLanercSignedPath(path, { now = Date.now(), nonce = createLanercNonce() } = {}) {
  const clean = String(path || '').replace(/^\/+/, '');
  const seconds = Math.floor(Number(now) / 1000);
  const signature = md5(`/${clean}@${seconds}@${nonce}@${LANERC_SIGN_SECRET}`).toLowerCase();
  return `${clean}${clean.includes('?') ? '&' : '?'}sign=${seconds}-${nonce}-${signature}`;
}

export function createLanercHealthPath(now = Date.now()) {
  const seconds = Math.floor(Number(now) / 1000);
  return `app/health?sign=${md5(`/app/health@${seconds}@${LANERC_SIGN_SECRET}`)}`;
}

export function normalizeLanercHost(value) {
  let host = String(value || '').trim().replace(/^['"]+|['"]+$/g, '');
  if (!host) return '';
  if (!/^https?:\/\//i.test(host)) host = `https://${host.replace(/^\/+/, '')}`;
  return host.endsWith('/') ? host : `${host}/`;
}

export function lanercColorToDecimal(value) {
  const text = String(value ?? '').trim();
  if (/^#?[0-9a-fA-F]{8}$/.test(text)) {
    return parseInt(text.replace('#', '').slice(2), 16);
  }
  if (/^#?[0-9a-fA-F]{6}$/.test(text)) {
    return parseInt(text.replace('#', ''), 16);
  }
  const numeric = Number(text);
  return Number.isFinite(numeric) ? Math.max(0, Math.min(0xFFFFFF, Math.floor(numeric))) : 0xFFFFFF;
}

