/**
 * make-test-assets.mjs — generate deterministic local test images (no external
 * assets, no network) so the local-first MVP has a believable asset bank
 * before the real Bynder export lands.
 *
 * Output (default ./test-assets/):
 *   - 36 JPEGs, 2400x1600 — soft two-tone gradient (KPS = navy family from the
 *     design tokens, Mart = warm gray family), large serif label like
 *     "KPS · Dubai · Project Photography · #007", small diamond outline motif.
 *   - 4 PNG "logos", 1600x1600 — navy diamond on white (solid + outline, per
 *     company).
 *
 * Deterministic: every file is a pure function of its index (seeded PRNG),
 * so re-runs produce byte-identical inputs for the pipeline.
 *
 * Usage:  npm run make-test-assets [-- --out ./test-assets --limit 3]
 *   --out    output folder (default ./test-assets)
 *   --limit  cap on total files written (dry-run / smoke test)
 */

import fs from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";

import sharp from "sharp";

import { LOCATIONS, SUBTYPES } from "./lib/taxonomy.mjs";

/* ----------------------------- deterministic PRNG ------------------------ */

/** mulberry32 — tiny deterministic PRNG, seeded per image index. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const between = (rng, lo, hi) => lo + rng() * (hi - lo);

/* ----------------------------- color families ---------------------------- */

/**
 * Two-tone gradient stops per company:
 *   KPS  — navy family around the brand navy #212C40 (hsl ~222, 32%, 19%).
 *   Mart — warm gray family (low-sat orange hues).
 */
function gradientStops(company, rng) {
  if (company === "KPS") {
    const hue = Math.round(between(rng, 208, 235));
    const sat = Math.round(between(rng, 28, 48));
    const lightTop = Math.round(between(rng, 30, 42));
    const lightBottom = Math.round(between(rng, 12, 20));
    return {
      from: `hsl(${hue}, ${sat}%, ${lightTop}%)`,
      to: `hsl(${hue + Math.round(between(rng, -8, 8))}, ${sat}%, ${lightBottom}%)`,
    };
  }
  const hue = Math.round(between(rng, 22, 38));
  const sat = Math.round(between(rng, 8, 16));
  const lightTop = Math.round(between(rng, 55, 66));
  const lightBottom = Math.round(between(rng, 30, 40));
  return {
    from: `hsl(${hue}, ${sat}%, ${lightTop}%)`,
    to: `hsl(${hue + Math.round(between(rng, -6, 6))}, ${sat}%, ${lightBottom}%)`,
  };
}

/* ------------------------------ SVG builders ------------------------------ */

const NAVY = "#212C40"; // docs/design-reference/design-tokens.md
const SERIF = "Georgia, 'Times New Roman', serif"; // Albra fallback stack

const escapeXml = (s) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** Diamond (rotated-square) outline centered at (cx, cy). */
function diamond(cx, cy, halfEdge, { stroke, strokeWidth, fill = "none", opacity = 1 }) {
  const edge = halfEdge * Math.SQRT2;
  return (
    `<rect x="${(cx - edge / 2).toFixed(1)}" y="${(cy - edge / 2).toFixed(1)}" ` +
    `width="${edge.toFixed(1)}" height="${edge.toFixed(1)}" ` +
    `transform="rotate(45 ${cx} ${cy})" fill="${fill}" stroke="${stroke}" ` +
    `stroke-width="${strokeWidth}" opacity="${opacity}"/>`
  );
}

/** 2400x1600 photographic-stand-in SVG (gradient + labels + diamond motif). */
function photoSvg({ company, location, subtype, seq, rng }) {
  const W = 2400;
  const H = 1600;
  const { from, to } = gradientStops(company, rng);
  const flip = rng() > 0.5; // vary gradient direction per image
  const bigDiamondX = Math.round(between(rng, W * 0.72, W * 0.9));
  const bigDiamondY = Math.round(between(rng, H * 0.25, H * 0.6));
  const line1 = `${company} · ${location}`;
  const line2 = `${subtype} · #${seq}`;

  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="${flip ? 0 : 1}" y2="1">
      <stop offset="0" stop-color="${from}"/>
      <stop offset="1" stop-color="${to}"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bg)"/>
  ${diamond(bigDiamondX, bigDiamondY, 420, { stroke: "#FFFFFF", strokeWidth: 6, opacity: 0.1 })}
  ${diamond(220, H - 200, 70, { stroke: "#FFFFFF", strokeWidth: 5, opacity: 0.55 })}
  <text x="220" y="${H / 2 - 40}" font-family="${SERIF}" font-size="128" fill="#FFFFFF" opacity="0.94">${escapeXml(line1)}</text>
  <text x="220" y="${H / 2 + 90}" font-family="${SERIF}" font-size="68" fill="#FFFFFF" opacity="0.78">${escapeXml(line2)}</text>
