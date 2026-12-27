import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { Hono } from "hono";
import * as schema from "../db/schema.js";
import type { AppEnv } from "../env.js";
import { hostingRoutes } from "./hosting.js";

describe("hosting routes", () => {
  it("returns billing settings even when hosting CNAME is not configured", async () => {
    const app = new Hono<AppEnv>();
    const db = {
      query: {
        sites: {
          findFirst: async () => ({
            id: "site-1",
            hostingAutoPublish: true,
            hostingBillingEmail: "owner@example.com",
            hostingPaymentLinkUrl: "https://buy.stripe.com/test",
            hostingBillingStatus: "sent",
          }),
        },
        sitePublications: { findMany: async () => [] },
        siteDomains: { findMany: async () => [] },
      },
    };

    app.use("*", async (c, next) => {
      c.set("db", db as any);
      await next();
    });
    app.route("/api/sites", hostingRoutes);

    const response = await app.request("/api/sites/site-1/hosting");
    const payload = (await response.json()) as any;

    assert.equal(response.status, 200);
    assert.equal(payload.cnameTarget, null);
    assert.deepEqual(payload.settings, {
      hostingAutoPublish: true,
      hostingBillingEmail: "owner@example.com",
      hostingPaymentLinkUrl: "https://buy.stripe.com/test",
      hostingBillingStatus: "sent",
    });
  });

  it("returns the existing same-site domain when a re-add hits the hostname unique constraint", async () => {
    const originalEnv = { ...process.env };
    process.env.HOSTING_CNAME_TARGET = "hosting.example.com";
    process.env.CLOUDFLARE_ZONE_ID = "zone-1";
    process.env.CLOUDFLARE_API_TOKEN = "token-1";

    try {
      const existingDomain = {
        id: "domain-1",
        siteId: "site-1",
        hostname: "backup.example.com",
        cnameTarget: "hosting.example.com",
        status: "pending_dns",
      };
      const app = new Hono<AppEnv>();
      const db = {
        query: {
          sites: {
            findFirst: async () => ({ id: "site-1", url: "https://example.com" }),
          },
          sitePublications: { findFirst: async () => null },
          siteDomains: { findFirst: async () => existingDomain },
        },
        insert: () => ({
          values: () => ({
            returning: async () => {
              throw { code: "23505" };
            },
          }),
        }),
      };

      app.use("*", async (c, next) => {
        c.set("db", db as any);
        await next();
      });
      app.route("/api/sites", hostingRoutes);

      const response = await app.request(
        "/api/sites/site-1/domains",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ hostname: "backup.example.com" }),
        }
      );
      const payload = (await response.json()) as any;

      assert.equal(response.status, 200);
      assert.equal(payload.alreadyExists, true);
      assert.deepEqual(payload.domain, existingDomain);
    } finally {
      Object.assign(process.env, originalEnv);
    }
  });

  it("returns the existing same-site domain when Drizzle wraps a hostname unique constraint", async () => {
    const originalEnv = { ...process.env };
    process.env.HOSTING_CNAME_TARGET = "hosting.example.com";
    process.env.CLOUDFLARE_ZONE_ID = "zone-1";
    process.env.CLOUDFLARE_API_TOKEN = "token-1";

    try {
      const existingDomain = {
        id: "domain-1",
        siteId: "site-1",
        hostname: "backup.example.com",
        cnameTarget: "hosting.example.com",
        status: "pending_dns",
      };
      const app = new Hono<AppEnv>();
      const db = {
        query: {
          sites: {
            findFirst: async () => ({ id: "site-1", url: "https://example.com" }),
          },
          sitePublications: { findFirst: async () => null },
          siteDomains: { findFirst: async () => existingDomain },
        },
        insert: () => ({
          values: () => ({
            returning: async () => {
              throw new Error(
                'Failed query: insert into "site_domains" values (...) returning "id"\nparams: site-1,backup.example.com',
                { cause: { code: "23505", constraint_name: "site_domains_hostname_idx" } }
              );
            },
          }),
        }),
      };

      app.use("*", async (c, next) => {
        c.set("db", db as any);
        await next();
      });
      app.route("/api/sites", hostingRoutes);

      const response = await app.request(
        "/api/sites/site-1/domains",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ hostname: "backup.example.com" }),
        }
      );
      const payload = (await response.json()) as any;

      assert.equal(response.status, 200);
      assert.equal(payload.alreadyExists, true);
      assert.deepEqual(payload.domain, existingDomain);
    } finally {
      Object.assign(process.env, originalEnv);
    }
  });

  it("removes the local domain when Cloudflare custom hostname is already gone", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ success: false, errors: [{ message: "custom hostname not found" }] }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });

    const originalEnv = { ...process.env };
    process.env.CLOUDFLARE_ZONE_ID = "zone-1";
    process.env.CLOUDFLARE_API_TOKEN = "token-1";

    try {
      let deleted = false;
      const app = new Hono<AppEnv>();
      const db = {
        query: {
          siteDomains: {
            findFirst: async () => ({
              id: "domain-1",
              siteId: "site-1",
              hostname: "backup.example.com",
              cloudflareHostnameId: "cf-hostname-1",
            }),
          },
        },
        delete: () => ({
          where: async () => {
            deleted = true;
          },
        }),
      };

      app.use("*", async (c, next) => {
        c.set("db", db as any);
        await next();
      });
      app.route("/api/sites", hostingRoutes);

      const response = await app.request(
        "/api/sites/site-1/domains/domain-1",
        { method: "DELETE" }
      );
      const payload = (await response.json()) as any;

      assert.equal(response.status, 200);
      assert.equal(payload.success, true);
      assert.equal(deleted, true);
    } finally {
      globalThis.fetch = originalFetch;
      Object.assign(process.env, originalEnv);
    }
  });

  it("loads site hosting settings, publications and domains via one relational query and preserves 404", async () => {
    const publications = [
      { id: "pub-2", createdAt: "2026-02-01T00:00:00Z", crawl: { id: "crawl-2", status: "completed" } },
      { id: "pub-1", createdAt: "2026-01-01T00:00:00Z", crawl: { id: "crawl-1", status: "completed" } },
    ];
    const domains = [
      { id: "dom-1", hostname: "a.example.com", activePublication: { id: "pub-2" } },
    ];
    let receivedConfig: any = null;
    let findFirstCalls = 0;

    const app = new Hono<AppEnv>();
    const db = {
      query: {
        sites: {
          findFirst: async (config: any) => {
            findFirstCalls += 1;
            receivedConfig = config;
            if (findFirstCalls === 2) return null;
            return {
              id: "site-1",
              hostingAutoPublish: false,
              hostingBillingEmail: "billing@example.com",
              hostingPaymentLinkUrl: null,
              hostingBillingStatus: "paid",
              publications,
              domains,
            };
          },
        },
        sitePublications: {
          findMany: async () => {
            throw new Error("should not query sitePublications separately");
          },
        },
        siteDomains: {
          findMany: async () => {
            throw new Error("should not query siteDomains separately");
          },
        },
      },
    };

    app.use("*", async (c, next) => {
      c.set("db", db as any);
      await next();
    });
    app.route("/api/sites", hostingRoutes);

    const ok = await app.request("/api/sites/site-1/hosting");
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as any;
    assert.equal(findFirstCalls, 1);
    assert.deepEqual(body.publications, publications);
    assert.deepEqual(body.domains, domains);
    assert.deepEqual(body.settings, {
      hostingAutoPublish: false,
      hostingBillingEmail: "billing@example.com",
      hostingPaymentLinkUrl: null,
      hostingBillingStatus: "paid",
    });
    assert.ok(receivedConfig?.with?.publications?.with?.crawl);
    assert.ok(receivedConfig?.with?.domains?.with?.activePublication);

    const missing = await app.request("/api/sites/missing/hosting");
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: "Site not found" });

    // Confirm Drizzle compiles the relational query into a single SQL statement using lateral json_agg subqueries.
    const compiled = drizzle
      .mock({ schema })
      .query.sites.findFirst({
        where: eq(schema.sites.id, "00000000-0000-0000-0000-000000000001"),
        columns: {
          id: true,
          hostingAutoPublish: true,
          hostingBillingEmail: true,
          hostingPaymentLinkUrl: true,
          hostingBillingStatus: true,
        },
        with: {
          publications: {
            orderBy: desc(schema.sitePublications.createdAt),
            with: { crawl: true },
          },
          domains: {
            orderBy: desc(schema.siteDomains.createdAt),
            with: { activePublication: true },
          },
        },
      })
      .toSQL();
    assert.match(compiled.sql, /left join lateral/i);
    assert.match(compiled.sql, /json_agg/i);
    assert.doesNotMatch(compiled.sql, /"redirects_csv"/i);
  });
});
