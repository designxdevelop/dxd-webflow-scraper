import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import type { Browser } from "playwright";
import { AssetDownloader } from "./asset-downloader.js";
import { crawlSite } from "./crawler.js";
import { createKitesurfRenderer, type KitesurfRenderer } from "./kitesurf.js";
import { runWithLogCallback } from "./logger.js";
import { processPage } from "./page-processor.js";

const url = "https://example.com/about";
const env = { CRAWL_KITESURF_MODE: "prefer", CRAWL_KITESURF_BINDING: "1" };
const source = '<html data-wf-page="1"><body>Intro<img data-src="/hero.jpg"></body></html>';
const remoteHtml = '<html data-wf-page="1"><body>Intro Kitesurf<img src="/hero.jpg"></body></html>';
const localHtml = '<html data-wf-page="1"><body>Intro Chromium<a href="/contact">Contact</a>' +
  '<img src="/hero.jpg"><img src="https://cdn.example.com/cover.png"></body></html>';
const originalFetch = globalThis.fetch;

afterEach(() => { globalThis.fetch = originalFetch; });

function content(result = remoteHtml, meta = {}) {
  return Response.json({ success: true, result, meta: { status: 200, finalUrl: url, ...meta } });
}

async function processSample(kitesurf: KitesurfRenderer | undefined, response?: Response, signal?: AbortSignal) {
  const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "dxd-kitesurf-"));
  const assets = new AssetDownloader(outputDir);
  const downloads: string[] = [];
  const logs: string[] = [];
  let launches = 0;
  globalThis.fetch = async () => response ?? new Response(source, { headers: { "content-type": "text/html" } });
  const page = {
    setDefaultNavigationTimeout() {}, setDefaultTimeout() {}, on() {}, removeListener() {},
    async goto() {}, async waitForSelector() {}, async waitForLoadState() {}, async waitForTimeout() {},
    async evaluate() { return []; }, async content() { return localHtml; }, async close() {},
  };
  const context = { newPage: async () => page, async close() {} };
  try {
    await assets.init();
    assets.downloadAsset = async src => {
      downloads.push(src);
      return "/image.png";
    };
    const result = await runWithLogCallback((_, message) => { logs.push(message); }, () =>
      processPage({
        url, outputDir, assets, signal, kitesurf,
        browser: async () => {
          launches++;
          return { newContext: async () => context } as unknown as Browser;
        },
      }),
    );
    const saved = await fs.readFile(path.join(outputDir, result.relativePath), "utf8");
    return { saved, result, launches, downloads, logs: logs.join("\n") };
  } finally {
    assets.dispose();
    await fs.rm(outputDir, { recursive: true, force: true });
  }
}

