export function alignSourcesLite(results, referenceIndex) {
  if (!Array.isArray(results) || results.length === 0) return { results, estimates: [] };
  const ref = results[referenceIndex];
  if (!Array.isArray(ref) || !ref.length) return { results, estimates: [] };
  const textOf = (c) => String(c?.m ?? '').replace(/[\s,.!?，。！？]/g, '').toLowerCase();
  const timeOf = (c) => {
    if (Number.isFinite(Number(c?.t))) return Number(c.t);
    const parsed = parseFloat(String(c?.p ?? '').split(',')[0]);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  const refMap = new Map();
  for (const c of ref) {
    const t = textOf(c);
    if (t && (!refMap.has(t) || timeOf(c) < refMap.get(t))) refMap.set(t, timeOf(c));
  }
  const estimates = [];
  const out = results.map((list, idx) => {
    if (idx === referenceIndex || !Array.isArray(list) || !list.length) {
      estimates.push({ batchIndex: idx, applied: false });
      return list;
    }
    const votes = new Map();
    let matches = 0;
    for (const c of list) {
      const t = textOf(c);
      if (!t || !refMap.has(t)) continue;
      matches++;
      const off = Math.round(timeOf(c) - refMap.get(t));
      votes.set(off, (votes.get(off) || 0) + 1);
    }
    let best = 0, max = 0;
    for (const [off, count] of votes) if (count > max) { best = off; max = count; }
    const applied = matches > 0 && Math.abs(best) >= 1000
      && max / Math.min(ref.length, list.length) >= 0.05 && max / matches >= 0.15;
    estimates.push({ batchIndex: idx, estimatedOffsetMs: best * 1000, applied });
    if (!applied) return list;
    return list.map(c => {
      const time = Math.max(0, timeOf(c) - best);
      const next = { ...c, t: time };
      if (typeof next.p === 'string') next.p = next.p.replace(/^[^,]+(?=,)/, time.toFixed(2));
      if (typeof next.progress === 'number') next.progress = Math.round(time * 1000);
      return next;
    });
  });
  return { results: out, estimates };
}

export function processCommentsLite(comments, envs, context = {}) {
  if (!Array.isArray(comments) || comments.length === 0) return { comments, report: null };
  const rules = String(envs.blockedWords ?? '').replace(/，/g, ',').split(',')
    .map(s => s.trim()).filter(Boolean)
    .map(s => {
      const m = /^\/(.*)\/([a-z]*)$/.exec(s);
      if (m) { try { return new RegExp(m[1], m[2].replace(/[gy]/g, '')); } catch {} }
      return { test: v => String(v).toLowerCase().includes(s.toLowerCase()), toString: () => s };
    });
  let kept = comments.filter(c => !rules.some(r => r.test(String(c.m ?? ''))));
  const removed = comments.length - kept.length;
  const grouped = group(kept, Number(envs.groupMinute ?? 0), new Set(kept.map(readSourceTag)).size > 1);
  let out = badge(grouped, envs);
  out = limit(out, Number(envs.danmuLimit ?? 0));
  if (envs.convertTopBottomToScroll || envs.convertColor === 'white' || envs.convertColor === 'color') {
    out = out.map(c => {
      const p = String(c.p ?? '').split(',');
      let mode = Number(p[1]); let color = Number(p[2]);
      if (envs.convertTopBottomToScroll && (mode === 4 || mode === 5)) mode = 1;
      if (envs.convertColor === 'white') color = 16777215;
      if (envs.convertColor === 'color' && color === 16777215 && c.color_v2 === undefined) {
        const pool = String(envs.colorPool ?? '').split(',').map(Number).filter(n => Number.isFinite(n));
        color = pool.length ? pool[Math.floor(Math.random() * pool.length)] : 16777215;
      }
      return { ...c, p: [p[0], mode, color, ...p.slice(3)].join(',') };
    });
  }
  return { comments: out, report: { filteredCount: removed, groupedCount: Math.max(0, kept.length - grouped.length), sampledDropped: Math.max(0, grouped.length - out.length), blacklistHits: rules.map(r => ({ pattern: r.toString(), hitCount: 0 })) } };
}

function timeOf(c) {
  if (Number.isFinite(Number(c?.t))) return Number(c.t);
  const parsed = parseFloat(String(c?.p ?? '').split(',')[0]);
  return Number.isFinite(parsed) ? parsed : 0;
}
function readSourceTag(c) {
  return String(c?.p ?? '').split(',')[3]?.replace(/^\[|\]$/g, '') ?? '';
}
function group(comments, groupMinute, isMultiSource) {
  const sorted = comments.map(c => ({ ...c, t: timeOf(c) })).sort((a, b) => a.t - b.t);
  if (groupMinute <= 0 && !isMultiSource) return sorted;
  const buckets = new Map();
  for (const c of sorted) {
    const key = groupMinute > 0 ? Math.floor(c.t / (groupMinute * 60)) : Math.round(c.t * 100 / 10);
    const text = String(c.m ?? '').split(' X')[0].trim();
    const id = key + '|' + text;
    const prev = buckets.get(id);
    if (!prev) { buckets.set(id, { ...c, sources: new Set([readSourceTag(c)]), count: 1, likeSum: Number(c.like) || 0 }); continue; }
    prev.count += 1;
    prev.likeSum += Number(c.like) || 0;
    prev.sources.add(readSourceTag(c));
    prev.t = Math.min(prev.t, c.t);
  }
  return Array.from(buckets.values()).map(g => {
    const parts = String(g.p ?? '').split(',');
    const sources = Array.from(g.sources).filter(Boolean);
    const tags = sources.length ? '[' + sources.join('＆') + ']' : parts[3];
    const display = Math.max(1, Math.round(g.count / Math.max(1, sources.length)));
    const suffix = display > 1 ? '\u200Ax\u200A' + display : '';
    return { ...g, p: [parts[0], parts[1], parts[2], tags].join(','), m: String(g.m ?? '').split(' X')[0].trim() + suffix, like: g.likeSum };
  }).sort((a, b) => a.t - b.t);
}
function badge(comments, envs) {
  if (envs.likeSwitch === false) return comments;
  return comments.map(c => {
    const like = Number(c.like);
    if (!Number.isFinite(like) || like < 5) return c;
    const tag = readSourceTag(c);
    const hot = ['hanjutv', 'sohu', 'bilibili1', 'migu'].includes(tag) || tag.includes('韩小圈') || tag.includes('极速版') ? 100 : 1000;
    const num = like >= 10000 ? (like / 10000).toFixed(1) + 'w' : like >= 1000 ? (like / 1000).toFixed(1) + 'k' : String(like);
    const { like: _ignored, ...rest } = c;
    return { ...rest, m: c.m + '\u200A' + (like >= hot ? '🔥' : '️♡') + num };
  });
}
function limit(comments, k) {
  if (!Number.isFinite(k) || k <= 0 || comments.length <= k * 1000) return comments;
  const step = comments.length / (k * 1000);
  const out = [];
  for (let i = 0; i < k * 1000; i++) out.push(comments[Math.floor(i * step)]);
  return out;
}
