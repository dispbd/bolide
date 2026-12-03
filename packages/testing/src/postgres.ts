import postgres from 'postgres'

export interface TestDatabase {
  /** A postgres.js client whose `search_path` is the test's own schema. */
  sql: postgres.Sql
  /** The schema's name. */
  schema: string
  /** The connection URL it uses. */
  url: string
  /** Drops the schema and closes the clients. */
  close(): Promise<void>
}

let made = 0

/**
 * A schema of its own for a test file, in the database at `url` (default `DATABASE_URL`), so test files can run
 * in parallel against one Postgres without seeing each other's rows. Create the tables in it (`migrate`), and
 * `close()` it in `after()`.
 *
 * ```ts
 * const db = await testDatabase()
 * after(() => db.close())
 * await migrate(db.sql, await readMigrations('migrations'))
 * ```
 */
export async function testDatabase(options: { url?: string; prefix?: string } = {}): Promise<TestDatabase> {
  const url = options.url ?? process.env.DATABASE_URL
  if (!url) throw new Error('testDatabase needs a Postgres URL: set DATABASE_URL or pass { url }.')
  const prefix = options.prefix ?? 'test'
  if (!/^[a-z_][a-z0-9_]*$/.test(prefix)) throw new Error(`testDatabase prefix must be a lowercase identifier, got "${prefix}".`)
  const schema = `${prefix}_${process.pid}_${Date.now().toString(36)}_${made++}`
  const admin = postgres(url, { onnotice: () => {}, max: 1 })
  await admin.unsafe(`create schema "${schema}"`)
  const sql = postgres(url, { onnotice: () => {}, connection: { search_path: schema } })
  return {
    sql,
    schema,
    url,
    async close() {
      await sql.end()
      await admin.unsafe(`drop schema if exists "${schema}" cascade`)
      await admin.end()
    },
  }
}