describe("Kitesurf rendering", () => {
  it("requires a mode, a binding and a valid page limit, with an optional site restriction", () => {
    for (const changes of [
      { CRAWL_KITESURF_MODE: "off" }, { CRAWL_KITESURF_MODE: "true" },
      { CRAWL_KITESURF_BINDING: undefined }, { CRAWL_KITESURF_HOSTS: "other.example.com" },
      { CRAWL_KITESURF_MAX_PAGES: "0" }, { CRAWL_KITESURF_MAX_PAGES: "1.5" },
    ]) assert.equal(createKitesurfRenderer(url, { ...env, ...changes }), undefined);
  });

  it("prefers the private binding on every eligible page without credentials or a Chromium launch", async () => {
    const requests: Request[] = [];
    const renderer = createKitesurfRenderer(url, env, async request => {
      requests.push(request);
      return content(remoteHtml, { finalUrl: await request.text() });
    })!;
    const sample = await processSample(renderer);
    assert.equal(sample.launches, 0);
    assert.equal(sample.result.kitesurf, "archived");
    assert.match(sample.saved, /Kitesurf/);
    assert.match(sample.saved, /src="\/image.png"/);
    assert.deepEqual(sample.downloads, ["https://example.com/hero.jpg"]);
    assert.equal(await renderer.capture(url + "-two", source), remoteHtml);
    assert.equal(requests.length, 2);
    for (const request of requests) {
      assert.equal(request.url, "http://kitesurf.internal/content");
      assert.equal(request.method, "POST");
      assert.equal(request.headers.get("X-DXD-Crawler"), "kitesurf");
      assert.equal(request.headers.has("Authorization"), false);
      assert.equal(request.redirect, "error");
    }
  });

  it("archives a mixed sitemap without starting Chromium and counts the selected engines", async () => {
    const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "dxd-kitesurf-site-"));
    const settings = { ...env, CRAWL_KITESURF_HOSTS: "example.com", CRAWL_KITESURF_MAX_PAGES: "2" };
    const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
    const calls: string[] = [];
    const pages = [url, url + "-two", url + "-static"];
    const html = (body: string) => new Response(body, { headers: { "content-type": "text/html" } });
    globalThis.fetch = async input => {
      if (input instanceof Request && input.url === "http://kitesurf.internal/content") {
        const page = await input.text();
        calls.push(page);
        return content('<html data-wf-page="1"><body>Rendered page</body></html>', { finalUrl: page });
      }
      if (String(input) === "https://example.com/sitemap.xml") {
        return new Response("<urlset>" + pages.map(page => `<url><loc>${page}</loc></url>`).join("") + "</urlset>");
      }
      if (String(input) === pages[2]) return html("<main>Static page</main>");
      if (pages.includes(String(input))) return html('<html data-wf-page="1"><body><div data-src="/lazy">Intro</div></body></html>');
      throw new Error("Unexpected request in mixed crawl");
    };
    try {
      Object.assign(process.env, settings);
      const result = await crawlSite({ baseUrl: "https://example.com", outputDir, concurrency: 2, onLog() {} });
      assert.equal(result.succeeded, 3);
      assert.equal(result.failed, 0);
      assert.equal(result.staticPages, 1);
      assert.equal(result.kitesurfPages, 2);
      assert.deepEqual(calls.sort(), pages.slice(0, 2));
      assert.match(await fs.readFile(path.join(outputDir, "about/index.html"), "utf8"), /Rendered page/);
      assert.match(await fs.readFile(path.join(outputDir, "about-static/index.html"), "utf8"), /Static page/);
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await fs.rm(outputDir, { recursive: true, force: true });
    }
  });

  it("scopes to the current site and prevents duplicate or excess attempts across concurrent pages", async () => {
    let calls = 0;
    const renderer = createKitesurfRenderer(url, {
      ...env, CRAWL_KITESURF_HOSTS: "example.com, other.example.com", CRAWL_KITESURF_MAX_PAGES: "2",
    }, async request => {
      calls++;
      return content(remoteHtml, { finalUrl: await request.text() });
    })!;
    for (const input of [
      "https://other.example.com", "http://example.com", "https://user:password@example.com/",
      "https://example.com:8000/", url + "?q=private", url + "#fragment",
    ]) assert.equal(await renderer.capture(input, source), null);
    assert.equal(calls, 0);
    await Promise.all([url, url, url + "-two", url + "-three"].map(input => renderer.capture(input, source)));
    assert.equal(calls, 2);
  });

  it("keeps rejected fetches, redirects, non-Webflow pages and complex runtimes on Chromium", async () => {
    let calls = 0;
    const headers = { "content-type": "text/html" };
    const redirect = new Response(source, { headers });
    Object.defineProperty(redirect, "redirected", { value: true });
    for (const response of [
      new Response(source, { status: 403, headers }), new Response(source), redirect,
      new Response(source.replace("data-wf-page", "data-other"), { headers }),
      new Response(source.replace("Intro", "<script>import('/app.js')</script>"), { headers }),
      new Response(source.replace("Intro", "<input type=password>"), { headers }),
      new Response(source.replace("Intro", "<video></video>"), { headers }),
    ]) {
      const renderer = createKitesurfRenderer(url, env, async () => { calls++; return content(); });
      const sample = await processSample(renderer, response);
      assert.equal(sample.launches, 1);
      assert.match(sample.saved, /Chromium/);
    }
    assert.equal(calls, 0);
  });

  it("compares one page by default and keeps the local archive intact", async () => {
    const renderer = createKitesurfRenderer(url, { ...env, CRAWL_KITESURF_MODE: "compare" }, async () => content())!;
    const sample = await processSample(renderer);
    assert.equal(sample.result.kitesurf, "compared");
    assert.equal(sample.launches, 1);
    assert.match(sample.saved, /Chromium/);
    assert.doesNotMatch(sample.saved, /Kitesurf/);
    assert.match(sample.logs, /missing assets=1\/2, missing links=1\/1, text matches=false/);
    assert.equal(await renderer.capture(url + "-two", source), null);
  });

  it("falls back on errors, redirects, changed pages and lost content", async () => {
    for (const response of [
      new Response(null, { status: 429 }), new Response("malformed"),
      new Response("{}", { headers: { "Content-Length": "9000000" } }),
      content(remoteHtml, { headers: { "content-type": "application/pdf" } }),
      content(remoteHtml, { status: 503 }), content(remoteHtml, { finalUrl: url + "/login" }),
      content(remoteHtml, { redirectChain: [] }), content(remoteHtml.replace('page="1"', 'page="2"')),
      content(remoteHtml.replace("Intro Kitesurf", "<input type=password>Sign in")),
      content(remoteHtml.replace("Intro Kitesurf", "<canvas></canvas>Unsupported")),
      content(remoteHtml.replace("Intro Kitesurf", "<script>window.ready=false</script>")),
      content(remoteHtml.replace('<img src="/hero.jpg">', "")),
      content(remoteHtml.replace('src="/hero.jpg"', 'src="/placeholder.jpg" data-src="/hero.jpg"')),
      content(remoteHtml.replace("Intro Kitesurf", "Hi")),
      content(remoteHtml.replace("Intro", '<script id="dxd-kitesurf-trigger"></script>Intro')),
    ]) {
      const sample = await processSample(createKitesurfRenderer(url, env, async () => response));
      assert.equal(sample.result.kitesurf, undefined);
      assert.equal(sample.launches, 1);
      assert.match(sample.saved, /Chromium/);
    }
  });

  it("stops after two consecutive transport failures and omits binding errors from logs", async () => {
    let calls = 0;
    const renderer = createKitesurfRenderer(url, env, async () => {
      calls++;
      throw new Error("private exception");
    })!;
    const sample = await processSample(renderer);
    assert.equal(sample.launches, 1);
    assert.doesNotMatch(sample.logs, /private exception/);
    await renderer.capture(url + "-two", source);
    await renderer.capture(url + "-three", source);
    assert.equal(calls, 2);
  });

  it("propagates cancellation without launching Chromium", async () => {
    const controller = new AbortController();
    const renderer = createKitesurfRenderer(url, env, async request => {
      controller.abort();
      request.signal.throwIfAborted();
      return content();
    });
    await assert.rejects(processSample(renderer, undefined, controller.signal), /Crawl cancelled/);
  });
});
