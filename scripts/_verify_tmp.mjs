import pg from "pg";
const c = new pg.Client({ connectionString: "postgres://postgres:postgres@127.0.0.1:5433/postgres" });
await c.connect();
try {
  const q = async (label, sql) => {
    try {
      const r = await c.query(sql);
      console.log(`\n### ${label}`);
      console.table(r.rows);
    } catch (e) {
      console.log(`\n### ${label}\nERROR: ${e.message}`);
    }
  };
  await q("tables", `select table_name from information_schema.tables where table_schema='public' and table_name in ('asset_versions','assets','download_events','shares','asset_public_links') order by 1`);
  await q("assets cols current_version_no", `select column_name,data_type,column_default from information_schema.columns where table_name='assets' and column_name in ('current_version_no','public_id') order by 1`);
  await q("counts", `select (select count(*) from assets) as assets_total,
    (select count(*) from assets where status<>'archived') as assets_live,
    (select count(*) from asset_versions) as version_rows,
    (select count(distinct asset_id) from asset_versions) as assets_with_versions,
    (select count(*) from assets a where not exists (select 1 from asset_versions v where v.asset_id=a.id)) as assets_missing_any,
    (select count(*) from assets a where not exists (select 1 from asset_versions v where v.asset_id=a.id and v.version_no=1)) as assets_missing_v1,
    (select count(*) from assets where current_version_no<>1) as assets_cvn_not_1`);
  await q("v1 key match", `select count(*) filter (where v.original_key = a.original_key) as key_matches,
    count(*) filter (where v.original_key <> a.original_key) as key_differs
    from asset_versions v join assets a on a.id=v.asset_id where v.version_no = a.current_version_no`);
  await q("pdf asset", `select id, public_id, title, mime, original_filename, original_key, pages, current_version_no, status from assets where title ilike '%Brand_Guidelines%' or original_filename ilike '%Brand_Guidelines%' limit 5`);
  await q("users", `select id, email, role, display_name from users order by role limit 10`);
  await q("download_events variant enum", `select unnest(enum_range(null::download_variant))::text as v`);
  await q("dl events by variant", `select variant, count(*) from download_events group by 1 order by 2 desc`);
} finally {
  await c.end();
}
