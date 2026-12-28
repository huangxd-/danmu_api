export function normalizeAiProvider(value) {
  return String(value ?? '').trim().toLowerCase() || 'openai';
}

/** Coalesce verification per configuration and ignore stale completions. */
export function createAiVerifier({ verify, onStatus, onError = () => {}, now = Date.now, retryIntervalMs = 5 * 60 * 1000 }) {
  let configurationKey = '';
  let generation = 0;
  let pending = null;
  let valid = false;
  let retryAt = 0;

  return function schedule(config) {
    const key = JSON.stringify([config.provider, config.baseURL, config.model, config.apiKey]);
    if (key !== configurationKey) {
      configurationKey = key;
      generation++;
      pending = null;
      valid = false;
      retryAt = 0;
      onStatus(false);
    }
    if (!config.baseURL || !config.model || !config.apiKey) return null;
    if (pending) return pending;
    if (valid || now() < retryAt) return null;
    const attempt = generation;
    pending = Promise.resolve().then(() => verify(config)).then(result => {
      if (attempt !== generation) return;
      valid = result.ok === true;
      onStatus(valid);
      if (!valid) {
        retryAt = now() + retryIntervalMs;
        onError(result.error || 'AI verification failed');
      }
    }).catch(error => {
      if (attempt !== generation) return;
      onStatus(false);
      retryAt = now() + retryIntervalMs;
      onError(error.message);
    }).finally(() => {
      if (attempt === generation) pending = null;
    });
    return pending;
  };
}
