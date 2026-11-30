import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Fork tables stay out of numbered migrations: the migrator skips ids up to the highest recorded
// one, so a fork id would collide with or hide upstream's. Idempotent DDL runs after them instead.

/** Migration-history rows earlier fork builds recorded under upstream's ids. */
const FORK_RECORDED_MIGRATIONS = [[65, "DocComments"]] as const;

/** Frees upstream ids that an earlier fork build recorded for its own tables. */
export const releaseForkMigrationIds = Effect.fn("releaseForkMigrationIds")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return;
  for (const [id, name] of FORK_RECORDED_MIGRATIONS) {
    // Read first: a current database must pass a recheck that takes no write lock.
    const recorded = yield* sql`
      SELECT 1 FROM effect_sql_migrations WHERE migration_id = ${id} AND name = ${name}
    `;
    if (recorded.length === 0) continue;
    yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id = ${id} AND name = ${name}`;
  }
});

const FORK_SCHEMA_OBJECTS = [
  "doc_comments",
  "idx_doc_comments_project_doc_created",
  "idx_doc_comments_parent",
  "doc_agent_threads",
  "docs_cloud_imports",
] as const;

export const ensureForkSchema = Effect.fn("ensureForkSchema")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const existing = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE name IN ${sql.in(FORK_SCHEMA_OBJECTS)}
  `;
  if (existing.length === FORK_SCHEMA_OBJECTS.length) return;

  // Replies share the table with a parent_id so a thread is one indexed lookup;
  // quote/prefix/suffix only carry meaning on root comments.
  yield* sql`
    CREATE TABLE IF NOT EXISTS doc_comments (
      comment_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      doc_path TEXT NOT NULL,
      parent_id TEXT,
      author_kind TEXT NOT NULL,
      author_thread_id TEXT,
      body TEXT NOT NULL,
      quote TEXT NOT NULL DEFAULT '',
      prefix TEXT NOT NULL DEFAULT '',
      suffix TEXT NOT NULL DEFAULT '',
      resolved_at TEXT,
      sent_to_thread_id TEXT,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_doc_comments_project_doc_created
    ON doc_comments (project_id, doc_path, created_at)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_doc_comments_parent
    ON doc_comments (parent_id)
  `;
  // One doc agent subagent per (conversation thread, doc) receives that doc's
  // comments, so doc work stays out of the conversation itself.
  yield* sql`
    CREATE TABLE IF NOT EXISTS doc_agent_threads (
      parent_thread_id TEXT NOT NULL,
      doc_path TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (parent_thread_id, doc_path)
    ) WITHOUT ROWID
  `;
  // Which file docs went to which Docs Cloud doc. Keyed by the Docs Cloud
  // origin too, so a local Docs Cloud never hides imports into the hosted one.
  yield* sql`
    CREATE TABLE IF NOT EXISTS docs_cloud_imports (
      origin TEXT NOT NULL,
      project_id TEXT NOT NULL,
      doc_path TEXT NOT NULL,
      doc_id TEXT NOT NULL,
      tab_id TEXT NOT NULL,
      imported_at TEXT NOT NULL,
      PRIMARY KEY (origin, project_id, doc_path)
    ) WITHOUT ROWID
  `;
});
