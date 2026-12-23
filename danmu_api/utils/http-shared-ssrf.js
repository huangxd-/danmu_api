// =====================
// SSRF 防护：用户提供的弹幕地址仅允许公网 http(s) 目标
// 纯函数、无外部依赖，Node 与 Forward（iOS Widget）构建共用同一实现
// =====================

function ipv4ToInt(ip) {
  if (!ip || typeof ip !== 'string') return null;
  const parts = ip.trim().split('.');
  if (parts.length !== 4 || parts.some(p => p === '' || !/^\d+$/.test(p))) return null;
  const octets = parts.map(Number);
  if (octets.some(o => o > 255)) return null;
  return (((octets[0] << 24) >>> 0) + (octets[1] << 16) + (octets[2] << 8) + octets[3]) >>> 0;
}

function ipv6ToBytes(ip) {
  if (!ip || typeof ip !== 'string' || !ip.includes(':')) return null;
  const normalized = ip.trim().replace(/^\[|\]$/g, '').split('%')[0];
  if (!normalized) return null;
  const segments = normalized.split('::');
  if (segments.length > 2) return null;

  let leftParts = segments[0] ? segments[0].split(':') : [];
  let rightParts = segments[1] ? segments[1].split(':') : [];

  const expandIpv4Tail = (parts) => {
    if (parts.length === 0) return parts;
    const last = parts[parts.length - 1];
    if (!last.includes('.')) return parts;
    const v4 = ipv4ToInt(last);
    if (v4 === null) return null;
    return [...parts.slice(0, -1), ((v4 >>> 16) & 0xffff).toString(16), (v4 & 0xffff).toString(16)];
  };

  if (segments.length === 1) {
    leftParts = expandIpv4Tail(leftParts);
    if (!leftParts || leftParts.length !== 8) return null;
  } else {
    if (rightParts.length > 0) {
      rightParts = expandIpv4Tail(rightParts);
      if (!rightParts) return null;
    } else if (leftParts.length > 0 && leftParts[leftParts.length - 1].includes('.')) {
      return null;
    }
    const total = leftParts.length + rightParts.length;
    if (total > 8) return null;
    rightParts = new Array(8 - total).fill('0').concat(rightParts);
  }

  const parts = leftParts.concat(rightParts);
  if (parts.length !== 8) return null;
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 8; i++) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(parts[i])) return null;
    const val = parseInt(parts[i], 16);
    bytes[i * 2] = (val >> 8) & 0xff;
    bytes[i * 2 + 1] = val & 0xff;
  }
  return bytes;
}

function extractMappedIpv4Int(bytes) {
  for (let i = 0; i < 10; i++) {
    if (bytes[i] !== 0) return null;
  }
  if (bytes[10] !== 0xff || bytes[11] !== 0xff) return null;
  return (((bytes[12] << 24) >>> 0) + (bytes[13] << 16) + (bytes[14] << 8) + bytes[15]) >>> 0;
}

export function parseIpCidrRule(entry) {
  if (!entry || typeof entry !== 'string') return null;
  const trimmed = entry.trim();
  if (!trimmed) return null;
  const slashIndex = trimmed.indexOf('/');
  const hasPrefix = slashIndex !== -1;
  const rawIp = (hasPrefix ? trimmed.slice(0, slashIndex) : trimmed).trim().replace(/^\[|\]$/g, '');
  const rawPrefix = hasPrefix ? trimmed.slice(slashIndex + 1).trim() : null;
  if (hasPrefix && !/^\d+$/.test(rawPrefix)) return null;

  const v4 = ipv4ToInt(rawIp);
  if (v4 !== null) {
    const prefix = hasPrefix ? Number(rawPrefix) : 32;
    if (prefix < 0 || prefix > 32) return null;
    return { ip: rawIp, prefix, family: 4 };
  }
  const v6 = ipv6ToBytes(rawIp);
  if (v6 !== null) {
    const prefix = hasPrefix ? Number(rawPrefix) : 128;
    if (prefix < 0 || prefix > 128) return null;
    return { ip: rawIp, prefix, family: 6 };
  }
  return null;
}

