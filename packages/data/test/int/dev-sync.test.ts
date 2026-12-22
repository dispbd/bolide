import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import postgres from 'postgres'
import { defineTable, t } from '../../src/index.ts'
import { postgresSync, schemaSql } from '../../src/server/index.ts'

// postgresSync installs its change log and a table's trigger at the table's first shape request.
const url = process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:54321/bolide'
const admin = postgres(url, { onnotice: () => {} })
after(() => admin.end())

const tables = Array.from({ length: 8 }, (_, i) => defineTable(`items_${i}`, { id: t.integer().primaryKey(), title: t.text() }))

describe('postgresSync install', () => {
  const schema = `bolide_dev_sync_${process.pid}`
  const sql = postgres(url, { onnotice: () => {}, max: 10, connection: { search_path: schema } })
  before(async () => {
    await admin.unsafe(`create schema ${schema}`)
    await sql.unsafe(schemaSql(tables))
  })
  after(async () => {
    await sql.end()
    await admin.unsafe(`drop schema if exists ${schema} cascade`)
  })

  test("a page's first shapes, all at once, each install their table without failing the others", async () => {
    const sync = postgresSync(sql)
    const answers = await Promise.all(
      tables.map((table) =>
        sync.fetchShape({ table: table.name, columns: ['id', 'title'], where: { sql: '', params: [] }, protocol: new URLSearchParams({ offset: '-1' }), signal: new AbortController().signal }),
      ),
    )
    assert.deepEqual(answers.map((r) => r.status), tables.map(() => 200))
    await sql.unsafe(`insert into items_7 values (1, 'tracked')`)
    const [change] = await sql.unsafe(`select table_name from bolide_changes`)
    assert.equal(change?.table_name, 'items_7')
  })
})
