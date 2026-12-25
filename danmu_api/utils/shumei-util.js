// 数美设备指纹（Shumei SDK 3.16.1）boxId 生成与进程级缓存。
// 囧次元等使用数美风控的源共享该工具，避免每个源各自抓取设备指纹。

import { httpPost } from './http-util.js';
import { log } from './log-util.js';

const SHUMEI_DEVICEPROFILE_URL = 'https://fp-it.fengkongcloud.com/deviceprofile/v4';
const SHUMEI_DEVICEPROFILE_UA = 'Dalvik/2.1.0 (Linux; U; Android 16; sdk_gphone64_x86_64 Build/BP22.250325.006)';
const SHUMEI_DEVICEPROFILE_TEMPLATE = {
  "organization": "vHWhwSSPW15hIJdyVyHf",
  "os": "android",
  "appId": "default",
  "encode": 2,
  "compress": 3,
  "data": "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",
  "tn": "FqzrFxnQLfarYlkWe4VtNlJZMshW7wBR7MIJtgSXhaUVP7IU8G3t0t+b2zUIPPWe4p7ONeJxEWqp/ONnpSQGJXZiaoDR6393pgN+vonY/U5lBPXC198RuLbyJ9aW8OFQasjDF/MRcIUmIKGm5kc5Y6okqPhD1hcinP+Zr3wWqfAtrRUuo/+gJ4JaFGVPjv+42rx22RmyxxHs0v2XVatRTAPj9beN0OH6HWvM2MQP6ayEoWtiW+ExLjk9bsPZVe0U4uXons6Bg6/aPKblgRvOSR1sOkypNBTkExzkyaytAT/SGj7bmAqe1kT2QORWA142oHaHfU/gk1EPPuVqmgEGcA==",
  "ep": "ca40aFsNs/DHaeoEvJeCr0ipaxABpixnigpY3WwiQ8OIQmX6+IckreEh2vJzD4z6IEOwUhcbMxQsJtR4aJ9tSWmYLMSWa2lCT4qUhM7FHHAS0hcmsV4zCDidiKeqyJa7wrww8NDxw4SwkHRr1RIe/MAp0qKlTLZS+4SOy64QY0ksi+TG4Qww+CCR+6vFodSWICR3odBxJj+pIwmrEk5RdDByF7hWR+1urYOlNzzikvJ6Dzytcmo+7qA0nVM5Og0KEfARAOCLQMBCoYoMeeOqSOVKxlSySBXzS8MI3a4mVeSHSXSUA1k9yp6yyQYmitx2hDv5uukehOocEEF58pkSmg==",
  "msgId": "unknown"
};

let cachedBoxId = '';
let boxIdPromise = null;
let boxIdGeneration = 0;

export function resetShumeiBoxIdCache() {
  cachedBoxId = '';
  boxIdPromise = null;
  boxIdGeneration += 1;
}

export async function getShumeiBoxId({ forceRefresh = false } = {}) {
  if (!forceRefresh && cachedBoxId) return cachedBoxId;
  if (!forceRefresh && boxIdPromise) return await boxIdPromise;
  const gen = ++boxIdGeneration;
  let current;
  current = (async () => {
    const msgId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const res = await httpPost(SHUMEI_DEVICEPROFILE_URL, JSON.stringify({ ...SHUMEI_DEVICEPROFILE_TEMPLATE, msgId }), {
      headers: { 'Content-Type': 'application/octet-stream', 'User-Agent': SHUMEI_DEVICEPROFILE_UA },
      timeout: 15000,
      retries: 0,
    });
    const payload = typeof res?.data === 'string' ? JSON.parse(res.data) : res.data;
    if (Number(payload?.code) !== 1100 || !payload?.detail?.deviceId) {
      throw new Error(`[shumei] deviceprofile 返回异常 code=${payload?.code}`);
    }
    if (gen === boxIdGeneration) cachedBoxId = `B${payload.detail.deviceId}`;
    log('info', '[shumei] 已生成新的设备指纹 boxId');
    return cachedBoxId;
  })().finally(() => { if (boxIdPromise === current) boxIdPromise = null; });
  boxIdPromise = current;
  return await current;
}
