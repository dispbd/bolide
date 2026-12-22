import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { z } from "zod";
import {
  createApp,
  createLogger,
  CurrentRequest,
  defineModule,
  defineService,
  type App,
} from "@bolide/core";
import {
  defineMutator,
  defineShape,
  defineTable,
  MutatorError,
  query,
  t,
} from "@bolide/data";
import {
  dataModule,
  devSyncSql,
  electric,
  postgresSync,
  replicationSync,
  shapeline,
  schemaSql,
} from "@bolide/data/server";
import { createClient, memoryStorage, MutationRejected, type ClientStorage } from "../../src/index.ts";
import { electricTransport } from "../../src/electric.ts";
import { bolideTransport } from "../../src/live.ts";

// The whole loop on Postgres alone: browser client → mutate route → transaction → change log → shape stream → client.
const url =
  process.env.DATABASE_URL ??
  "postgres://postgres:postgres@localhost:54321/bolide";
const admin = postgres(url, { onnotice: () => {} });
after(() => admin.end());

const todos = defineTable("todos", {
  id: t.uuid().primaryKey(),
  title: t.text(),
  done: t.boolean().default(false),
  ownerId: t.uuid(),
});
const mine = defineShape("todos.mine", todos, {
  where: ({ userId }) => (userId ? { ownerId: userId } : false),
});
const create = defineMutator({
  name: "todos.create",
  input: z.object({ id: z.uuid(), title: z.string().min(1) }),
  run: async ({ tx, input, userId }) =>
    void (await tx.insert(todos, {
      id: input.id,
      title: input.title,
      ownerId: userId!,
    })),
});
const rename = defineMutator({
  name: "todos.rename",
  input: z.object({ id: z.uuid(), title: z.string() }),
  async run({ tx, input, side, userId }) {
    const todo = await tx.get(todos, input.id);
    if (!todo) throw new MutatorError("not_found", "no such todo");
    if (side === "server" && input.title === "forbidden")
      throw new MutatorError("forbidden", `${userId} may not`);
    await tx.update(todos, input.id, { title: input.title });
  },
});

// More shapes than a browser has connections for one site (six over HTTP/1.1).
const many = Array.from({ length: 8 }, (_, i) =>
  defineShape(`todos.mine${i}`, todos, { where: ({ userId }) => (userId ? { ownerId: userId } : false) }),
);

// Items show to the members of their list: a new membership changes which rows the shape has (a must-refetch).
const members = defineTable("members", { id: t.text().primaryKey(), listId: t.uuid(), userId: t.uuid() });
const items = defineTable("items", { id: t.uuid().primaryKey(), listId: t.uuid(), title: t.text() });
const myItems = defineShape("items.mine", items, {
  where: ({ userId }) => (userId ? { listId: { in: query(members, "listId", { userId }) } } : false),
});
const startList = defineMutator({
  name: "lists.start",
  input: z.object({ listId: z.uuid(), itemId: z.uuid(), title: z.string() }),
  async run({ tx, input, userId }) {
    await tx.insert(members, { id: `${input.listId}:${userId}`, listId: input.listId, userId: userId! });
    await tx.insert(items, { id: input.itemId, listId: input.listId, title: input.title });
  },
});

const UserId = defineService({
  name: "UserId",
  scope: "request",
  inject: { request: CurrentRequest },
  factory: ({ request }) => request.headers.get("x-user") ?? undefined,
});

