import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv } from 'node:crypto';
import {
  LANERC_API_KEY,
  LANERC_DOH_KEY,
  createLanercHealthPath,
  createLanercSignedPath,
  decodeLanercResponse,
  decryptLanercDohText,
  decryptLanercPayload,
  normalizeLanercHost,
  restoreLanercAlphabet
} from '../../utils/lanerc-util.js';
import { md5 } from '../../utils/codec-util.js';

function encryptBase64(plain, key) {
  const cipher = createCipheriv('aes-256-ecb', Buffer.from(key, 'utf8'), null);
  return Buffer.concat([cipher.update(Buffer.from(plain, 'utf8')), cipher.final()]).toString('base64');
}

// 标准 Base64 -> Lanerc 置换后的 Base64
function encodeLanercAlphabet(value) {
  return value.replace(/[159+/]/g, char => ({
    '1': '5',
    '5': '9',
    '9': '1',
    '+': '/',
    '/': '-'
  })[char]);
}

test('Lanerc 字母表恢复保持逐条替换语义', () => {
  assert.equal(restoreLanercAlphabet('1a5b9c/-'), '9a1b5c+/');
});

test('Lanerc 加密响应可解密为 JSON', () => {
  const payload = { search_vods: [{ id: 2302, vod_name: '葬送的芙莉莲' }] };
  const encrypted = encodeLanercAlphabet(encryptBase64(JSON.stringify(payload), LANERC_API_KEY));
  assert.deepEqual(decryptLanercPayload(encrypted), payload);
  assert.deepEqual(decodeLanercResponse({ code: 201, data: encrypted }), payload);
  assert.deepEqual(decodeLanercResponse(payload), payload);
});

test('Lanerc DoH TXT 使用标准 Base64 解密', () => {
  const encrypted = encryptBase64('https://api777.jngaoke.cn/', LANERC_DOH_KEY);
  assert.equal(decryptLanercDohText(`"${encrypted}"`), 'https://api777.jngaoke.cn/');
});

test('Lanerc 签名包含秒级时间、随机串和接口路径', () => {
  const path = createLanercSignedPath('app/vod/search?keyword=test', {
    now: 1700000000000,
    nonce: 'abc123'
  });
  const signature = md5('/app/vod/search?keyword=test@1700000000@abc123@4x2g5efd84fb46a9');
  assert.equal(path, `app/vod/search?keyword=test&sign=1700000000-abc123-${signature}`);
  assert.equal(createLanercHealthPath(1700000000000),
    `app/health?sign=${md5('/app/health@1700000000@4x2g5efd84fb46a9')}`);
});

test('Lanerc 节点地址规范化', () => {
  assert.equal(normalizeLanercHost('api.example.com'), 'https://api.example.com/');
  assert.equal(normalizeLanercHost('https://api.example.com'), 'https://api.example.com/');
  assert.equal(normalizeLanercHost("'https://api.example.com/'"), 'https://api.example.com/');
});
