import { AsyncLocalStorage } from 'node:async_hooks';

const observationContext = new AsyncLocalStorage();

export function recordProbeFailure() {
  const observation = observationContext.getStore();
  if (observation) observation.failed++;
}

export function recordProbeIncomplete() {
  const observation = observationContext.getStore();
  if (observation) observation.incomplete++;
}

export async function observeProbeHttp(operation) {
  const observation = observationContext.getStore();
  if (!observation) return operation();
  try {
    const result = await operation();
    if (result && result.status >= 200 && result.status < 300) observation.completed++;
    else observation.failed++;
    return result;
  } catch (error) {
    observation.failed++;
    throw error;
  }
}

export async function probeCommentResponse(operation) {
  const observation = { completed: 0, failed: 0, incomplete: 0 };
  return observationContext.run(observation, async () => {
    try {
      const response = await operation();
      const body = await response.json();
      if (!response.ok || !Array.isArray(body.comments)) return 'unknown';
      if (body.comments.length) return 'available';
      return observation.completed > 0 && observation.failed === 0 && observation.incomplete === 0
        ? 'empty' : 'unknown';
    } catch {
      return 'unknown';
    }
  });
}

export async function probeRecoveryCandidates(candidates, probe, { now = Date.now, limit = 3, budgetMs = 10000 } = {}) {
  const started = now();
  const outcomes = new Map();
  const diagnostics = [];
  let attempts = 0;
  let unknown = null;
  for (const candidate of candidates) {
    const key = candidate.resEpisode.url || String(candidate.resEpisode.episodeId);
    let status = outcomes.get(key);
    if (!status) {
      if (attempts >= limit || now() - started >= budgetMs) status = 'unknown';
      else {
        attempts++;
        try { status = await probe(candidate); } catch { status = 'unknown'; }
        if (!['available', 'empty', 'unknown'].includes(status)) status = 'unknown';
      }
      outcomes.set(key, status);
    }
    diagnostics.push({ animeId: candidate.resAnime.animeId, episodeId: candidate.resEpisode.episodeId, status });
    if (status === 'available') return { selected: candidate, diagnostics };
    if (status === 'unknown' && !unknown) unknown = candidate;
  }
  return { selected: unknown, diagnostics };
}