</svg>`;
}

/** 1600x1600 logo SVG — navy diamond on white, solid or outline + wordmark. */
function logoSvg({ company, variant }) {
  const S = 1600;
  const cx = S / 2;
  const cy = S / 2 - 90;
  const mark =
    variant === "solid"
      ? diamond(cx, cy, 330, { stroke: NAVY, strokeWidth: 0, fill: NAVY })
      : diamond(cx, cy, 330, { stroke: NAVY, strokeWidth: 26, fill: "none" });
  return `<svg width="${S}" height="${S}" viewBox="0 0 ${S} ${S}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${S}" height="${S}" fill="#FFFFFF"/>
  ${mark}
  <text x="${cx}" y="${S - 260}" text-anchor="middle" font-family="${SERIF}" font-size="170" letter-spacing="30" fill="${NAVY}">${escapeXml(company.toUpperCase())}</text>
</svg>`;
}

/* -------------------------------- plan ----------------------------------- */

const slug = (s) => s.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-").replaceAll(/(^-|-$)/g, "");

/** The photography sub-type labels a company's JPEGs draw from. */
function photoSubtypesFor(company) {
  const labels = SUBTYPES.filter((s) => s.assetType === "photography").map((s) => s.label);
  return company === "KPS"
    ? labels.filter((l) => l !== "Mart Event")
    : labels.filter((l) => l !== "KPS Event");
}

function buildPlan() {
  const plan = [];

  for (let i = 0; i < 36; i++) {
    const company = i % 2 === 0 ? "KPS" : "Mart";
    const location = LOCATIONS[i % LOCATIONS.length];
    const subtypes = photoSubtypesFor(company);
    const subtype = subtypes[i % subtypes.length];
    const seq = String(i + 1).padStart(3, "0");
    plan.push({
      kind: "jpeg",
      filename: `${slug(company)}-${seq}-${slug(location)}-${slug(subtype)}.jpg`,
      render: () => photoSvg({ company, location, subtype, seq, rng: mulberry32(0x9e3779b9 ^ (i + 1)) }),
    });
  }

  for (const company of ["KPS", "Mart"]) {
    for (const variant of ["solid", "outline"]) {
      plan.push({
        kind: "png",
        filename: `${slug(company)}-logo-${variant}.png`,
        render: () => logoSvg({ company, variant }),
      });
    }
  }

  return plan;
}

/* -------------------------------- main ----------------------------------- */

async function main() {
  const { values } = parseArgs({
    options: {
      out: { type: "string", default: "./test-assets" },
      limit: { type: "string" },
    },
  });

  const outDir = path.resolve(process.cwd(), values.out);
  await fs.mkdir(outDir, { recursive: true });

  let plan = buildPlan();
  if (values.limit !== undefined) {
    const limit = Number(values.limit);
    if (!Number.isInteger(limit) || limit < 1) {
      console.error(`--limit must be a positive integer, got "${values.limit}"`);
      process.exit(2);
    }
    plan = plan.slice(0, limit);
  }

  for (const item of plan) {
    const outPath = path.join(outDir, item.filename);
    const svg = Buffer.from(item.render(), "utf8");
    const image = sharp(svg);
    if (item.kind === "jpeg") {
      await image.jpeg({ quality: 82, mozjpeg: true }).toFile(outPath);
    } else {
      await image.png().toFile(outPath);
    }
    console.log(`wrote ${path.relative(process.cwd(), outPath)}`);
  }

  console.log(`Done: ${plan.length} file(s) in ${outDir}`);
}

main().catch((err) => {
  console.error(`make-test-assets failed: ${err.message}`);
  process.exitCode = 1;
});
