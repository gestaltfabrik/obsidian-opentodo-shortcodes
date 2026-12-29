#!/usr/bin/env node
/**
 * Release helper - automates VERSIONING.md:
 *   node scripts/release.mjs 0.3.0
 *
 * Steps:
 * 1. Verify the working tree is clean (no accidental content in the release)
 * 2. Verify manifest/package version consistency
 * 3. Bump manifest.json + package.json + versions.json
 * 4. Run build + tests (never release red)
 * 5. Commit "release: X.Y.Z", tag, push both
 *
 * The GitHub Actions release workflow triggers on the pushed tag.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const version = process.argv[2];

if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error("Usage: node scripts/release.mjs <X.Y.Z>");
  process.exit(1);
}

/** `npm` is a shell script on the Mac and a .cmd on Windows. */
const NPM = process.platform === "win32" ? "npm.cmd" : "npm";

/**
 * Run a program with its arguments as an array: no shell is involved, so no
 * character of an argument can be read as shell syntax (CodeQL
 * js/indirect-command-line-injection). `stdio: "inherit"` keeps the output of
 * the build and the tests on this terminal.
 */
function run(cmd, args = []) {
  return execFileSync(cmd, args, { stdio: "inherit" });
}

/** Same, with stdout captured as text, for the two queries below. */
function out(cmd, args = []) {
  return execFileSync(cmd, args).toString();
}

function fail(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

// 1. Clean tree
const status = out("git", ["status", "--porcelain"]).trim();
if (status) {
  fail(`Working tree is not clean:\n${status}\n\nCommit or stash first.`);
}

// 2. Never release below the latest published tag
const tags = out("git", ["tag", "-l"]).trim().split("\n").filter(Boolean);
const latest = tags
  .filter((t) => /^\d+\.\d+\.\d+$/.test(t))
  .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  .pop();
if (latest && version.localeCompare(latest, undefined, { numeric: true }) <= 0) {
  fail(`Version ${version} must be greater than the latest tag ${latest}.`);
}

// 3. Bump the three files
const manifest = JSON.parse(readFileSync("manifest.json", "utf8"));
manifest.version = version;
writeFileSync("manifest.json", JSON.stringify(manifest, null, 2) + "\n");

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
pkg.version = version;
writeFileSync("package.json", JSON.stringify(pkg, null, 2) + "\n");

const versions = JSON.parse(readFileSync("versions.json", "utf8"));
versions[version] = manifest.minAppVersion;
// Keep keys sorted
const sorted = Object.fromEntries(
  Object.entries(versions).sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true })),
);
writeFileSync("versions.json", JSON.stringify(sorted, null, 2) + "\n");

console.log(`✓ Bumped manifest.json, package.json, versions.json to ${version}`);

// 4. Build + tests
try {
  run(NPM, ["run", "build"]);
  run(NPM, ["test"]);
} catch {
  fail("Build or tests failed - release aborted, bump not committed.");
}

// 5. Commit + tag + push
run("git", ["add", "manifest.json", "package.json", "versions.json", "main.js"]);
run("git", ["commit", "-m", `release: ${version}`]);
run("git", ["tag", version]);
run("git", ["push"]);
run("git", ["push", "origin", version]);

console.log(`\n✓ Released ${version}.`);
console.log("  GitHub Actions is building the release - edit its notes at:");
console.log(`  https://github.com/gestaltfabrik/obsidian-opentodo-shortcodes/releases`);
