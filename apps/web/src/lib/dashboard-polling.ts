export const ACTIVE_CRAWL_STATUSES = new Set([
  "pending",
  "running",
  "archiving",
  "uploading",
]);

export const IDLE_POLL_MS = 30_000;
export const ACTIVE_SITES_POLL_MS = 10_000;
export const ACTIVE_CRAWLS_POLL_MS = 5_000;

export interface DashboardActivityInput {
  sitesData?: {
    sites: Array<{ lastCrawl?: { status?: string | null } | null }>;
  };
  crawlsData?: {
    crawls: Array<{ status?: string | null }>;
  };
  sitesStatus?: string;
  crawlsStatus?: string;
}

/**
 * Returns true when any site's last crawl or recent crawl is active, or when either
 * dashboard query is unsettled/errored/missing status. Failing safe to active keeps
 * fast polling whenever state is active or uncertain.
 */
export function hasActiveOrUncertainDashboardWork({
  sitesData,
  crawlsData,
  sitesStatus,
  crawlsStatus,
}: DashboardActivityInput): boolean {
  if (!sitesData || !crawlsData) return true;
  if (sitesStatus && sitesStatus !== "success") return true;
  if (crawlsStatus && crawlsStatus !== "success") return true;

  for (const site of sitesData.sites) {
    if (!site.lastCrawl) continue;
    const status = site.lastCrawl.status;
    if (!status || ACTIVE_CRAWL_STATUSES.has(status)) {
      return true;
    }
  }

  for (const crawl of crawlsData.crawls) {
    const status = crawl.status;
    if (!status || ACTIVE_CRAWL_STATUSES.has(status)) {
      return true;
    }
  }

  return false;
}

export function dashboardSitesPollInterval(input: DashboardActivityInput): number {
  return hasActiveOrUncertainDashboardWork(input) ? ACTIVE_SITES_POLL_MS : IDLE_POLL_MS;
}

export function dashboardCrawlsPollInterval(input: DashboardActivityInput): number {
  return hasActiveOrUncertainDashboardWork(input) ? ACTIVE_CRAWLS_POLL_MS : IDLE_POLL_MS;
}
