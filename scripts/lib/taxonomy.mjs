/**
 * Canonical seed taxonomy — the REAL audited vocabulary from docs/PLAN.md
 * Part 1 (brand.kpsworld.com Bynder audit, 2026-08-10). Single source shared
 * by scripts/seed.mjs (DB upserts) and scripts/make-test-assets.mjs (labels).
 *
 * `assetType` values MUST match the `asset_type` pg enum in
 * packages/core/src/db/schema.ts: photography · presentation · document ·
 * video · graphic · audio.
 */

/** The 20 audited Asset Sub-Types with their parent Asset Type. */
export const SUBTYPES = [
  { label: "Project Photography", assetType: "photography" },
  { label: "Event Photography", assetType: "photography" },
  { label: "KPS Event", assetType: "photography" },
  { label: "Staff Photography", assetType: "photography" },
  { label: "Site Staff Photography", assetType: "photography" },
  { label: "Mart Event", assetType: "photography" },
  { label: "Horizontal Screen", assetType: "video" },
  { label: "Vertical Screen", assetType: "video" },
  { label: "Corporate Video", assetType: "video" },
  { label: "Sound Clip", assetType: "audio" },
  { label: "Corporate Logo", assetType: "graphic" },
  { label: "Brand Color", assetType: "graphic" },
  { label: "Brand Device", assetType: "graphic" },
  { label: "Digital Artwork", assetType: "graphic" },
  { label: "Digital Banner", assetType: "graphic" },
  { label: "Print Artwork", assetType: "graphic" },
  { label: "Letterhead", assetType: "document" },
  { label: "Brand Guideline", assetType: "document" },
  { label: "Brochure", assetType: "document" },
  { label: "Font", assetType: "document" },
];

/** KPS office locations (audit: Dubai 4,147 · Abu Dhabi 811 · …). */
export const LOCATIONS = [
  "Dubai",
  "Abu Dhabi",
  "Cairo",
  "Jeddah",
  "Khobar",
  "London",
  "Beirut",
];

/**
 * Sample projects using actual client names from the audit's Project Names
 * facet. Sector + value band are believable placeholders (the real 35-sector
 * vocabulary + 5 bands arrive with the Bynder metadata export at migration).
 */
export const PROJECTS = [
  { name: "Accenture | Expo 2020", clientSector: "Consulting", valueBand: "$10M–$50M" },
  { name: "Dubai Municipality", clientSector: "Government", valueBand: ">$50M" },
  { name: "BlackRock", clientSector: "Banking & Finance", valueBand: "$5M–$10M" },
  { name: "Deloitte", clientSector: "Consulting", valueBand: "$1M–$5M" },
  { name: "Clifford Chance", clientSector: "Legal", valueBand: "$1M–$5M" },
  { name: "Bain & Company", clientSector: "Consulting", valueBand: "$5M–$10M" },
  { name: "Adidas", clientSector: "Retail & Sportswear", valueBand: "$1M–$5M" },
  { name: "DBS Bank", clientSector: "Banking & Finance", valueBand: "$10M–$50M" },
  { name: "Alpha Wave", clientSector: "Investment Management", valueBand: "<$1M" },
  { name: "Dentons", clientSector: "Legal", valueBand: "$1M–$5M" },
  { name: "Cigna", clientSector: "Insurance", valueBand: "$5M–$10M" },
  { name: "Bayer", clientSector: "Pharmaceuticals", valueBand: "$10M–$50M" },
];

/** Campaign facet samples (audit: ~30 events; these are real ones observed). */
export const CAMPAIGNS = [
  "30 Years Anniversary",
  "Breast Cancer Awareness 2024",
  "Expo 2020",
  "KPS Talks",
  "KPS National Day 2024",
  "Mart Yoga 2024",
];

/**
 * Dev admin identity for the local credentials provider (until the Entra app
 * registration lands). Override with DEV_ADMIN_EMAIL / DEV_ADMIN_NAME.
 * A function (not a const) so it reads env AFTER loadEnv() has run.
 */
export function devAdmin() {
  return {
    email: process.env.DEV_ADMIN_EMAIL ?? "dev-admin@kpsworld.com",
    displayName: process.env.DEV_ADMIN_NAME ?? "Dev Admin",
  };
}
