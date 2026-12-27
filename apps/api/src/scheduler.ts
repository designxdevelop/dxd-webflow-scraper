import { and, eq, exists, inArray, lte, sql } from "drizzle-orm";
import type { Database } from "./db/client.js";
import { crawls, sitePublications, sites } from "./db/schema.js";
import { getNextScheduledAt } from "./routes/sites.utils.js";

export const ACTIVE_CRAWL_STATUSES = ["pending", "running", "archiving", "uploading"] as const;
export const ACTIVE_PUBLICATION_STATUSES = ["pending", "publishing"] as const;

export function buildOutstandingWorkProbeQuery(db: Database) {
  const crawlProbe = db
    .select({ one: sql`1` })
    .from(crawls)
    .where(inArray(crawls.status, [...ACTIVE_CRAWL_STATUSES]));
  const publicationProbe = db
    .select({ one: sql`1` })
    .from(sitePublications)
    .where(inArray(sitePublications.status, [...ACTIVE_PUBLICATION_STATUSES]));

  return sql`select (${exists(crawlProbe)} or ${exists(publicationProbe)}) as "hasWork"`;
}

export async function hasOutstandingWork(db: Database): Promise<boolean> {
  const result = await db.execute<{ hasWork: boolean }>(buildOutstandingWorkProbeQuery(db));
  const rows = Array.isArray(result)
    ? result
    : ((result as { rows?: Array<{ hasWork?: unknown }> }).rows ?? []);
  return Boolean(rows[0]?.hasWork);
}

/**
 * Cron tick (every 5 minutes): create crawls for due schedules, then wake the crawler if any
 * work is outstanding. Waking a running container just renews its activity timeout; waking
 * it when a row is stuck "running" restarts it, and the new instance fails the orphan.
 */
export async function runScheduledTick(db: Database, kick: () => Promise<void>): Promise<void> {
  const now = new Date();
  const dueSites = await db.query.sites.findMany({
    where: and(eq(sites.scheduleEnabled, true), lte(sites.nextScheduledAt, now)),
  });

  for (const site of dueSites) {
    // Compare-and-set so overlapping ticks can't schedule the same run twice.
    const claimed = await db
      .update(sites)
      .set({ nextScheduledAt: getNextScheduledAt(true, site.scheduleCron) })
      .where(and(eq(sites.id, site.id), eq(sites.nextScheduledAt, site.nextScheduledAt!)))
      .returning({ id: sites.id });
    if (claimed.length === 0) continue;

    const existing = await db.query.crawls.findFirst({
      where: and(eq(crawls.siteId, site.id), inArray(crawls.status, [...ACTIVE_CRAWL_STATUSES])),
    });
    if (existing) {
      console.log(`[Scheduler] Skipping ${site.name}; crawl already ${existing.status}`);
      continue;
    }

    await db.insert(crawls).values({ siteId: site.id, status: "pending" });
    console.log(`[Scheduler] Queued scheduled crawl for ${site.name}`);
  }

  if (await hasOutstandingWork(db)) {
    await kick();
  }
}
