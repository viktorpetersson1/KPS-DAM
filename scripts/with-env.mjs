/**
 * Run any command with `<repo>/.env` loaded into its environment — the
 * dotenv-free glue for root npm scripts (PLAN local-first: DATABASE_URL etc.
 * live in .env, which is gitignored; shell-set variables still win).
 *
 * Usage:  node scripts/with-env.mjs <command> [args...]
 * e.g.    node scripts/with-env.mjs npm run db:migrate -w @kps-dam/core
 */

import { spawn } from "node:child_process";
import { loadEnv } from "./lib/env.mjs";

loadEnv();

const argv = process.argv.slice(2);
if (argv.length === 0) {
  console.error("usage: node scripts/with-env.mjs <command> [args...]");
  process.exit(2);
}

/** Quote an argument for the shell only when it needs it (spaces/quotes). */
function quoteArg(arg) {
  if (arg === "" || /[\s"']/.test(arg)) {
    return `"${arg.replaceAll('"', '\\"')}"`;
  }
  return arg;
}

// A single command string + shell:true works identically on cmd.exe and sh,
// and avoids Node's DEP0190 (args array combined with shell:true).
const command = argv.map(quoteArg).join(" ");
const child = spawn(command, { stdio: "inherit", shell: true });

child.on("exit", (code, signal) => {
  if (signal) {
    console.error(`with-env: child killed by ${signal}`);
    process.exit(1);
  }
  process.exit(code ?? 1);
});
child.on("error", (err) => {
  console.error(`with-env: failed to start "${command}": ${err.message}`);
  process.exit(1);
});
