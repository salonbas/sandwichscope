// Minimal .env loader (zero dependencies). Existing environment variables win.
import { readFileSync } from 'node:fs';

export function parseEnv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2].trim();
    const quoted = v.match(/^"([^"]*)"|^'([^']*)'/);
    if (quoted) v = quoted[1] ?? quoted[2];
    else v = v.replace(/\s+#.*$/, '');
    out[m[1]] = v;
  }
  return out;
}

export function loadEnv(path = '.env', env = process.env) {
  let text;
  try { text = readFileSync(path, 'utf8'); } catch { return {}; }
  const parsed = parseEnv(text);
  for (const [k, v] of Object.entries(parsed)) {
    if (env[k] === undefined) env[k] = v;
  }
  return parsed;
}
