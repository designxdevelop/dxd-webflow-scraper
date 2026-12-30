import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crawlSite } from "@dxd/scraper";

// Loopback is ineligible for Browser Run. A lazy page must start local Chromium
// in prefer mode and save the DOM after the script ran.
process.env.CRAWL_KITESURF_MODE = "prefer";
process.env.CRAWL_KITESURF_BINDING = "1";
const outputDir = await mkdtemp(join(tmpdir(), "chromium-smoke-"));
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const { origin, pathname } = new URL(request.url);
    if (pathname === "/sitemap.xml") {
      return new Response(`<urlset><url><loc>${origin}/</loc></url></urlset>`);
    }
    if (pathname !== "/") return new Response(null, { status: 404 });
    return new Response(
      '<html data-wf-page="test"><main data-src="lazy"></main>' +
        '<script>document.querySelector("main").textContent = "Rendered"</script></html>',
      { headers: { "Content-Type": "text/html" } },
    );
  },
});

try {
  const result = await crawlSite({ baseUrl: server.url.href, outputDir, concurrency: 1 });
  assert.equal(result.succeeded, 1);
  assert.equal(result.failed, 0);
  assert.match(await readFile(join(outputDir, "index.html"), "utf8"), />Rendered<\/main>/);
} finally {
  await server.stop(true);
  await rm(outputDir, { recursive: true, force: true });
}
