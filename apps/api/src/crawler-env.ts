// Only pass the queue flag, storage settings and crawler tuning knobs to the container.
const PASSTHROUGH = /^(CRAWLER_OWNS_QUEUE|STORAGE_TYPE|R2_|AWS_|CRAWL_(?!KITESURF_)|ARCHIVE_|ASSET_|MAX_SITE_CONCURRENCY)/;

export function crawlerEnv(env: Record<string, unknown> & { CRAWLER_DATABASE_URL: string }, crawlId?: string) {
  const vars: Record<string, string> = { DATABASE_URL: env.CRAWLER_DATABASE_URL };
  for (const [key, value] of Object.entries(env)) {
    if (PASSTHROUGH.test(key) && typeof value === "string") vars[key] = value;
  }
  if (crawlId) vars.CRAWL_ID = crawlId;

  const mode = env.CRAWL_KITESURF_MODE;
  if ((mode === "compare" || mode === "prefer") && env.KITESURF_BROWSER) {
    vars.CRAWL_KITESURF_BINDING = "1";
    for (const suffix of ["MODE", "HOSTS", "MAX_PAGES"]) {
      const key = `CRAWL_KITESURF_${suffix}`;
      const value = env[key];
      if (typeof value === "string") vars[key] = value;
    }
  }
  return vars;
}