export function parseIpCidrList(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return { rules: [], disableDefault: false, invalid: [] };
  if (/^(none|off)$/i.test(trimmed)) return { rules: [], disableDefault: true, invalid: [] };
  const rules = [];
  const invalid = [];
  for (const entry of trimmed.split(/[\n,;]+/).map(s => s.trim()).filter(Boolean)) {
    const parsed = parseIpCidrRule(entry);
    if (parsed) rules.push(parsed);
    else invalid.push(entry);
  }
  return { rules, disableDefault: false, invalid };
}

export function isIpInCidr(address, cidrIp, prefix) {
  const host = String(address || '').trim().replace(/^\[|\]$/g, '');
  if (!host) return false;
  const cidrV4 = ipv4ToInt(cidrIp);
  if (cidrV4 !== null) {
    if (prefix < 0 || prefix > 32) return false;
    let targetV4 = ipv4ToInt(host);
    if (targetV4 === null && host.includes(':')) {
      const v6 = ipv6ToBytes(host);
      if (v6) targetV4 = extractMappedIpv4Int(v6);
    }
    if (targetV4 === null) return false;
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return ((targetV4 & mask) >>> 0) === ((cidrV4 & mask) >>> 0);
  }
  const cidrV6 = ipv6ToBytes(cidrIp);
  const targetV6 = ipv6ToBytes(host);
  if (!cidrV6 || !targetV6 || prefix < 0 || prefix > 128) return false;
  const fullBytes = Math.floor(prefix / 8);
  const remainingBits = prefix % 8;
  for (let i = 0; i < fullBytes; i++) {
    if (targetV6[i] !== cidrV6[i]) return false;
  }
  if (remainingBits > 0) {
    const mask = (0xff << (8 - remainingBits)) & 0xff;
    return (targetV6[fullBytes] & mask) === (cidrV6[fullBytes] & mask);
  }
  return true;
}

export function matchesAnyCidrRule(address, rules) {
  if (!Array.isArray(rules) || rules.length === 0) return false;
  return rules.some(rule => rule && isIpInCidr(address, rule.ip, rule.prefix));
}

// 常见透明代理 FakeIP 默认网段：RFC 2544 (198.18.0.0/15)、Sing-box/Mihomo IPv6 (fc00::/18、fdfe:dcba:9876::/64)
export const DEFAULT_FAKEIP_CIDR_STRINGS = Object.freeze([
  '198.18.0.0/15',
  'fc00::/18',
  'fdfe:dcba:9876::/64',
]);

export const DEFAULT_FAKEIP_CIDR_RULES = Object.freeze(
  DEFAULT_FAKEIP_CIDR_STRINGS.map(parseIpCidrRule)
);

export function isFakeIpAddress(address) {
  return matchesAnyCidrRule(address, DEFAULT_FAKEIP_CIDR_RULES);
}

const MANAGED_CLOUD_PLATFORMS = new Set([
  'vercel',
  'netlify',
  'edgeone',
  'cloudflare',
  'huggingface',
]);

const SERVERLESS_PLATFORMS = new Set([
  'vercel',
  'netlify',
  'edgeone',
  'cloudflare',
]);

function hasTruthyEnv(env, keys) {
  if (!env) return false;
  return keys.some(key => {
    const val = env[key];
    if (val === undefined || val === null) return false;
    const text = String(val).trim().toLowerCase();
    return text !== '' && text !== 'false' && text !== '0';
  });
}

