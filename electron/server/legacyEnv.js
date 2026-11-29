// Settings were named APPBLIPS_* before the AI Code Zero rename. An old name
// still works when its AICODEZERO_* counterpart isn't set, so existing .env
// files and Docker setups keep running. Mutates and returns `env`.
const LEGACY_PREFIX = 'APPBLIPS_';
const PREFIX = 'AICODEZERO_';

export function withLegacyEnv(env) {
  for (const name of Object.keys(env)) {
    if (!name.startsWith(LEGACY_PREFIX)) continue;
    const current = PREFIX + name.slice(LEGACY_PREFIX.length);
    if (env[current] === undefined) env[current] = env[name];
  }
  return env;
}
