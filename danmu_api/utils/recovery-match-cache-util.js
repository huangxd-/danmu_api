export function createRecoveryMatchCache({ now = Date.now, limit = 500 } = {}) {
  const stores = new WeakMap();
  const keyFor = ticket => JSON.stringify([ticket.request.title, ticket.request.season, ticket.request.episode, ticket.request.year ?? null, ticket.preferredPlatform || null]);
  const catalogSnapshot = ticket => [...ticket.searchCache].filter(([key]) =>
    key === ticket.request.title || key.startsWith(`${ticket.request.title}_S`))
    .map(([key, entry]) => ({ key, entry, timestamp: entry.timestamp }));
  const unchanged = (ticket, snapshot) => {
    const current = catalogSnapshot(ticket);
    return current.length === snapshot.length && snapshot.every(row => {
      const entry = ticket.searchCache.get(row.key);
      return entry === row.entry && entry?.timestamp === row.timestamp;
    });
  };
  const validTicket = (ticket, options) => {
    const current = options.current(ticket);
    return current && current.store === ticket.store && current.searchCache === ticket.searchCache && current.signature === ticket.signature
      && options.generation() === ticket.generation;
  };
  return {
    ticket(input) {
      let store = stores.get(input.searchCache);
      if (!store || store.signature !== input.signature || store.generation !== input.generation) {
        store = { signature: input.signature, generation: input.generation, entries: new Map() };
        stores.set(input.searchCache, store);
      }
      return { ...input, store };
    },
    capture(ticket) {
      return { ...ticket, catalogs: catalogSnapshot(ticket) };
    },
    read(ticket, options) {
      const key = keyFor(ticket);
      const cached = ticket.store.entries.get(key);
      if (!cached) return null;
      const ttl = options.ttlMs();
      if (!(ttl > 0) || !validTicket(ticket, options) || now() - cached.timestamp >= ttl
          || !unchanged(ticket, cached.catalogs)
          || cached.catalogs.some(row => now() - row.timestamp >= ttl)
          || options.isFavorite(`${ticket.request.title}_S${cached.attempt.recoverySeason}`)
          || !options.isPlayable(cached.attempt)) {
        ticket.store.entries.delete(key);
        return null;
      }
      return structuredClone(cached.attempt);
    },
    write(ticket, attempt, options) {
      if (!attempt.recoveryAvailable || !(options.ttlMs() > 0) || !validTicket(ticket, options)
          || options.isFavorite(`${ticket.request.title}_S${attempt.recoverySeason}`) || !options.isPlayable(attempt)) return;
      const catalogs = ticket.catalogs;
      if (!catalogs?.length || !unchanged(ticket, catalogs)) return;
      const { recoveryData, ...result } = attempt;
      for (const [key, cached] of ticket.store.entries) {
        if (now() - cached.timestamp >= options.ttlMs()) ticket.store.entries.delete(key);
      }
      ticket.store.entries.set(keyFor(ticket), { timestamp: now(), catalogs, attempt: structuredClone(result) });
      while (ticket.store.entries.size > limit) ticket.store.entries.delete(ticket.store.entries.keys().next().value);
    }
  };
}
