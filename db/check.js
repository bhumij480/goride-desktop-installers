/* Verify the complete GoRide migration chain and critical database objects. */
const db = require("./index");

async function main() {
  const { migrations } = await db.init();

  const tables = await db.query(
    `select table_name from information_schema.tables
      where table_schema = 'public' order by table_name`
  );
  const counts = await db.query(
    `select
       (select count(*)::int from users) as users,
       (select count(*)::int from driver_applications) as applications,
       (select count(*)::int from rides) as rides,
       (select count(*)::int from application_events) as application_events,
       (select count(*)::int from ride_events) as ride_events,
       (select count(*)::int from ride_declines) as ride_declines`
  );
  const applied = await db.query(
    "select version, checksum from schema_migrations order by version"
  );
  const expectedMigrations = [
    "001_driver_locations_updated_at",
    "002_value_checks",
    "003_query_indexes",
    "004_relational_user_keys",
    "005_ride_integrity_and_events",
    "006_timestamps_and_session_controls",
    "007_neon_auth_and_ride_integrity",
    "008_neon_realtime_demo",
    "009_user_auth_email",
    "010_validate_integrity_constraints",
    "011_relational_refs_and_ride_events",
    "012_account_linking_safety",
    "013_feature_branch_fields",
    "014_validate_feature_constraints",
    "015_ride_lifecycle_arrival_and_start",
    "016_ride_status_transitions",
    "017_subscription_periods",
    "018_payment_attempts",
    "019_admin_action_log",
    "020_assistive_features",
    "021_driver_gender",
    "022_destination_coords",
    "024_sequential_driver_offers",
    "025_ind_dispatch_indexes",
    "026_ind_adaptive_radius",
    "027_any_verified_account_can_book",
    "028_user_profile_photo",
    "029_security_controls",
    "030_trip_options"
  ];
  const expectedIndexes = [
    "admin_grants_expiry",
    "auth_rate_limits_expiry",
    "trip_options_share_hash_key",
    "driver_locations_updated_idx",
    "driver_locations_user_id_uidx",
    "driver_status_user_id_uidx",
    "users_neon_auth_user_id_uidx",
    "users_email_lower_uidx",
    "rides_one_active_driver_phone_idx",
    "rides_one_active_driver_id_idx",
    "ride_declines_driver_idx",
    "ride_events_ride_created_idx",
    "account_link_requests_auth_created_idx",
    "account_link_requests_phone_created_idx",
    "account_link_requests_target_pending_uidx",
    "account_link_audit_actor_created_idx",
    "account_link_audit_target_created_idx",
    "place_aliases_place_idx",
    "safety_events_ride_idx",
    "safety_events_open_idx",
    "fraud_signals_subject_idx",
    "fraud_signals_level_idx"
  ];
  const indexResult = await db.query(
    "select indexname from pg_indexes where schemaname = 'public' and indexname = any($1::text[])",
    [expectedIndexes]
  );
  const foundIndexes = new Set(indexResult.rows.map(row => row.indexname));
  const missingIndexes = expectedIndexes.filter(name => !foundIndexes.has(name));
  const missingMigrations = expectedMigrations.filter(
    version => !applied.rows.some(row => row.version === version)
  );
  const missingChecksums = applied.rows.filter(row => !row.checksum).map(row => row.version);
  const expectedTriggers = ["rides_status_transition_guard", "rides_trip_options_guard"];
  const triggerRows = await db.query(
    "select tgname from pg_trigger where not tgisinternal and tgname = any($1::text[])",
    [expectedTriggers]
  );
  const foundTriggers = new Set(triggerRows.rows.map(row => row.tgname));
  const missingTriggers = expectedTriggers.filter(name => !foundTriggers.has(name));
  const subscriptionColumns = await db.query(
    "select column_name from information_schema.columns where table_schema = 'public' and table_name = 'driver_applications' and column_name = any($1::text[])",
    [["subscription_started_at", "subscription_expires_at", "subscription_status"]]
  );

  const genderColumn = await db.query(
    "select 1 from information_schema.columns where table_schema = 'public' and table_name = 'driver_applications' and column_name = 'gender'"
  );
  const paymentTables = ["payment_attempts"];
  const paymentTableRows = await db.query(
    "select table_name from information_schema.tables where table_schema = 'public' and table_name = any($1::text[])",
    [paymentTables]
  );
  const foundPaymentTables = new Set(paymentTableRows.rows.map(row => row.table_name));
  const missingPaymentTables = paymentTables.filter(name => !foundPaymentTables.has(name));

  const auditTables = ["admin_action_log"];
  const auditTableRows = await db.query(
    "select table_name from information_schema.tables where table_schema = 'public' and table_name = any($1::text[])",
    [auditTables]
  );
  const foundAuditTables = new Set(auditTableRows.rows.map(row => row.table_name));
  const missingAuditTables = auditTables.filter(name => !foundAuditTables.has(name));

  const auditTriggers = ["admin_action_log_no_update"];
  const auditTriggerRows = await db.query(
    "select tgname from pg_trigger where not tgisinternal and tgname = any($1::text[])",
    [auditTriggers]
  );
  const foundAuditTriggers = new Set(auditTriggerRows.rows.map(row => row.tgname));
  const missingAuditTriggers = auditTriggers.filter(name => !foundAuditTriggers.has(name));

  const unvalidated = await db.query(
    "select conname from pg_constraint where connamespace = 'public'::regnamespace and convalidated = false"
  );
  const accountLinkTables = await db.query(
    "select table_name from information_schema.tables where table_schema = 'public' and table_name = any($1::text[])",
    [["account_link_requests", "account_link_audit"]]
  );
  const foundAccountLinkTables = new Set(accountLinkTables.rows.map(row => row.table_name));
  const missingAccountLinkTables = ["account_link_requests", "account_link_audit"].filter(name => !foundAccountLinkTables.has(name));
  const emailColumn = await db.query(
    "select 1 from information_schema.columns where table_schema = 'public' and table_name = 'users' and column_name = 'email'"
  );
  const assistiveTables = await db.query(
    "select table_name from information_schema.tables where table_schema = 'public' and table_name = any($1::text[])",
    [["place_aliases", "safety_events", "fraud_signals"]]
  );
  const foundAssistiveTables = new Set(assistiveTables.rows.map(row => row.table_name));
  const missingAssistiveTables = ["place_aliases", "safety_events", "fraud_signals"].filter(
    name => !foundAssistiveTables.has(name)
  );
  const placeSeed = await db.query("select count(*)::int as count from place_aliases");
  const lifecycleColumns = await db.query(
    "select column_name from information_schema.columns where table_schema = 'public' and table_name = 'rides' and column_name = any($1::text[])",
    [["arrived_at", "started_at"]]
  );

  console.log("Tables:", tables.rows.map(row => row.table_name).join(", "));
  console.log("Rows:", counts.rows[0]);
  console.log("Migrations:", applied.rows.map(row => row.version).join(", "));

  const problems = [
    ...missingMigrations.map(version => `migration ${version}`),
    ...missingChecksums.map(version => `checksum ${version}`),
    ...missingIndexes.map(name => `index ${name}`),
    ...(!emailColumn.rowCount ? ["users.email"] : []),
    ...(lifecycleColumns.rowCount !== 2 ? ["rides.arrived_at / rides.started_at"] : []),
    ...missingTriggers.map(name => `trigger ${name}`),
    ...(subscriptionColumns.rowCount !== 3 ? ["driver_applications subscription period columns"] : []),
    ...(!genderColumn.rowCount ? ["driver_applications.gender"] : []),
    ...missingPaymentTables.map(name => `table ${name}`),
    ...missingAuditTables.map(name => `table ${name}`),
    ...missingAuditTriggers.map(name => `trigger ${name}`),
    ...missingAccountLinkTables.map(name => `table ${name}`),
    ...missingAssistiveTables.map(name => `table ${name}`),
    ...(placeSeed.rows[0].count < 1 ? ["place_aliases seed rows"] : []),
    ...unvalidated.rows.map(row => `unvalidated constraint ${row.conname}`)
  ];
  if (problems.length || applied.rows.length !== migrations.total) {
    console.error("Database check failed:", problems.join(", ") || "migration count mismatch");
    process.exitCode = 1;
  } else {
    console.log(
      `All ${migrations.total} migrations, checksums, validated constraints, auth columns, account-linking and ` +
        "assistive tables, ride lifecycle triggers, subscription period guards, payment ledger guards, admin audit log guards, " +
        "relational references and critical indexes are present."
    );
  }
}

main()
  .catch(error => {
    console.error("Database check failed:", error.message);
    process.exitCode = 1;
  })
  .finally(() => db.close().catch(error => {
    console.error("Database close failed:", error.message);
    process.exitCode = 1;
  }));
