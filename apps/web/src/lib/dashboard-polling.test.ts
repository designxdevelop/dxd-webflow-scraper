import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ACTIVE_CRAWLS_POLL_MS,
  ACTIVE_SITES_POLL_MS,
  IDLE_POLL_MS,
  dashboardCrawlsPollInterval,
  dashboardSitesPollInterval,
  hasActiveOrUncertainDashboardWork,
} from "./dashboard-polling";

const fastStatuses = ["pending", "running", "archiving", "uploading", "unknown-future-phase"];

describe("dashboard adaptive polling", () => {
  it("backs off both feeds to 30s when all sites and recent crawls are idle", () => {
    const idleInput = {
      sitesStatus: "success",
      crawlsStatus: "success",
      sitesData: {
        sites: [
          { lastCrawl: null },
          { lastCrawl: { status: "completed" } },
          { lastCrawl: { status: "timed_out" } },
          { lastCrawl: { status: "failed" } },
          { lastCrawl: { status: "cancelled" } },
        ],
      },
      crawlsData: {
        crawls: [{ status: "completed" }, { status: "failed" }, { status: "cancelled" }],
      },
    };

    assert.equal(hasActiveOrUncertainDashboardWork(idleInput), false);
    assert.equal(dashboardSitesPollInterval(idleInput), IDLE_POLL_MS);
    assert.equal(dashboardCrawlsPollInterval(idleInput), IDLE_POLL_MS);
  });

  it("backs off to 30s when there are no sites or crawls yet after initial load", () => {
    const emptyIdle = {
      sitesStatus: "success",
      crawlsStatus: "success",
      sitesData: { sites: [] },
      crawlsData: { crawls: [] },
    };

    assert.equal(dashboardSitesPollInterval(emptyIdle), IDLE_POLL_MS);
    assert.equal(dashboardCrawlsPollInterval(emptyIdle), IDLE_POLL_MS);
  });

  it("keeps fast polling for every active status on any site's last crawl", () => {
    for (const status of fastStatuses) {
      const input = {
        sitesStatus: "success",
        crawlsStatus: "success",
        sitesData: { sites: [{ lastCrawl: { status: "completed" } }, { lastCrawl: { status } }] },
        crawlsData: { crawls: [{ status: "completed" }] },
      };
      assert.equal(dashboardSitesPollInterval(input), ACTIVE_SITES_POLL_MS);
      assert.equal(dashboardCrawlsPollInterval(input), ACTIVE_CRAWLS_POLL_MS);
    }
  });

  it("keeps fast polling for every active status in the recent crawls list", () => {
    for (const status of fastStatuses) {
      const input = {
        sitesStatus: "success",
        crawlsStatus: "success",
        sitesData: { sites: [{ lastCrawl: { status: "completed" } }] },
        crawlsData: { crawls: [{ status: "completed" }, { status }] },
      };
      assert.equal(dashboardSitesPollInterval(input), ACTIVE_SITES_POLL_MS);
      assert.equal(dashboardCrawlsPollInterval(input), ACTIVE_CRAWLS_POLL_MS);
    }
  });

  it("keeps fast polling on uncertainty (unloaded, errored, or missing status)", () => {
    const uncertainCases = [
      {},
      { sitesData: { sites: [] }, sitesStatus: "success" },
      { crawlsData: { crawls: [] }, crawlsStatus: "success" },
      {
        sitesData: { sites: [] },
        crawlsData: { crawls: [] },
        sitesStatus: "error",
        crawlsStatus: "success",
      },
      {
        sitesData: { sites: [] },
        crawlsData: { crawls: [] },
        sitesStatus: "success",
        crawlsStatus: "pending",
      },
      {
        sitesData: { sites: [{ lastCrawl: { status: null } }] },
        crawlsData: { crawls: [] },
        sitesStatus: "success",
        crawlsStatus: "success",
      },
      {
        sitesData: { sites: [] },
        crawlsData: { crawls: [{ status: "" }] },
        sitesStatus: "success",
        crawlsStatus: "success",
      },
    ];

    for (const input of uncertainCases) {
      assert.equal(dashboardSitesPollInterval(input), ACTIVE_SITES_POLL_MS);
      assert.equal(dashboardCrawlsPollInterval(input), ACTIVE_CRAWLS_POLL_MS);
    }
  });
});
