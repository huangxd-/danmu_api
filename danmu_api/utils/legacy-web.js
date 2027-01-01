export async function loadLegacyWeb() {
  try {
    return await import('node-fetch');
  } catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    throw new Error('This runtime needs the optional node-fetch dependency; install optional dependencies or use Node.js LTS.', { cause: error });
  }
}

export async function fetchWeb(input, init) {
  if (typeof globalThis.fetch === 'function') return globalThis.fetch(input, init);
  return (await loadLegacyWeb()).default(input, init);
}
