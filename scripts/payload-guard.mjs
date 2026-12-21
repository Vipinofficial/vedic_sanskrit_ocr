#!/usr/bin/env node
// payload-guard: refuses code that carries the injected-loader payload seen in the
// December 2026 force-push incident (PolinRider campaign).
//
// No dependencies and no network access, on purpose: hook code runs on every commit,
// so it has to stay small enough to read in one sitting.
//
//   node scripts/payload-guard.mjs --staged         files staged for commit (pre-commit)
//   node scripts/payload-guard.mjs --pre-push       commits being pushed (git feeds refs on stdin)
//   node scripts/payload-guard.mjs --range A B      commits in A..B (CI)
//   node scripts/payload-guard.mjs --all            every tracked file at HEAD (CI)
//
// Exit code 1 when anything is found.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

// Marker strings are split so this file does not match itself.
const MARKERS = [
  ["global", ".o="].join(""),
  ["_$", "jsoPow"].join(""),
  ["_$", "jsoIter"].join(""),
  ["5-14", "62-du"].join(""),
  ["5-16", "30-du"].join(""),
];
const PADDED_CODE = /\S {100,}\S/; // code pushed off-screen behind a long run of spaces
const EVAL_ATOB = /eval\s*\(.{0,200}atob\s*\(/;
const AUTO_TASK = /"runOn"\s*:\s*"folderOpen"/;
const CODE_FILE = /\.(c|m)?(j|t)sx?$|\.(vue|svelte|py|sh)$/;
const SKIP = [
  /(^|\/)node_modules\//,
  /(^|\/)payload-guard\.mjs$/,
  /(^|\/)integrity-scan\.yml$/,
  /scan-integrity/,
  /source-?integrity/i,
  /worm-grep/,
  /devfrogs-incident\//,
];
const MAX_BYTES = 5 * 1024 * 1024;
const ZERO = /^0+$/;

const git = (...args) =>
  execFileSync("git", args, { maxBuffer: 256 * 1024 * 1024 });
const gitText = (...args) => git(...args).toString("utf8");

const findings = [];

function check(where, path, buf) {
  if (SKIP.some((re) => re.test(path))) return;
  if (buf.length > MAX_BYTES || buf.includes(0)) return;
  const text = buf.toString("utf8");
  if (/(^|\/)\.vscode\/tasks\.json$/.test(path) && AUTO_TASK.test(text)) {
    findings.push(`${where}${path}: VS Code task set to run when the folder opens`);
  }
  const code = CODE_FILE.test(path);
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const marker = MARKERS.find((m) => line.includes(m));
    if (marker) findings.push(`${where}${path}:${i + 1}: payload marker "${marker}"`);
    else if (code && line.length > 120 && PADDED_CODE.test(line))
      findings.push(`${where}${path}:${i + 1}: code hidden after a long run of spaces`);
    else if (EVAL_ATOB.test(line))
      findings.push(`${where}${path}:${i + 1}: eval of base64-decoded text`);
  }
}

function scanCommit(sha) {
  const files = gitText("diff-tree", "--no-commit-id", "--name-only", "-r", "-z",
    "--diff-filter=ACMR", "--root", sha).split("\0").filter(Boolean);
  for (const f of files) check(`${sha.slice(0, 7)} `, f, git("show", `${sha}:${f}`));
}

function scanRange(base, head) {
  const args = base && !ZERO.test(base)
    ? ["rev-list", "--max-count=1000", `${base}..${head}`]
    : ["rev-list", "--max-count=1", head];
  for (const sha of gitText(...args).split("\n").filter(Boolean)) scanCommit(sha);
}

const mode = process.argv[2];
if (mode === "--staged") {
  const files = gitText("diff", "--cached", "--name-only", "-z", "--diff-filter=ACMR")
    .split("\0").filter(Boolean);
  for (const f of files) check("", f, git("show", `:${f}`));
} else if (mode === "--all") {
  for (const f of gitText("ls-files", "-z").split("\0").filter(Boolean)) {
    let buf;
    try { buf = readFileSync(f); } catch { continue; }
    check("", f, buf);
  }
} else if (mode === "--range") {
  scanRange(process.argv[3], process.argv[4]);
} else if (mode === "--pre-push") {
  const input = readFileSync(0, "utf8");
  for (const line of input.split("\n").filter(Boolean)) {
    const [, localSha, , remoteSha] = line.split(" ");
    if (ZERO.test(localSha)) continue; // branch deletion
    if (!ZERO.test(remoteSha)) {
      try { git("cat-file", "-e", `${remoteSha}^{commit}`); scanRange(remoteSha, localSha); continue; }
      catch { /* remote tip not known locally: fall through */ }
    }
    const fresh = gitText("rev-list", "--max-count=1000", localSha, "--not", "--remotes")
      .split("\n").filter(Boolean);
    for (const sha of fresh) scanCommit(sha);
  }
} else {
  console.error("usage: payload-guard.mjs --staged | --pre-push | --range <base> <head> | --all");
  process.exit(2);
}

if (findings.length) {
  console.error("payload-guard: refused. Possible injected code:");
  for (const f of findings.slice(0, 50)) console.error(`  ${f}`);
  if (findings.length > 50) console.error(`  ...and ${findings.length - 50} more`);
  console.error("If this is a false alarm, tell the team before bypassing it.");
  process.exit(1);
}
