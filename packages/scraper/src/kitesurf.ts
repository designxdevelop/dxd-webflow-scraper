import { isIP } from "node:net";
import { load, type CheerioAPI } from "cheerio";
import { extractLinks } from "./link-extractor.js";
import { log } from "./logger.js";

export interface KitesurfRenderer {
  mode: "compare" | "prefer";
  capture(url: string, source: string, signal?: AbortSignal): Promise<string | null>;
}

export function isKitesurfUrl(url: URL): boolean {
  return url.protocol === "https:" &&
    !url.username && !url.password && !url.port && !url.search && !url.hash &&
    url.hostname.includes(".") && !url.hostname.startsWith("[") && !isIP(url.hostname) &&
    !/\.(localhost|internal|local|lan|home|arpa|onion)\.?$/i.test(url.hostname);
}

function bodyText($: CheerioAPI): string {
  $("script,style,noscript,template,.w-webflow-badge").remove();
  return $("body").text().replace(/\s+/g, " ").trim();
}

function webflowPage(html: string, url: URL, rendered = false) {
  const $ = load(html);
  const page = $("html").attr("data-wf-page") || $("html").attr("data-wf-site");
  if (!page || $("video,canvas,iframe,code-island,input[type=password],#dxd-kitesurf-trigger").length) return;
  const text = bodyText($);
  const images = new Set<string>();
  $("img").each((_, node) => {
    // A placeholder can have the right image count but leave the real file out of the zip.
    const image = $(node);
    const src = rendered
      ? image.attr("src") || image.attr("data-src")
      : image.attr("data-src") || image.attr("src");
    const resolved = src && URL.parse(src, url);
    if (resolved && /^https?:$/.test(resolved.protocol)) images.add(resolved.href);
  });
  return { page, text, images, styles: $("link[rel~=stylesheet]").length };
}

// Bound the entire Browser Run response before parsing a potentially large JSON document.
async function readContent(response: Response, target: URL): Promise<string | null> {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error("Browser Run unavailable");
  }
  const maxBytes = 8 * 1024 * 1024;
  if (Number(response.headers.get("content-length")) > maxBytes) {
    await response.body.cancel();
    return null;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let json = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > maxBytes) {
      await reader.cancel();
      return null;
    }
    json += decoder.decode(value, { stream: true });
  }
  const { success, result, meta } = JSON.parse(json + decoder.decode());
  if (success !== true || typeof result !== "string" || meta?.finalUrl !== target.href ||
      !Number.isInteger(meta.status) || meta.status < 200 || meta.status >= 300 ||
      meta.redirectChain !== undefined) return null;
  const type = meta.headers?.["content-type"];
  if (type !== undefined && !/^(text\/html|application\/xhtml\+xml)(?:\s*;|$)/i.test(type)) return null;
  return result;
}

/** A renderer belongs to exactly one crawl. ContainerProxy intercepts the private
 * hostname and invokes the Worker's Browser Run binding without a bearer token. */
export function createKitesurfRenderer(
  baseUrl: string,
  env: NodeJS.ProcessEnv = process.env,
  send: (request: Request) => Promise<Response> = request => fetch(request),
): KitesurfRenderer | undefined {
  const mode = env.CRAWL_KITESURF_MODE;
  if ((mode !== "compare" && mode !== "prefer") || env.CRAWL_KITESURF_BINDING !== "1") return;
  const site = new URL(baseUrl).hostname;
  const hosts = env.CRAWL_KITESURF_HOSTS?.toLowerCase().split(",").map(host => host.trim());
  const limit = Number(env.CRAWL_KITESURF_MAX_PAGES ?? (mode === "compare" ? 1 : Number.MAX_SAFE_INTEGER));
  if ((hosts && !hosts.includes(site)) || !Number.isSafeInteger(limit) || limit < 1) return;

  const attempted = new Set<string>();
  let failures = 0;
  return {
    mode,
    async capture(url, source, signal) {
      const target = new URL(url);
      if (signal?.aborted || failures >= 2 || attempted.size >= limit || attempted.has(target.href) ||
          target.hostname !== site || !isKitesurfUrl(target)) return null;
      const initial = webflowPage(source, target);
      if (!initial) return null;
      attempted.add(target.href);

      const started = Date.now();
      const deadline = AbortSignal.timeout(15_000);
      const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
      try {
        const response = await send(new Request("http://kitesurf.internal/content", {
          method: "POST", body: target.href, headers: { "X-DXD-Crawler": "kitesurf" },
          redirect: "error", signal: stop,
        }));
        const html = await readContent(response, target);
        failures = 0;
        const rendered = html && webflowPage(html, target, true);
        if (rendered && rendered.page === initial.page && rendered.text &&
            rendered.text.length >= initial.text.length &&
            rendered.styles >= initial.styles && [...initial.images].every(src => rendered.images.has(src))) {
          log.info(`Kitesurf ${mode}: ${Date.now() - started}ms`, url);
          return html;
        }
        log.warn("Kitesurf returned incomplete or redirected content, using Chromium", url);
      } catch {
        if (!signal?.aborted) {
          failures++;
          log.warn(`Kitesurf ${deadline.aborted ? "timed out" : "unavailable"}, using Chromium`, url);
        }
      }
      return null;
    },
  };
}

function summarize(html: string, url: string) {
  const $ = load(html);
  const assets = new Set<string>();
  $("[src], [data-src], link[rel=stylesheet][href]").each((_, node) => {
    const src = $(node).attr("src") || $(node).attr("data-src") || $(node).attr("href");
    if (!src) return;
    const resolved = URL.parse(src, url);
    if (resolved && /^https?:$/.test(resolved.protocol)) assets.add(resolved.href);
  });
  return { assets, text: bodyText($), links: new Set(extractLinks(html, url, url)) };
}

export function logKitesurfComparison(url: string, remoteHtml: string, chromiumHtml: string, chromiumMs: number) {
  const remote = summarize(remoteHtml, url);
  const local = summarize(chromiumHtml, url);
  const missingLinks = [...local.links].filter(link => !remote.links.has(link)).length;
  const missingAssets = [...local.assets].filter(key => !remote.assets.has(key)).length;
  log.info(
    `Chromium: ${chromiumMs}ms. Kitesurf comparison: missing assets=${missingAssets}/${local.assets.size}, ` +
    `missing links=${missingLinks}/${local.links.size}, text matches=${remote.text === local.text}`,
    url,
  );
}