export function detectRuntimePlatformProfile({ deployPlatform = '', env = null } = {}) {
  const normalizedDeploy = String(deployPlatform || '').trim().toLowerCase();
  const runtimeEnv = env ?? (typeof process !== 'undefined' && process.env ? process.env : {});
  const isForwardWidget = globalThis.__FORWARD_WIDGET__ === true;
  const isNodeRuntime = !isForwardWidget && typeof process !== 'undefined' && Boolean(process.versions?.node);

  let platform = normalizedDeploy;
  let isServerless = SERVERLESS_PLATFORMS.has(normalizedDeploy);
  let isManagedCloud = MANAGED_CLOUD_PLATFORMS.has(normalizedDeploy);

  if (hasTruthyEnv(runtimeEnv, ['VERCEL', 'VERCEL_ENV', 'VERCEL_URL', 'VERCEL_REGION', 'NOW_REGION'])) {
    platform = 'vercel';
    isServerless = true;
    isManagedCloud = true;
  } else if (
    (hasTruthyEnv(runtimeEnv, ['NETLIFY']) && !hasTruthyEnv(runtimeEnv, ['NETLIFY_LOCAL']))
    || hasTruthyEnv(runtimeEnv, ['NETLIFY_SITE_ID'])
  ) {
    platform = 'netlify';
    isServerless = true;
    isManagedCloud = true;
  } else if (hasTruthyEnv(runtimeEnv, ['EDGEONE', 'EO_REGION', 'SCF_RUNTIME', 'TENCENTCLOUD_RUNENV'])) {
    platform = 'edgeone';
    isServerless = true;
    isManagedCloud = true;
  } else if (hasTruthyEnv(runtimeEnv, ['CF_PAGES', 'CF_WORKER']) || (!isNodeRuntime && !isForwardWidget)) {
    platform = platform || 'cloudflare';
    isServerless = true;
    isManagedCloud = true;
  } else if (hasTruthyEnv(runtimeEnv, ['SPACE_ID', 'SPACE_HOST'])) {
    platform = 'huggingface';
    isManagedCloud = true;
  } else if (
    hasTruthyEnv(runtimeEnv, ['AWS_LAMBDA_FUNCTION_NAME'])
    || /^AWS_Lambda_|^AWS_ECS_FARGATE/i.test(String(runtimeEnv.AWS_EXECUTION_ENV || ''))
  ) {
    platform = 'aws-lambda';
    isServerless = true;
    isManagedCloud = true;
  } else if (hasTruthyEnv(runtimeEnv, ['K_SERVICE', 'CLOUD_RUN_JOB', 'FUNCTION_TARGET'])) {
    platform = 'cloud-run';
    isServerless = true;
    isManagedCloud = true;
  } else if (hasTruthyEnv(runtimeEnv, ['FUNCTIONS_WORKER_RUNTIME', 'CONTAINER_APP_NAME'])) {
    platform = 'azure-functions';
    isServerless = true;
    isManagedCloud = true;
  } else if (hasTruthyEnv(runtimeEnv, ['DENO_DEPLOYMENT_ID'])) {
    platform = 'deno-deploy';
    isServerless = true;
    isManagedCloud = true;
  } else if (hasTruthyEnv(runtimeEnv, ['RENDER', 'FLY_APP_NAME', 'RAILWAY_ENVIRONMENT', 'RAILWAY_PROJECT_ID', 'ZEABUR', 'KOYEB_APP_NAME'])) {
    platform = 'paas';
    isManagedCloud = true;
  } else if (!platform) {
    platform = isNodeRuntime ? 'node' : 'unknown';
  }

  return {
    platform,
    isServerless,
    isManagedCloud,
    supportsLoopbackProxy: isNodeRuntime && !isServerless,
    allowDefaultFakeIpDns: isNodeRuntime && !isManagedCloud,
    ephemeralContainer: isServerless,
  };
}

