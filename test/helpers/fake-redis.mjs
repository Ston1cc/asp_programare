// Redis in memorie, doar comenzile folosite de src/userStore.js. Inlocuieste pachetul `redis`
// in teste (vezi webhook-env.mjs), ca testele sa mearga fara server si fara node_modules.
export const store = new Map();
/** cheie -> TTL in secunde (lipsa = fara expirare). Doar inregistrat; nimic nu expira singur. */
export const ttls = new Map();
/** Toti clientii creati, ca un test sa poata simula o conexiune moarta (`isOpen = false`). */
export const clients = [];

export function createClient() {
  const client = {
    isOpen: true,
    on: () => client,
    connect: async () => client,
    get: async (key) => {
      if (!client.isOpen) throw new Error('The client is closed');
      return store.get(key) ?? null;
    },
    set: async (key, value, options = {}) => {
      if (options.NX && store.has(key)) return null;
      if (options.XX && !store.has(key)) return null;
      store.set(key, value);
      if (options.EX) ttls.set(key, options.EX);
      else if (!options.KEEPTTL) ttls.delete(key);
      return 'OK';
    },
    del: async (keys) => [keys].flat().filter((k) => store.delete(k)).length,
    incr: async (key) => {
      const next = Number(store.get(key) ?? 0) + 1;
      store.set(key, String(next));
      return next;
    },
    expire: async () => true,
    async *scanIterator({ MATCH }) {
      const prefix = MATCH.replace(/\*$/, '');
      yield [...store.keys()].filter((k) => k.startsWith(prefix));
    },
  };
  clients.push(client);
  return client;
}
