// 囧次元 1.0.20（jcy555.com 渠道）寻址验签、bootstrap 版本与设备指纹头

import { createCipheriv, createHash, createHmac, createPublicKey, verify as verifySignature } from 'node:crypto';
import { DONGMANGUO_PAYLOADS } from './dongmanguo-esdk.js';
import { isPublicIpAddress } from './http-shared-ssrf.js';
import { log } from './log-util.js';


export const JCY_ADDRESSING_APP_ID = '2090640174649008128';
export const JCY_APP_ID = '316890437103771648';
export const JCY_SEEDS = Object.freeze([
  'http://101.32.65.111:8080',
  'http://43.162.221.241:8080',
  'http://43.162.187.126:8080',
  'http://42.194.164.97:8080',
]);
export const JCY_PAYLOADS = DONGMANGUO_PAYLOADS;
export const JCY_PAYLOAD_VERSION = '9b538b49';
export const JCY_SIGNING_PUBLIC_KEY = 'tlAeDqChUICsCyAEd7dKa3y3ilvgPUQZD7saJdl/ZMY=';
export const JCY_BASE_PATH = '/api/v1/app/client';
export const JCY_UA = 'okhttp/4.12.0';
export const JCY_APP_VERSION = '1.0.20';
export const JCY_APP_VERSION_CODE = 121;
export const JCY_PACKAGE = 'com.dskiow.cjsq.p1';
export const JCY_CERTIFICATE = 'MIIDRzCCAi+gAwIBAgIEOZfzfDANBgkqhkiG9w0BAQsFADBTMQswCQYDVQQGEwJjbjELMAkGA1UECBMCYnYxCzAJBgNVBAcTAnBrMQ0wCwYDVQQKEwR0amF4MQ0wCwYDVQQLEwR0amF4MQwwCgYDVQQDEwN5enMwIBcNMjQwOTExMDEyODQ3WhgPMjA2MzAxMTAwMTI4NDdaMFMxCzAJBgNVBAYTAmNuMQswCQYDVQQIEwJidjELMAkGA1UEBxMCcGsxDTALBgNVBAoTBHRqYXgxDTALBgNVBAsTBHRqYXgxDDAKBgNVBAMTA3l6czCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBAKbcaD5vhksvYyvUvtLQvvacGv129oQE0dgTwxdfOHQAN1V3lcayud6BM3nY7Nr8YOUAWxS90fp9XhR3izmIXhYvH2ZvhsLaboICdmI1SAR35/rvOlxCeuzo5GEFF1e3ZcjU/BDUc/rgDU1jcoX6X5Kadhy/oo1mxr2fwRmVnU2ttvk5H8tMQjn/g6ReLnhfgyd866kdkyGC3BxMcER6P3dyEKNdqxBQseS8lxkWuPbi4V9hVcX6xAg4OMsxCXhp3BhmM7K2IJo73O1qXbKL3VltUHAMO8Sj6BLU4e+ZAUAChppQlJ2X3Pbdy+q5wFSWukOX7SZMjZonBW64FtKcVKsCAwEAAaMhMB8wHQYDVR0OBBYEFH+FmOVzIiG1d8ynjKIWUhaUo01dMA0GCSqGSIb3DQEBCwUAA4IBAQAg6UheCCOipgyP7gBHxQfI1gpClvXyFZg0MQz62hLnDzW4XQZNm3dw5t/FMb8f3FHT+JQ92GAw1kcu8a+ZyhDITMsalEToc/VUnwt1D7OTGIQsq6YABpxCvGOewZb1U/jxInB0U725CIurNab8Y1aspbZUiohKQ/qjwXmmZph1UMmXX5I4bXtsh0ueZlI3pdKCyH+nX1HhZiz3UtV2U9hljmm0PGvcyTv2S/1Zw2HLJkXS6NS/Or5JsiiIdwJeor3Fns57Ui9ENrLZyert1h8UP24W+AZfOIMTrl1x+OUd5cy5WC7J2VypY6VI+hgy1NsPb8EqTXahznIVqRZ6irhO';