export function resolveSsrfPolicy({
  mode = 'auto',
  allowCidrsRaw = '',
  allowCidrsParsed = null,
  deployPlatform = '',
  env = null,
} = {}) {
  const normalizedMode = String(mode || '').trim().toLowerCase();
  const effectiveConfigMode = ['auto', 'strict', 'host-only'].includes(normalizedMode) ? normalizedMode : 'auto';
  const profile = detectRuntimePlatformProfile({ deployPlatform, env });
  const parsed = allowCidrsParsed || parseIpCidrList(allowCidrsRaw);

  if (effectiveConfigMode === 'host-only') {
    return {
      mode: 'host-only',
      checkDns: false,
      allowCidrs: parsed.rules,
      defaultFakeIpEnabled: false,
      profile,
    };
  }

  if (effectiveConfigMode === 'strict') {
    return {
      mode: 'strict',
      checkDns: true,
      allowCidrs: parsed.rules,
      defaultFakeIpEnabled: false,
      profile,
    };
  }

  const defaultFakeIpEnabled = profile.allowDefaultFakeIpDns && !parsed.disableDefault;
  const allowCidrs = defaultFakeIpEnabled
    ? [...DEFAULT_FAKEIP_CIDR_RULES, ...parsed.rules]
    : parsed.rules;

  return {
    mode: 'auto',
    checkDns: true,
    allowCidrs,
    defaultFakeIpEnabled,
    profile,
  };
}

// 判断主机是否落在私有/保留 IPv4 网段（点分十进制；段数或取值不符的一律按内网处理）
function isPrivateIPv4(host) {
  const parts = host.split('.');
  if (parts.length !== 4 || parts.some(p => p === '' || !/^\d+$/.test(p))) return true;
  const octets = parts.map(Number);
  if (octets.some(o => o > 255)) return true;
  const [a, b, c] = octets;
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19))
    || (a === 192 && b === 0 && (c === 0 || c === 2))
    || a >= 224;
}

// 判断主机是否属于 IP 字面量形态（IPv6、点分 IPv4 或纯数字 IPv4 写法）
export function isIpLiteralHost(host) {
  const normalized = String(host || '').replace(/^\[|\]$/g, '');
  return normalized.includes(':') || /^\d+$/.test(normalized) || /^(\d{1,3}\.)+\d{1,3}$/.test(normalized);
}

// 判断 IP 字面量是否可路由到公网（IPv4 按保留网段表，IPv6 仅放行 2000::/3 全球单播）
export function isPublicIpAddress(address) {
  const host = String(address || '').replace(/^\[|\]$/g, '');
  if (!host) return false;
  if (host.includes(':')) {
    if (!/^[0-9a-f:]+$/i.test(host)) return false;
    const first = host.split(':')[0];
    if (!/^[0-9a-f]{1,4}$/i.test(first)) return false;
    const value = parseInt(first, 16);
    return value >= 0x2000 && value < 0x4000;
  }
  if (/^\d+$/.test(host)) return false;
  if (/^(\d{1,3}\.)+\d{1,3}$/.test(host)) return !isPrivateIPv4(host);
  return false;
}

// 按 WHATWG URL 解析 http(s) 地址（与 fetch 使用同一解析规则：`http:host`、反斜杠等写法归一后判断）
function parseHttpUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl).trim());
  } catch {
    return null;
  }
  return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : null;
}

// 片段/地址是否可按 http(s) 访问（用于判断合并串片段与分段地址是否需要公网校验）
export function isHttpUrl(rawUrl) {
  return parseHttpUrl(rawUrl) !== null;
}

// 用户输入的弹幕链接是否指向公网 http(s) 主机；解析失败、协议不符或主机缺失同样拒绝
export function isPublicHttpUrl(rawUrl) {
  const parsed = parseHttpUrl(rawUrl);
  if (!parsed) return false;
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!host) return false;
  // IPv6 与点分/纯数字 IP 字面量按保留网段与 2000::/3 规则判断
  if (isIpLiteralHost(host)) {
    return isPublicIpAddress(host);
  }
  // 环回与本地解析域名族固定拦截，避免依赖本机 hosts 指向内网；
  // 域名尾部的根点（FQDN 绝对写法）在 DNS 中等价于无点，先剥离再判断；
  // 无点主机名（intranet/redis/metadata 等）依赖本机 hosts 或搜索域解析，不属于公网主机；
  // .svc 是集群内部服务域名后缀
  const lowerHost = host.toLowerCase().replace(/\.$/, '');
  if (!lowerHost.includes('.')) return false;
  return !lowerHost.endsWith('.localhost') && !lowerHost.endsWith('.local')
    && !lowerHost.endsWith('.internal') && !lowerHost.endsWith('.svc');
}
