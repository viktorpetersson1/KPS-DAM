/**
 * seed.mjs — idempotent seed of the audited taxonomy + a dev admin user.
 *
 * Seeds (docs/PLAN.md Part 1, via scripts/lib/taxonomy.mjs):
 *   - asset_subtypes  the 20 real Asset Sub-Types with their Asset Type parent
 *   - locations       the 7 KPS offices
 *   - projects        12 sample projects w/ real audited client names
 *   - campaigns       6 real campaign names
 *   - users           one dev admin (credentials-provider sign-in until Entra)
 *
 * Idempotent: every insert upserts on the table's natural unique key
 * (asset_subtypes: (asset_type, label) · locations/campaigns/projects: name ·
 * users: email). Re-running updates descriptive fields, never duplicates.
 *
 * Usage:  npm run seed          (DATABASE_URL from .env or the shell)
 * Requires the DB to be up (npm run db:up) and migrated (npm run db:migrate).
 */

import {
  createDb,
  assetSubtypes,
  campaigns,
  locations,
  projects,
  users,
} from "@kps-dam/core/db";

import { loadEnv } from "./lib/env.mjs";
import {
  CAMPAIGNS,
  LOCATIONS,
  PROJECTS,
  SUBTYPES,
  devAdmin,
} from "./lib/taxonomy.mjs";

loadEnv();

async function main() {
  const db = createDb({ max: 2 });

  try {
    // --- asset_subtypes (unique on asset_type + label) --------------------
    await db
      .insert(assetSubtypes)
      .values(SUBTYPES.map((s, i) => ({ ...s, sortOrder: i })))
      .onConflictDoNothing({
        target: [assetSubtypes.assetType, assetSubtypes.label],
      });
    console.log(`asset_subtypes: ${SUBTYPES.length} upserted`);

    // --- locations (unique on name) ---------------------------------------
    await db
      .insert(locations)
      .values(LOCATIONS.map((name) => ({ name })))
      .onConflictDoNothing({ target: locations.name });
    console.log(`locations: ${LOCATIONS.length} upserted`);

    // --- campaigns (unique on name) ----------------------------------------
    await db
      .insert(campaigns)
      .values(CAMPAIGNS.map((name) => ({ name })))
      .onConflictDoNothing({ target: campaigns.name });
    console.log(`campaigns: ${CAMPAIGNS.length} upserted`);

    // --- projects (unique on name; refresh sector/band on re-run) ----------
    for (const p of PROJECTS) {
      await db
        .insert(projects)
        .values(p)
        .onConflictDoUpdate({
          target: projects.name,
          set: { clientSector: p.clientSector, valueBand: p.valueBand },
        });
    }
    console.log(`projects: ${PROJECTS.length} upserted`);

    // --- dev admin user (unique on email; always ends up an active admin) --
    const admin = devAdmin();
    const [adminRow] = await db
      .insert(users)
      .values({ ...admin, role: "admin", isActive: true })
      .onConflictDoUpdate({
        target: users.email,
        set: { role: "admin", isActive: true, displayName: admin.displayName },
      })
      .returning({ id: users.id, email: users.email });
    console.log(`users: dev admin ${adminRow.email} (${adminRow.id})`);

    console.log("Seed complete.");
  } finally {
    await db.$client.end();
  }
}

main().catch((err) => {
  console.error(`Seed failed: ${err.message}`);
  console.error(
    "Is the database up and migrated?  npm run db:up  &&  npm run db:migrate",
  );
  process.exitCode = 1;
});
