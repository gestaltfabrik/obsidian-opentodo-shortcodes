#!/usr/bin/env node
/**
 * Promo visuals, drawn in Elyx: every assets/promo/<name>.elyx card becomes
 * assets/promo/<name>.png
 *
 *   npm run promo              # every card
 *   npm run promo -- filters   # only the cards named
 *
 * Needs the Elyx CLI (https://elyx.design): set ELYX=/path/to/elyx to use
 * another binary than the one on the PATH.
 *
 * The cards are 900x600 frames, the size the plugin page shows at 1.5x: the
 * scale below is what turns them into the 1350x900 published today. `--ref`
 * picks the card out of the file and `--no-annotations` drops the canvas
 * labels, both of which would otherwise end up in the image.
 *
 * The cards are checked before rendering: a font that is not installed on this
 * machine is a diagnostic, and Elyx would quietly draw a fallback instead.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIR = path.join(ROOT, "assets", "promo");

/** The frame the cards are drawn in (document pixels). */
const WIDTH = 900;
const HEIGHT = 600;
/** Output pixel ratio: 1.5 gives 1350x900, the size published today. */
const SCALE = 1.5;

const ELYX = process.env.ELYX ?? "elyx";

/** Card file, and the name of the top-level frame inside it. */
const CARDS = [
  { name: "hero", ref: "heroCard" },
  { name: "quickadd", ref: "quickAddCard" }, // proposition A : cinq cartes sous la ligne
  { name: "quickadd-b", ref: "quickAddCardB" }, // proposition B : legendes sans cadre
  { name: "quickadd-c", ref: "quickAddCardC" }, // proposition C : une ligne par jeton
  { name: "filters", ref: "filtersCard" },
  { name: "more", ref: "moreCard" },
];

function fail(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

try {
  execFileSync(ELYX, ["--version"], { stdio: ["ignore", "pipe", "pipe"] });
} catch {
  fail(`Elyx CLI not found (${ELYX})\nInstall it from https://elyx.design, or set ELYX=/path/to/elyx.`);
}

const only = process.argv.slice(2);
const cards = CARDS.filter((c) => only.length === 0 || only.includes(c.name));

if (cards.length === 0) {
  fail(`No card matching ${only.join(", ")}: known cards are ${CARDS.map((c) => c.name).join(", ")}.`);
}

/** Runs Elyx in the promo folder and returns its stdout. */
function elyx(args) {
  try {
    return execFileSync(ELYX, args, { cwd: DIR, stdio: ["ignore", "pipe", "pipe"] }).toString();
  } catch (err) {
    const detail = err.stderr ? err.stderr.toString().trim() : String(err);
    return fail(`elyx ${args.join(" ")} failed\n${detail}`);
  }
}

// Fonts, tokens and imports are project-wide: one bad card spoils its render
// silently, so the whole folder is checked first.
const report = JSON.parse(elyx(["diagnostics"]));
if (report.summary.errors > 0) {
  for (const file of report.diagnostics) {
    for (const d of file.diagnostics) {
      if (d.severity === 1) console.error(`  ${path.basename(file.filePath)}: ${d.message}`);
    }
  }
  fail(`${report.summary.errors} Elyx error(s): fix them before rendering.`);
}

/** Width and height of a PNG, read from its IHDR chunk. */
function pngSize(buf) {
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

for (const card of cards) {
  const file = path.join(DIR, `${card.name}.elyx`);
  const png = path.join(DIR, `${card.name}.png`);

  if (!existsSync(file)) fail(`${card.name}.elyx is missing from ${DIR}.`);
  elyx(["render", `${card.name}.elyx`, "--ref", card.ref, "--no-annotations", "--scale", String(SCALE), "-o", png]);

  const buf = readFileSync(png);
  const size = pngSize(buf);
  const expected = { width: WIDTH * SCALE, height: HEIGHT * SCALE };
  if (size.width !== expected.width || size.height !== expected.height) {
    fail(
      `${card.name}.png is ${size.width}x${size.height}, expected ${expected.width}x${expected.height}: ` +
        `something draws outside the ${WIDTH}x${HEIGHT} frame.`,
    );
  }
  console.log(`✓ ${card.name}.png  ${size.width}x${size.height}  ${Math.round(buf.length / 1024)} Ko`);
}