const BOOTSTRAP_VERSION_MASK = Buffer.from('9b538b48', 'hex');
const SBOX = Buffer.from('637c777bf26b6fc53001672bfed7ab76ca82c97dfa5947f0add4a2af9ca472c0b7fd9326363ff7cc34a5e5f171d8311504c723c31896059a071280e2eb27b27509832c1a1b6e5aa0523bd6b329e32f8453d100ed20fcb15b6acbbe394a4c58cfd0efaafb434d338545f9027f503c9fa851a3408f929d38f5bcb6da2110fff3d2cd0c13ec5f974417c4a77e3d645d197360814fdc222a908846eeb814de5e0bdbe0323a0a4906245cc2d3ac629195e479e7c8376d8dd54ea96c56f4ea657aae08ba78252e1ca6b4c6e8dd741f4bbd8b8a703eb5664803f60e613557b986c11d9ee1f8981169d98e949b1e87e9ce5528df8ca1890dbfe6426841992d0fb054bb16', 'hex');
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const FP_FLAGS = 16;

export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  if (typeof value === 'bigint') return value.toString();
  return JSON.stringify(value);
}

export function assembleJcyBootstrapVersion(payloadVersionHex = JCY_PAYLOAD_VERSION) {
  return Buffer.from(payloadVersionHex, 'hex').map((byte, index) => byte ^ BOOTSTRAP_VERSION_MASK[index]).readUInt32BE();
}

export function verifyJcyAddressing(data, {
  signingPublicKey = JCY_SIGNING_PUBLIC_KEY,
  addressingAppId = JCY_ADDRESSING_APP_ID,
} = {}) {
  if (!data || typeof data !== 'object' || data.signed !== true
    || String(data.app_id) !== String(addressingAppId) || typeof data.signature !== 'string') {
    throw new Error('[jcy] 寻址签名无效');
  }
  const unsigned = Object.fromEntries(Object.entries(data).filter(([key]) => !['signature', 'signed', 'key_id'].includes(key)));
  try {
    const rawKey = Buffer.from(signingPublicKey, 'base64');
    const signature = Buffer.from(data.signature, 'base64');
    if (rawKey.length !== 32 || signature.length !== 64) throw new Error('invalid signing input');
    const key = createPublicKey({
      format: 'der',
      type: 'spki',
      key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), rawKey]),
    });
    if (!verifySignature(null, Buffer.from(canonicalJson(unsigned)), key, signature)) throw new Error('invalid signature');
  } catch {
    throw new Error('[jcy] 寻址签名校验失败');
  }
  const candidates = Array.isArray(data.endpoints?.polyvision) ? data.endpoints.polyvision : [];
  const endpoints = candidates
    .filter(item => item && typeof item === 'object' && ['https', 'http'].includes(item.protocol))
    .sort((left, right) => Number(right.protocol === 'https') - Number(left.protocol === 'https')
      || Number(left.priority || 0) - Number(right.priority || 0));
  const bases = [];
  for (const endpoint of endpoints) {
    const host = endpoint.host || endpoint.ip;
    const port = Number(endpoint.port);
    if (typeof host !== 'string' || !/^[a-zA-Z0-9.:[\]_-]+$/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) continue;
    const bareHost = host.replace(/^\[|\]$/g, '');
    if (bareHost.includes(':') || /^\d+$/.test(bareHost) || /^(\d{1,3}\.)+\d{1,3}$/.test(bareHost)) {
      if (!isPublicIpAddress(bareHost)) {
        log('warn', `[jcy] 寻址节点 ${bareHost}:${port} 为内网/回环地址，已跳过`);
        continue;
      }
    } else {
      const lowerHost = bareHost.toLowerCase().replace(/\.$/, '');
      if (!lowerHost.includes('.') || lowerHost.endsWith('.localhost') || lowerHost.endsWith('.local')
        || lowerHost.endsWith('.internal') || lowerHost.endsWith('.svc')) {
        log('warn', `[jcy] 寻址节点 ${bareHost}:${port} 为本地服务域名，已跳过`);
        continue;
      }
    }
    try {
      const origin = new URL(`${endpoint.protocol}://${host}:${port}`).origin;
      if (origin.startsWith('http://')) {
        log('warn', `[jcy] 寻址节点 ${origin} 为明文 http，仅作兜底并校验隐写配置完整性`);
      }
      if (!bases.includes(origin)) bases.push(origin);
    } catch {
      /* 节点地址非法时跳过 */
    }
  }
  if (!bases.length) throw new Error('[jcy] 寻址未返回可用节点');
  return {
    bases: bases.slice(0, 4),
    ttl: Math.max(60, Math.min(3600, Number(data.ttl) || 600)),
  };
}

function transpose(input) {
  const result = Buffer.alloc(input.length);
  for (let offset = 0; offset < input.length; offset += 16) {
    for (let row = 0; row < 4; row += 1) {
      for (let column = 0; column < 4; column += 1) {
        result[offset + row * 4 + column] = input[offset + row + column * 4];
      }
    }
  }
  return result;
}

