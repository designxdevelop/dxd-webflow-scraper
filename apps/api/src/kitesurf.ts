type ContentBrowser = {
  quickAction(action: "content", options: BrowserRunContentOptions & { browser: "kitesurf" }): Promise<Response>;
};

// Trigger viewport-based loaders. Remove the helper so it never runs in the saved site.
const loadMedia = `
  document.currentScript.remove();
  (() => {
    const height = document.documentElement.scrollHeight;
    let step = 0;
    const timer = setInterval(() => {
      window.scrollTo(0, height * ++step / 10);
      if (step === 10) {
        clearInterval(timer);
        setTimeout(() => window.scrollTo(0, 0), 50);
      }
    }, 50);
  })();
`;

/** Private container intercept. A page running in Chromium cannot issue this POST
 * with a custom header and no Origin. Never forward inbound cookies or headers. */
export async function renderKitesurf(
  request: Request,
  env: { KITESURF_BROWSER?: ContentBrowser; CRAWL_KITESURF_MODE?: string },
): Promise<Response> {
  if (
    (env.CRAWL_KITESURF_MODE !== "prefer" && env.CRAWL_KITESURF_MODE !== "compare") ||
    !env.KITESURF_BROWSER ||
    request.method !== "POST" ||
    request.url !== "http://kitesurf.internal/content" ||
    request.headers.get("X-DXD-Crawler") !== "kitesurf" ||
    request.headers.has("Origin")
  ) {
    return new Response("Not found", { status: 404 });
  }

  const target = URL.parse(await request.text());
  if (!target || target.protocol !== "https:" || target.username || target.password ||
      target.port || target.search || target.hash || !target.hostname.includes(".") ||
      target.hostname.startsWith("[") || /^[\d.]+$/.test(target.hostname) ||
      /\.(localhost|internal|local|lan|home|arpa|onion)\.?$/i.test(target.hostname)) {
    return new Response("Invalid page URL", { status: 400 });
  }

  return env.KITESURF_BROWSER.quickAction("content", {
    browser: "kitesurf",
    url: target.href,
    cacheTTL: 0,
    gotoOptions: { waitUntil: "networkidle2", timeout: 8_000 },
    actionTimeout: 3_000,
    addScriptTag: [{ id: "dxd-kitesurf-trigger", content: loadMedia }],
    waitForTimeout: 900,
  });
}
