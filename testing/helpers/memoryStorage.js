// The Durable Object storage API's get / put / delete / list, in memory.
export const memoryStorage = () => {
  const map = new Map();
  return {
    map,
    async get(key) { return map.get(key); },
    async put(key, value) {
      if (typeof key === 'object') for (const [k, v] of Object.entries(key)) map.set(k, v);
      else map.set(key, value);
    },
    async delete(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) map.delete(key);
    },
    async list({ prefix = '' } = {}) {
      return new Map([...map].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b)));
    },
  };
};