function streamXor(input, key) {
  const state = Buffer.from(SBOX);
  const result = Buffer.alloc(input.length);
  let j = 0;
  for (let i = 0; i < 256; i += 1) {
    j = (j + state[i] + key[i % key.length]) & 255;
    [state[i], state[j]] = [state[j], state[i]];
    state[j] ^= 102;
  }
  let i = 0;
  j = 0;
  for (let n = 0; n < input.length; n += 1) {
    i = (i + 1) & 255;
    j = (j + state[i]) & 255;
    [state[i], state[j]] = [state[j], state[i]];
    result[n] = input[n] ^ state[(state[i] + state[j]) & 255] ^ ((n + 52) & 255);
  }
  return result;
}

export function validateJcyBootstrap(config) {
  const table = config?.mbase64Table?.tableStr;
  const hmacSecret = config?.fpAlgo?.hmacSecret;
  if (!config || typeof config !== 'object'
    || typeof config.masterSecret !== 'string' || !config.masterSecret
    || typeof config.signSecret !== 'string' || !config.signSecret
    || !/^\d+$/.test(String(config.keyVersion ?? ''))
    || !/^\d+$/.test(String(config.fpAlgo?.version ?? ''))
    || typeof hmacSecret !== 'string' || !/^[a-fA-F0-9]{64}$/.test(hmacSecret)
    || typeof table !== 'string' || !/^[\x21-\x7e]{64}$/.test(table)
    || table.includes('=') || new Set(table).size !== 64) {
    throw new Error('[jcy] bootstrap 配置无效');
  }
  return config;
}

export function maesEncrypt(input, key) {
  if (key.length < 16) throw new Error('[jcy] MAES 密钥长度无效');
  const aesKey = key.subarray(0, 16);
  const iv = key.subarray(16, 32);
  const data = Buffer.from(input);
  const padding = 16 - (data.length % 16);
  const padded = Buffer.concat([data, Buffer.alloc(padding, padding)]);
  const cipher = createCipheriv('aes-128-cbc', aesKey, transpose(iv));
  cipher.setAutoPadding(false);
  const encrypted = transpose(Buffer.concat([cipher.update(transpose(padded)), cipher.final()]));
  return streamXor(encrypted, aesKey);
}

export function jcyFingerprintHeaders(config, deviceId, timestamp, certificate = JCY_CERTIFICATE) {
  const table = config?.mbase64Table?.tableStr;
  const hmacSecret = config?.fpAlgo?.hmacSecret;
  const fpVersion = config?.fpAlgo?.version;
  if (typeof table !== 'string' || typeof hmacSecret !== 'string' || !/^[a-fA-F0-9]{64}$/.test(hmacSecret)) {
    throw new Error('[jcy] bootstrap 指纹配置无效');
  }
  const marker = bit => String.fromCharCode(FP_FLAGS & (1 << bit) ? 8288 : 8203);
  const context = {
    fp: deviceId,
    dn: 'Pixel 8',
    dm: 'Pixel 8',
    os: 'Android',
    osv: '15',
    av: JCY_APP_VERSION,
    avc: JCY_APP_VERSION_CODE,
    pkg: JCY_PACKAGE,
    asig: createHash('sha256').update(Buffer.from(certificate, 'base64')).digest('hex'),
    hv: '',
    pt: 'Android',
    dt: 1,
    sw: 1080,
    sh: 2400,
    lang: 'zh-CN',
    tz: 'Asia/Shanghai',
    net: 'wifi',
    ts: timestamp,
    bi: `${[7, 6, 5, 4].map(marker).join('')}${JCY_APP_VERSION}-${JCY_APP_VERSION_CODE}${[3, 2, 1, 0].map(marker).join('')}`,
    acert: certificate,
  };
  const key = Buffer.from(hmacSecret, 'hex');
  const ciphertext = maesEncrypt(Buffer.from(JSON.stringify(context)), key);
  const fingerprint = [...ciphertext.toString('base64')]
    .map(char => (char === '=' ? char : table[BASE64_ALPHABET.indexOf(char)]))
    .join('');
  return {
    'X-Device-Id': deviceId,
    'X-Device-Fingerprint': fingerprint,
    'X-FP-Sign': createHmac('sha256', key).update(fingerprint).digest('hex'),
    'X-FP-Algo': String(fpVersion),
  };
}
