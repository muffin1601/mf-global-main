#!/usr/bin/env node
// Runs an existing project script against MUMBAI by mapping the *_MUMBAI variables onto the standard names for that
// child process only (nothing is written to disk, your shell and .env are untouched).
//   node --env-file=.env scripts/supabase-migration/with-mumbai-env.mjs -- npx tsx scripts/provision-storage.ts --verify
// The existing write guard (scripts/lib/safe-write-target.ts) still applies: --apply style commands additionally
// need ALLOW_PRODUCTION_WRITE=I_HAVE_WRITTEN_APPROVAL, which this wrapper never sets for you.
import { spawn } from "node:child_process";
import { need } from "./lib.mjs";

const cmd = process.argv.slice(process.argv.indexOf("--") + 1);
if (process.argv.indexOf("--") === -1 || !cmd.length) { console.error("usage: with-mumbai-env.mjs -- <command> [args]"); process.exit(2); }
const map = {
  NEXT_PUBLIC_SUPABASE_URL: "NEXT_PUBLIC_SUPABASE_URL_MUMBAI",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY_MUMBAI",
  SUPABASE_SECRET_KEY: "SUPABASE_SECRET_KEY_MUMBAI",
  DATABASE_URL: "DATABASE_URL_MUMBAI",
  DIRECT_URL: "SUPABASE_DB_URL_MUMBAI",
};
const env = { ...process.env };
for (const [target, from] of Object.entries(map)) env[target] = need(from);
env.SUPABASE_ACTIVE_PROJECT = "tokyo"; // scripts read the plain names directly; keep the app resolver neutral
const child = spawn(cmd[0], cmd.slice(1), { env, stdio: "inherit", shell: process.platform === "win32" });
child.on("exit", (code) => process.exit(code ?? 1));
