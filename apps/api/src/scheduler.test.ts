import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "./db/schema.js";
import {
  ACTIVE_CRAWL_STATUSES,
  ACTIVE_PUBLICATION_STATUSES,
  buildOutstandingWorkProbeQuery,
  hasOutstandingWork,
  runScheduledTick,
} from "./scheduler.js";

describe("scheduler", () => {
  it("combines crawl and publication probes into one EXISTS statement covering all active states", () => {
    const mockDb = drizzle.mock({ schema });
    const query = buildOutstandingWorkProbeQuery(mockDb as any);
    const compiled = new PgDialect().sqlToQuery(query);

    const existsMatches = compiled.sql.match(/\bexists\s*\(/gi) ?? [];
    assert.equal(existsMatches.length, 2, compiled.sql);
    assert.match(compiled.sql, /from "crawls"/i);
    assert.match(compiled.sql, /from "site_publications"/i);
    assert.deepEqual(compiled.params, [
      ...ACTIVE_CRAWL_STATUSES,
      ...ACTIVE_PUBLICATION_STATUSES,
    ]);
  });

  it("executes a single probe and wakes crawler only when outstanding work exists", async () => {
    for (const hasWork of [true, false]) {
      let executeCalls = 0;
      let kickCalls = 0;
      const mockDb = drizzle.mock({ schema });
      const db = {
        query: {
          sites: { findMany: async () => [] },
          crawls: {
            findFirst: async () => {
              throw new Error("should not run separate crawl probe");
            },
          },
          sitePublications: {
            findFirst: async () => {
              throw new Error("should not run separate publication probe");
            },
          },
        },
        select: mockDb.select.bind(mockDb),
        execute: async () => {
          executeCalls += 1;
          return [{ hasWork }];
        },
      };

      await runScheduledTick(db as any, async () => {
        kickCalls += 1;
      });

      assert.equal(executeCalls, 1);
      assert.equal(kickCalls, hasWork ? 1 : 0);
    }
  });

  it("handles both array and { rows } execute shapes for hasOutstandingWork", async () => {
    const mockDb = drizzle.mock({ schema });
    const arrayDb = {
      select: mockDb.select.bind(mockDb),
      execute: async () => [{ hasWork: true }],
    };
    const rowsDb = {
      select: mockDb.select.bind(mockDb),
      execute: async () => ({ rows: [{ hasWork: true }] }),
    };
    const emptyDb = {
      select: mockDb.select.bind(mockDb),
      execute: async () => [],
    };

    assert.equal(await hasOutstandingWork(arrayDb as any), true);
    assert.equal(await hasOutstandingWork(rowsDb as any), true);
    assert.equal(await hasOutstandingWork(emptyDb as any), false);
  });

  it("preserves compare-and-set claims, skips duplicate active crawls, and queues new crawls", async () => {
    const mockDb = drizzle.mock({ schema });
    const dueSites = [
      { id: "site-lost-cas", name: "Lost CAS", scheduleCron: "0 0 * * *", nextScheduledAt: new Date("2026-01-01T00:00:00Z") },
      { id: "site-active", name: "Already Active", scheduleCron: "0 0 * * *", nextScheduledAt: new Date("2026-01-01T00:00:00Z") },
      { id: "site-due", name: "Due Site", scheduleCron: "0 0 * * *", nextScheduledAt: new Date("2026-01-01T00:00:00Z") },
    ];
    let casStep = 0;
    let existingChecks = 0;
    const inserted: Array<{ siteId: string; status: string }> = [];
    let kickCalls = 0;

    const db = {
      query: {
        sites: { findMany: async () => dueSites },
        crawls: {
          findFirst: async () => {
            existingChecks += 1;
            return existingChecks === 1 ? { id: "c-running", status: "running" } : null;
          },
        },
      },
      update: () => ({
        set: () => ({
          where: () => ({
            returning: async () => {
              const current = dueSites[casStep++];
              return current.id === "site-lost-cas" ? [] : [{ id: current.id }];
            },
          }),
        }),
      }),
      insert: () => ({
        values: async (val: { siteId: string; status: string }) => {
          inserted.push(val);
        },
      }),
      select: mockDb.select.bind(mockDb),
      execute: async () => [{ hasWork: true }],
    };

    await runScheduledTick(db as any, async () => {
      kickCalls += 1;
    });

    assert.equal(existingChecks, 2);
    assert.deepEqual(inserted, [{ siteId: "site-due", status: "pending" }]);
    assert.equal(kickCalls, 1);
  });

  it("propagates probe and kick failures instead of swallowing errors", async () => {
    const mockDb = drizzle.mock({ schema });
    const failingProbeDb = {
      query: { sites: { findMany: async () => [] } },
      select: mockDb.select.bind(mockDb),
      execute: async () => {
        throw new Error("db timeout");
      },
    };
    await assert.rejects(() => runScheduledTick(failingProbeDb as any, async () => {}), /db timeout/);

    const okProbeDb = {
      query: { sites: { findMany: async () => [] } },
      select: mockDb.select.bind(mockDb),
      execute: async () => [{ hasWork: true }],
    };
    await assert.rejects(
      () =>
        runScheduledTick(okProbeDb as any, async () => {
          throw new Error("container wake failed");
        }),
      /container wake failed/,
    );
  });
});
