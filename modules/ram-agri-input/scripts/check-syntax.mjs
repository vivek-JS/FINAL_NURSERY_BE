import { readdirSync, statSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { execSync } from "child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith(".js") || name.endsWith(".mjs")) out.push(p);
  }
  return out;
}

let failed = false;
for (const f of walk(root)) {
  try {
    execSync(`node --check "${f}"`, { stdio: "pipe" });
  } catch {
    console.error("syntax error:", f);
    failed = true;
  }
}
if (failed) process.exit(1);
console.log("ram-agri-input syntax OK");