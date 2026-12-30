import assert from "node:assert/strict";
import { it } from "node:test";
import { crawlerEnv } from "./crawler-env.js";

const env = {
  CRAWLER_DATABASE_URL: "test-db",
  KITESURF_BROWSER: {},
  CRAWL_PAGE_ASSET_CONCURRENCY: "6",
  CRAWL_KITESURF_ACCOUNT_ID: "test-account",
  CRAWL_KITESURF_API_TOKEN: "test-token",
  CRAWL_KITESURF_HOSTS: "example.com",
  CRAWL_KITESURF_MAX_PAGES: "2",
  CRAWL_KITESURF_UNKNOWN: "ignored",
  CLOUDFLARE_API_TOKEN: "unrelated-secret",
};

it("withholds Kitesurf settings and credentials unless an explicit mode is selected", () => {
  for (const mode of [undefined, "", "true", "disabled"]) {
    assert.deepEqual(crawlerEnv({ ...env, CRAWL_KITESURF_MODE: mode }, "crawl1"), {
      DATABASE_URL: "test-db",
      CRAWL_PAGE_ASSET_CONCURRENCY: "6",
      CRAWL_ID: "crawl1",
    });
  }
});

it("uses the private Browser Run binding without forwarding any Cloudflare credentials", () => {
  for (const mode of ["compare", "prefer"]) {
    const vars = crawlerEnv({ ...env, CRAWL_KITESURF_MODE: mode });
    assert.equal(vars.CRAWL_KITESURF_MODE, mode);
    assert.equal(vars.CRAWL_KITESURF_BINDING, "1");
    assert.equal(vars.CRAWL_KITESURF_API_TOKEN, undefined);
    assert.equal(vars.CRAWL_KITESURF_ACCOUNT_ID, undefined);
    assert.equal(vars.CRAWL_KITESURF_HOSTS, "example.com");
    assert.equal(vars.CRAWL_KITESURF_MAX_PAGES, "2");
    assert.equal(vars.CRAWL_KITESURF_UNKNOWN, undefined);
    assert.equal(vars.CLOUDFLARE_API_TOKEN, undefined);
  }
});


it("uses local Chromium if the binding is missing", () => {
  const vars = crawlerEnv({ ...env, KITESURF_BROWSER: undefined, CRAWL_KITESURF_MODE: "prefer" });
  assert.equal(vars.CRAWL_KITESURF_BINDING, undefined);
  assert.equal(vars.CRAWL_KITESURF_MODE, undefined);
});
