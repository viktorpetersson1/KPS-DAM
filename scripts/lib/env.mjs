/**
 * Minimal .env loader for the root CLI scripts (dotenv-free by design —
 * see docs/PLAN.md local-first setup). Reads `<repo>/.env` (KEY=VALUE lines,
 * `#` comments, optional surrounding quotes) and copies values into
 * process.env WITHOUT overriding anything already set in the shell — so
 * `DATABASE_URL=... npm run seed` still wins over the file.
 *
 * Canonical variables (see .env.example at the repo root):
 *   DATABASE_URL   postgres://kpsdam:kpsdam@localhost:5433/kpsdam
 *   STORAGE_ROOT   ./data/storage  (relative → resolved against process.cwd())
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Absolute repo root, derived from this file's location (never hardcoded). */
export const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);

/** Parse .env text into a plain object. Tolerates CRLF, comments, blanks. */
export function parseEnv(text) {
  const out = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

/**
 * Load `<repo>/.env` into process.env (existing shell values win).
 * Missing file is fine — scripts then rely on shell env / defaults.
 */
export function loadEnv({ file = path.join(REPO_ROOT, ".env") } = {}) {
  if (!fs.existsSync(file)) return {};
  const parsed = parseEnv(fs.readFileSync(file, "utf8"));
  for (const [key, value] of Object.entries(parsed)) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
  return parsed;
}
