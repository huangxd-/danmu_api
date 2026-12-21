import { isIpInCidr } from './ip-util.js';

// =====================
// SSRF 防护：用户提供的弹幕地址仅允许公网 http(s) 目标
// 纯函数、无外部依赖，Node 与 Forward（iOS Widget）构建共用同一实现
// =====================

// 内置 fake-ip 虚拟地址池（透明代理 DNS 返回虚拟地址，连接固定到该地址后由本机 TUN 按域名转发）：
// IPv4 198.18.0.0/15 为 RFC 2544 基准测试保留段（Clash/mihomo 默认 198.18.0.1/16、sing-box 默认 198.18.0.0/15、Surge 198.18.0.0/15）；
// IPv6 fc00::/18（sing-box 默认 inet6_range）、fdfe:dcba:9876::/48（mihomo fake-ip-range6 文档示例）、fd00:6152::/32（Surge IPv6 fake-IP）
const RFC2544_IPV4_CIDR = { ip: '198.18.0.0', prefix: 15 };
const BUILTIN_FAKE_IP_CIDRS = [
  RFC2544_IPV4_CIDR,
  { ip: 'fc00::', prefix: 18 },
  { ip: 'fdfe:dcba:9876::', prefix: 48 },
  { ip: 'fd00:6152::', prefix: 32 },
];

// 判断主机是否落在私有/保留 IPv4 网段（点分十进制；段数或取值不符的一律按内网处理）
function isPrivateIPv4(host) {
  const parts = host.split('.');
  if (parts.length !== 4 || parts.some(p => p === '' || !/^\d+$/.test(p))) return true;
  const octets = parts.map(Number);
  if (octets.some(o => o > 255)) return true;
  const [a, b, c] = octets;
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || isIpInCidr(host, RFC2544_IPV4_CIDR.ip, RFC2544_IPV4_CIDR.prefix)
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

// 判断解析地址是否属于本地透明代理的 fake-ip 虚拟地址池（内置池与 SSRF_FAKE_IP_RANGES 扩展网段）
export function isFakeIpAddress(address, extraRanges = []) {
  const host = String(address || '').replace(/^\[|\]$/g, '').trim();
  if (!host) return false;
  if (BUILTIN_FAKE_IP_CIDRS.some(range => isIpInCidr(host, range.ip, range.prefix))) return true;
  return Array.isArray(extraRanges)
    && extraRanges.some(range => range && isIpInCidr(host, range.ip, range.prefix));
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
