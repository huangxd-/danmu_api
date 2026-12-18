// =====================
// SSRF 防护：用户提供的弹幕地址仅允许公网 http(s) 目标
// 纯函数、无外部依赖，Node 与 Forward（iOS Widget）构建共用同一实现
// =====================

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

// 用户输入的弹幕链接是否指向公网 http(s) 主机；解析失败、协议不符或主机缺失同样拒绝
export function isPublicHttpUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl).trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!host) return false;
  // IPv6 仅放行 2000::/3 公网全球单播；环回、链路本地、ULA 等其余前缀保守拒绝
  if (host.includes(':')) {
    if (!/^[0-9a-f:]+$/i.test(host)) return false;
    const first = host.split(':')[0];
    if (!/^[0-9a-f]{1,4}$/i.test(first)) return false;
    const value = parseInt(first, 16);
    return value >= 0x2000 && value < 0x4000;
  }
  // 纯数字主机（十进制整数等非标准写法）拒绝；点分十进制按网段判断
  if (/^\d+$/.test(host)) return false;
  if (/^(\d{1,3}\.)+\d{1,3}$/.test(host)) return !isPrivateIPv4(host);
  // 环回与本地解析域名族固定拦截，避免依赖本机 hosts 指向内网；
  // 域名尾部的根点（FQDN 绝对写法）在 DNS 中等价于无点，先剥离再判断
  const lowerHost = host.toLowerCase().replace(/\.$/, '');
  return lowerHost !== 'localhost' && !lowerHost.endsWith('.localhost')
    && !lowerHost.endsWith('.local') && !lowerHost.endsWith('.internal');
}
