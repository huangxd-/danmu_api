export function toLogSourceName(sourceKey) {
  return { '360': '360kan', imgo: 'mango' }[sourceKey] || sourceKey;
}

export function extractPageTitle(html, fallback) {
  const titleMatch = html.match(/<title[^>]*>(.*?)<\/title>/i);
  if (!titleMatch?.[1]) return fallback;
  return titleMatch[1]
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

export function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
  });
}

export function xmlResponse(data, status = 200) {
  if (typeof data !== 'string' || !data.trim().startsWith('<?xml')) {
    throw new Error('Expected data to be an XML string starting with <?xml');
  }
  return new Response(data, {
    status,
    headers: { 'Content-Type': 'application/xml', 'Access-Control-Allow-Origin': '*' }
  });
}

export function binResponse(data, filename = 'data.bin', status = 200) {
  return new Response(data, {
    status,
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Access-Control-Allow-Origin': '*'
    }
  });
}

export function buildQueryString(params, encode = true) {
  const encodeFn = encode ? encodeURIComponent : value => value;
  let queryString = '';
  for (const key in params) {
    if (params.hasOwnProperty(key)) {
      if (queryString.length > 0) queryString += '&';
      queryString += encodeFn(key) + '=' + encodeFn(params[key]);
    }
  }
  return queryString;
}

export function sortedQueryString(params = {}) {
  const normalized = {};
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === 'boolean') normalized[key] = value ? 'true' : 'false';
    else if (value == null) normalized[key] = '';
    else normalized[key] = String(value);
  }
  const keys = [];
  for (const key in normalized) {
    if (Object.prototype.hasOwnProperty.call(normalized, key)) keys.push(key);
  }
  keys.sort();
  return keys.map(key => `${encodeURIComponent(key)}=${encodeURIComponent(normalized[key])}`).join('&');
}

export function updateQueryString(url, params) {
  let baseUrl = url;
  let queryString = '';
  const hashIndex = url.indexOf('#');
  let hash = '';
  if (hashIndex !== -1) {
    baseUrl = url.substring(0, hashIndex);
    hash = url.substring(hashIndex);
  }
  const queryIndex = baseUrl.indexOf('?');
  if (queryIndex !== -1) {
    queryString = baseUrl.substring(queryIndex + 1);
    baseUrl = baseUrl.substring(0, queryIndex);
  }
  const queryParams = {};
  if (queryString) {
    for (const pair of queryString.split('&')) {
      if (pair) {
        const [key, value = ''] = pair.split('=').map(decodeURIComponent);
        queryParams[key] = value;
      }
    }
  }
  for (const key in params) {
    if (Object.prototype.hasOwnProperty.call(params, key)) queryParams[key] = params[key];
  }
  const newQuery = [];
  for (const key in queryParams) {
    if (Object.prototype.hasOwnProperty.call(queryParams, key)) {
      newQuery.push(`${encodeURIComponent(key)}=${encodeURIComponent(queryParams[key])}`);
    }
  }
  return baseUrl + (newQuery.length ? '?' + newQuery.join('&') : '') + hash;
}

export function getPathname(url) {
  let pathnameStart = url.indexOf('//') + 2;
  if (pathnameStart === 1) pathnameStart = 0;
  const pathStart = url.indexOf('/', pathnameStart);
  if (pathStart === -1) return '/';
  const queryStart = url.indexOf('?', pathStart);
  const hashStart = url.indexOf('#', pathStart);
  const pathEnd = queryStart !== -1 ? queryStart : (hashStart !== -1 ? hashStart : url.length);
  return url.substring(pathStart, pathEnd) || '/';
}