// The same loop on each source; Electric only when ELECTRIC_URL points at a running one (`npm run db:up`).
const electricUrl = process.env.ELECTRIC_URL;
const shapelineUrl = process.env.SHAPELINE_URL;
for (const transport of ["electricTransport", "bolideTransport"] as const)
for (const source of ["postgresSync", "replicationSync", ...(electricUrl ? ["electric" as const] : []), ...(shapelineUrl ? ["shapeline" as const] : [])] as const) {
describe(`end to end on Postgres (${source}, ${transport})`, () => {
  const schema = `bolide_e2e_${source.toLowerCase()}_${transport.slice(0, 3)}_${process.pid}`;
  const slot = `bolide_e2e_${transport.slice(0, 3)}_${process.pid}`;
  const sql = postgres(url, {
    onnotice: () => {},
    connection: { search_path: schema },
  });
  let app: App;
  before(async () => {
    await admin.unsafe(`create schema ${schema}`);
    await sql.unsafe(schemaSql([todos, members, items])) // postgresSync installs its change log on first use;
    app = await createApp({
      modules: [
        defineModule({
          name: "auth",
          global: true,
          providers: [UserId],
          exports: [UserId],
        }),
        dataModule({
          sql,
          tables: [todos, members, items],
          mutators: [create, rename, ...(source === "electric" ? [] : [startList])],
          shapes: [mine, ...many, ...(source === "electric" ? [] : [myItems])],
          sync:
            source === "postgresSync"
              ? postgresSync(sql, { longPoll: 2000 })
              : source === "electric"
                ? electric({ url: electricUrl!, schema })
                : source === "shapeline"
                  ? shapeline({ url: shapelineUrl!, schema, secret: process.env.SHAPELINE_SECRET })
                : replicationSync(sql, { url, slot, publication: slot, longPoll: 2000 }),
          userId: UserId,
        }),
      ],
      logger: createLogger({ write: () => {} }),
    });
  });
  after(async () => {
    await app?.close();
    await sql.end();
    await admin.unsafe(`drop schema if exists ${schema} cascade`);
    if (source === "replicationSync") {
      await admin.unsafe(`select pg_drop_replication_slot($1) from pg_replication_slots where slot_name = $1`, [slot]);
      await admin.unsafe(`drop publication if exists ${slot}`);
    }
  });

  const browser = (user: string, storage?: ClientStorage) => {
    const requests: URL[] = [];
    const open = { now: 0, max: 0 };
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(new URL(String(input), "http://app.test"), init);
      requests.push(new URL(req.url));
      req.headers.set("x-user", user);
      open.max = Math.max(open.max, ++open.now);
      try {
        // The routes answer whole JSON bodies, so a request is done when its response comes, or when it is
        // aborted: a browser closes the connection then.
        const aborted = new Promise<never>((_, reject) => req.signal.addEventListener("abort", () => reject(req.signal.reason), { once: true }));
        return await Promise.race([app.fetch(req), aborted]);
      } finally {
        open.now--;
      }
    }) as typeof globalThis.fetch;
    const client = createClient({
      transport: (transport === "bolideTransport" ? bolideTransport : electricTransport)({ origin: "http://app.test", fetch }),
      mutators: [create, rename, startList],
      userId: () => user,
      fetch,
      confirmTimeout: 5000,
      ...(storage ? { storage } : {}),
    });
    const view = client.shape(mine);
    const changes: (readonly unknown[])[] = [];
    view.subscribe(() => changes.push(view.rows()));
    return { client, view, changes, requests, open };
  };
  const until = async (check: () => boolean, what: string) => {
    for (let i = 0; i < 200 && !check(); i++)
      await new Promise((r) => setTimeout(r, 10));
    assert.ok(check(), what);
  };

  test("a change shows at once, is confirmed by its txid, and reaches the owner's other tabs only", async () => {
    const ann = crypto.randomUUID();
    const bob = crypto.randomUUID();
    const tab1 = browser(ann);
    const tab2 = browser(ann);
    const other = browser(bob);
    try {
      await Promise.all([tab1.view.ready, tab2.view.ready, other.view.ready]);

      tab1.changes.length = 0;
      const id = crypto.randomUUID();
      const m = tab1.client.mutate(create, { id, title: "Buy milk" });
      await m.applied;
      assert.deepEqual(
        tab1.view.rows(),
        [{ id, title: "Buy milk", done: false, ownerId: ann }],
        "optimistic",
      );
      await m.done;
      assert.equal(m.status, "confirmed");
      assert.deepEqual(
        tab1.view.rows(),
        [{ id, title: "Buy milk", done: false, ownerId: ann }],
        "confirmed without a flicker",
      );
      assert.ok(
        tab1.changes.every((rows) => rows.length === 1),
        "the row never disappeared on the way",
      );
      await until(
        () => tab2.view.rows().length === 1,
        "the second tab gets it through the stream",
      );
      assert.deepEqual(
        other.view.rows(),
        [],
        "bob's shape doesn't include ann's todo",
      );

      const bad = tab1.client.mutate(rename, { id, title: "forbidden" });
      await bad.applied;
      assert.equal(
        (tab1.view.rows()[0] as { title: string }).title,
        "forbidden",
        "optimistic rename",
      );
      await assert.rejects(
        bad.done,
        (e) => e instanceof MutationRejected && e.code === "forbidden",
      );
      await until(
        () => (tab1.view.rows()[0] as { title: string }).title === "Buy milk",
        "rolled back",
      );

      await tab2.client.mutate(rename, { id, title: "Buy oat milk" }).done;
      await until(
        () =>
          (tab1.view.rows()[0] as { title: string }).title === "Buy oat milk",
        "a change from the other tab arrives",
      );
    } finally {
      for (const b of [tab1, tab2, other]) b.client.close()
      // Let aborted long-polls finish before the app and the database close.
      await new Promise((r) => setTimeout(r, 100));
    }
  });

  // electric() refuses rules that read other tables.
  if (source !== "electric")
  test("a change that makes the shape load again is confirmed by the load's snapshot, without waiting for a txid", async () => {
    const ann = crypto.randomUUID();
    const tab = browser(ann);
    const view = tab.client.shape(myItems);
    view.subscribe(() => {});
    try {
      await view.ready;
      const listId = crypto.randomUUID();
      const itemId = crypto.randomUUID();
      const t0 = Date.now();
      const m = tab.client.mutate(startList, { listId, itemId, title: "First" });
      await m.done;
      assert.equal(m.status, "confirmed");
      assert.ok(Date.now() - t0 < 2500, `confirmed in ${Date.now() - t0} ms, not after confirmTimeout`);
      assert.deepEqual(view.rows(), [{ id: itemId, listId, title: "First" }]);
    } finally {
      tab.client.close();
      await new Promise((r) => setTimeout(r, 100));
    }
  });

  test("eight shapes leave connections for mutations", { skip: transport === "electricTransport" && "one long-poll per shape" }, async () => {
    const ann = crypto.randomUUID();
    const b = browser(ann);
    try {
      const views = many.map((sh) => b.client.shape(sh));
      for (const v of views) v.subscribe(() => {});
      await Promise.all([b.view.ready, ...views.map((v) => v.ready)]);
      await new Promise((r) => setTimeout(r, 100));
      b.open.max = b.open.now;
      assert.equal(b.open.now, 1, "one live request for all nine shapes");
      const id = crypto.randomUUID();
      await b.client.mutate(create, { id, title: "Through" }).done;
      await until(() => views.every((v) => v.rows().length === 1), "every shape has the new row");
      assert.ok(b.open.max <= 3, `at most the live request, a mutation and a reload of it, got ${b.open.max}`);
    } finally {
      b.client.close();
      await new Promise((r) => setTimeout(r, 100));
    }
  });

  test("a reload shows the saved rows and resumes the stream, which brings what changed meanwhile", async () => {
    const ann = crypto.randomUUID();
    const storage = memoryStorage();
    const first = browser(ann, storage);
    const id = crypto.randomUUID();
    try {
      await first.view.ready;
      await first.client.mutate(create, { id, title: "Saved" }).done;
      await until(() => first.requests.some((u) => u.searchParams.get("offset") !== "-1"), "the stream moved past the first load");
      await new Promise((r) => setTimeout(r, 250));
      await first.client.saved();
    } finally {
      first.client.close();
    }
    // Meanwhile, from another device.
    const other = crypto.randomUUID();
    await sql.unsafe(`insert into todos (id, title, owner_id) values ($1, 'Elsewhere', $2)`, [other, ann]);

    const second = browser(ann, storage);
    try {
      await second.view.ready;
      assert.deepEqual(second.view.rows().map((r) => (r as { title: string }).title), ["Saved"], "from storage");
      await until(() => second.view.rows().length === 2, "the change made elsewhere arrives");
      const shapeRequests = second.requests.filter((u) => u.pathname.includes("/shape/"));
      assert.ok(shapeRequests.length > 0 && shapeRequests.every((u) => u.searchParams.get("offset") !== "-1"), "resumed, not loaded again");
    } finally {
      second.client.close();
      await new Promise((r) => setTimeout(r, 100));
    }
  });
});
}
