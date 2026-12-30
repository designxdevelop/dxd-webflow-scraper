import { it } from "node:test";
import assert from "node:assert/strict";
import { renderKitesurf } from "./kitesurf.js";

const url = "http://kitesurf.internal/content";
const body = "https://example.com/demo";
const headers = { "X-DXD-Crawler": "kitesurf" };

it("restricts the container intercept to private, credential-free requests for public pages", async () => {
  const calls: string[] = [];
  const browser = {
    async quickAction(action: string, options: BrowserRunContentOptions & { browser: string }) {
      assert.equal(action, "content");
      assert.equal(options.browser, "kitesurf");
      assert.equal(options.cacheTTL, 0);
      assert.equal(options.cookies, undefined);
      assert.equal(options.setExtraHTTPHeaders, undefined);
      assert.equal(options.addScriptTag?.[0]?.id, "dxd-kitesurf-trigger");
      assert.ok("url" in options);
      calls.push(options.url);
      return new Response("rendered");
    },
  };
  const env = { CRAWL_KITESURF_MODE: "prefer", KITESURF_BROWSER: browser };
  const init = { method: "POST", headers, body };
  for (const request of [
    new Request(url, { headers }),
    new Request(url, { ...init, headers: {} }),
    new Request(url, { ...init, headers: { ...headers, Origin: "https://example.org" } }),
    new Request(url + "/other", init),
    new Request("https://example.org/content", init),
  ]) {
    assert.equal((await renderKitesurf(request, env)).status, 404);
  }
  for (const input of ["invalid", "http://example.com/", "https://user:pass@example.com/",
    "https://127.0.0.1/", "https://[::1]/", "https://host.internal/", body+"?token=private", body+"#hash"]) {
    assert.equal((await renderKitesurf(new Request(url, { ...init, body: input }), env)).status, 400);
  }
  const request = new Request(url, { ...init, headers: { ...headers, Cookie: "ignore-me" } });
  assert.equal((await renderKitesurf(request, { ...env, CRAWL_KITESURF_MODE: "off" })).status, 404);
  assert.equal((await renderKitesurf(request, { CRAWL_KITESURF_MODE: "prefer" })).status, 404);
  assert.equal((await renderKitesurf(request, env)).status, 200);
  assert.deepEqual(calls, [body]);
});
