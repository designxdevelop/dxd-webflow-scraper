import { load, CheerioAPI, Cheerio } from "cheerio";
import type { AnyNode } from "domhandler";
import path from "node:path";
import { AssetDownloader } from "./asset-downloader.js";
import { readPositiveIntEnv, runWithConcurrencyLimit } from "./concurrency.js";
import { log } from "./logger.js";

interface RewriteOptions {
  html: string;
  pageUrl: string;
  assets: AssetDownloader;
  removeWebflowBadge?: boolean;
}

const DEFAULT_ASSET_CONCURRENCY = 6;

export async function rewriteHtmlDocument(options: RewriteOptions): Promise<string> {
  const { html, pageUrl, assets, removeWebflowBadge = true } = options;
  const $ = load(html);

  if (removeWebflowBadge) {
    removeWebflowBadgeElement($);
  }
  normalizeCloudflareScripts($);
  normalizeLazyMedia($);
  await processCodeIslands($, pageUrl, assets);

  await processStylesheets($, pageUrl, assets);
  await processScripts($, pageUrl, assets);
  await processImages($, pageUrl, assets);
  await processMedia($, pageUrl, assets);
  await processIcons($, pageUrl, assets);
  await processInlineStyles($, pageUrl, assets);
  await processMetaImages($, pageUrl, assets);
  await processIframes($, pageUrl, assets);
  normalizeLocalArchivePathsForOffline($, pageUrl);

  return $.html();
}

function removeWebflowBadgeElement($: CheerioAPI) {
  $(".w-webflow-badge").remove();
}

function normalizeLazyMedia($: CheerioAPI) {
  $("img[data-src]").each((_, el) => {
    const $el = $(el);
    if (!$el.attr("src")) {
      $el.attr("src", $el.attr("data-src"));
    }
  });

  $("img[data-srcset]").each((_, el) => {
    const $el = $(el);
    if (!$el.attr("srcset")) {
      $el.attr("srcset", $el.attr("data-srcset"));
    }
  });

  $("[data-bg]").each((_, el) => {
    const $el = $(el);
    const bg = $el.attr("data-bg");
    if (bg) {
      $el.attr("style", `${$el.attr("style") || ""};background-image:url(${bg})`);
    }
  });
}

function normalizeCloudflareScripts($: CheerioAPI) {
  $("script").each((_, el) => {
    const $el = $(el);
    const src = $el.attr("src") || "";

    if (src.includes("rocket-loader.min.js")) {
      $el.remove();
      return;
    }

    if ($el.attr("data-cfasync") !== undefined) {
      $el.removeAttr("data-cfasync");
    }

    const type = ($el.attr("type") || "").toLowerCase();
    if (type === "text/rocketscript") {
      $el.attr("type", "text/javascript");
    }
  });
}

async function processStylesheets($: CheerioAPI, pageUrl: string, assets: AssetDownloader) {
  const nodes = $('link[rel="stylesheet"], link[data-wf-page]');
  await processNodesWithAssetConcurrency(nodes.toArray(), async (el) => {
    const $el = $(el);
    const href = absoluteUrl($el.attr("href"), pageUrl);
    if (!href) return;
    const localPath = await assets.downloadAsset(href, "css");
    $el.attr("href", localPath);
    removeIntegrity($el);
  });

  const preloadNodes = $('link[rel="preload"][as]');
  await processNodesWithAssetConcurrency(preloadNodes.toArray(), async (el) => {
    const $el = $(el);
    const asType = ($el.attr("as") || "").toLowerCase();
    const href = absoluteUrl($el.attr("href"), pageUrl);
    if (!href) return;
    if (asType === "style") {
      const local = await assets.downloadAsset(href, "css");
      $el.attr("href", local);
      removeIntegrity($el);
    } else if (asType === "script") {
      const local = await assets.downloadAsset(href, "js");
      $el.attr("href", local);
      removeIntegrity($el);
    } else if (asType === "image") {
      const local = await assets.downloadAsset(href, "image");
      $el.attr("href", local);
      removeIntegrity($el);
    } else if (asType === "font") {
      const local = await assets.downloadAsset(href, "font");
      $el.attr("href", local);
      removeIntegrity($el);
    }
  });
}

async function processScripts($: CheerioAPI, pageUrl: string, assets: AssetDownloader) {
  const nodes = $("script[src]");
  await processNodesWithAssetConcurrency(nodes.toArray(), async (el) => {
    const $el = $(el);
    const src = absoluteUrl($el.attr("src"), pageUrl);
    if (!src) return;
    // A rendered GitHub Gist already contains the output of its document.write
    // loader. Replaying that loader duplicates the code and reloads external CSS.
    const gist = src.match(/^(https:\/\/gist\.github\.com\/[\w-]+\/[a-f0-9]+)\.js(?:[?#]|$)/i)?.[1];
    if (gist) {
      const sibling = $el.next();
      const embed = sibling.is("link[rel~=stylesheet]") ? sibling.next() : sibling;
      if (embed.is(".gist") && embed.find(`.gist-file a[href^="${gist}/raw/"]`).length) {
        $el.remove();
        return;
      }
    }
    const localPath = await assets.downloadAsset(src, "js");
    $el.attr("src", localPath);
    removeIntegrity($el);
  });
}

async function processImages($: CheerioAPI, pageUrl: string, assets: AssetDownloader) {
  const images = $("img[src]");
  await processNodesWithAssetConcurrency(images.toArray(), async (el) => {
    const $el = $(el);
    const src = absoluteUrl($el.attr("src"), pageUrl);
    if (!src) return;
    const local = await assets.downloadAsset(src, "image");
    $el.attr("src", local);
    await rewriteSrcset($el, pageUrl, assets);
  });

  const pictureSources = $("picture source[srcset]");
  await processNodesWithAssetConcurrency(pictureSources.toArray(), async (el) => {
    const $el = $(el);
    await rewriteSrcset($el, pageUrl, assets);
  });
}

async function rewriteSrcset($el: Cheerio<AnyNode>, pageUrl: string, assets: AssetDownloader) {
  const srcset = $el.attr("srcset");
  if (!srcset) return;

  const entries = srcset
    .split(",")
    .map((entry: string) => entry.trim())
    .filter(Boolean);

  const rewritten: (string | undefined)[] = [];
  await runWithConcurrencyLimit(entries, getAssetConcurrency(), async (entry, index) => {
    const [url, descriptor] = entry.split(/\s+/);
    const absolute = absoluteUrl(url, pageUrl);
    if (!absolute) return;
    const local = await assets.downloadAsset(absolute, "image");
    rewritten[index] = descriptor ? `${local} ${descriptor}` : local;
  });

  const dense = rewritten.filter((v): v is string => v !== undefined && v !== "");
  if (dense.length) {
    $el.attr("srcset", dense.join(", "));
  }
}

async function processMedia($: CheerioAPI, pageUrl: string, assets: AssetDownloader) {
  const mediaElements = $("video[src], audio[src]");
  await processNodesWithAssetConcurrency(mediaElements.toArray(), async (el) => {
    const $el = $(el);
    const src = absoluteUrl($el.attr("src"), pageUrl);
    if (!src) return;
    const local = await assets.downloadAsset(src, "media");
    $el.attr("src", local);
    if ($el.is("video")) {
      const poster = $el.attr("poster");
      if (poster) {
        const absPoster = absoluteUrl(poster, pageUrl);
        if (absPoster) {
          const posterPath = await assets.downloadAsset(absPoster, "image");
          $el.attr("poster", posterPath);
        }
      }
    }
  });

  const sourceNodes = $("video source[src], audio source[src]");
  await processNodesWithAssetConcurrency(sourceNodes.toArray(), async (el) => {
    const $el = $(el);
    const src = absoluteUrl($el.attr("src"), pageUrl);
    if (!src) return;
    const local = await assets.downloadAsset(src, "media");
    $el.attr("src", local);
  });
}

async function processIcons($: CheerioAPI, pageUrl: string, assets: AssetDownloader) {
  const links = $('link[rel*="icon"], link[rel="apple-touch-icon"]');
  await processNodesWithAssetConcurrency(links.toArray(), async (el) => {
    const $el = $(el);
    const href = absoluteUrl($el.attr("href"), pageUrl);
    if (!href) return;
    const local = await assets.downloadAsset(href, "image");
    $el.attr("href", local);
  });
}

async function processMetaImages($: CheerioAPI, pageUrl: string, assets: AssetDownloader) {
  const metas = $("meta").filter((_, el) => {
    const $el = $(el);
    const property = ($el.attr("property") || "").trim().toLowerCase();
    const name = ($el.attr("name") || "").trim().toLowerCase();
    const itemprop = ($el.attr("itemprop") || "").trim().toLowerCase();

    if (itemprop === "image") return true;

    // OpenGraph variants commonly used in the wild.
    if (property === "og:image" || property === "og:image:url" || property === "og:image:secure_url")
      return true;

    // twitter:image has a few variants (twitter:image:src is still seen).
    if (name === "twitter:image" || name === "twitter:image:src") return true;

    return false;
  });

  await processNodesWithAssetConcurrency(metas.toArray(), async (el) => {
    const $el = $(el);
    const content = absoluteUrl($el.attr("content"), pageUrl);
    if (!content) return;
    const local = await assets.downloadAsset(content, "image");
    $el.attr("content", local);
  });

  // Also handle legacy `link rel="image_src"` which some sites still use.
  const imageSrcLinks = $('link[rel="image_src"][href]');
  await processNodesWithAssetConcurrency(imageSrcLinks.toArray(), async (el) => {
    const $el = $(el);
    const href = absoluteUrl($el.attr("href"), pageUrl);
    if (!href) return;
    const local = await assets.downloadAsset(href, "image");
    $el.attr("href", local);
  });
}

async function processIframes($: CheerioAPI, pageUrl: string, assets: AssetDownloader) {
  const iframes = $("iframe[src]");
  await processNodesWithAssetConcurrency(iframes.toArray(), async (el) => {
    const $el = $(el);
    const src = absoluteUrl($el.attr("src"), pageUrl);
    if (!src) return;

    try {
      const localPath = await assets.downloadAsset(src, "media");
      $el.attr("src", localPath);
    } catch {
      // Keep the original iframe URL when mirroring fails.
    }
  });
}

async function processCodeIslands($: CheerioAPI, pageUrl: string, assets: AssetDownloader) {
  const islands = $("code-island[data-loader]");
  if (!islands.length) return;

  const moduleCache = new Map<string, Promise<string>>();

  await processNodesWithAssetConcurrency(islands.toArray(), async (el) => {
    const $el = $(el);
    const rawLoader = $el.attr("data-loader");
    if (!rawLoader) return;

    const parsed = parseJsonAttribute(rawLoader);
    if (!isRecord(parsed) || parsed.tag !== "FEDERATION") return;

    const val = asRecord(parsed.val);
    const clientModuleUrlValue = asString(val?.clientModuleUrl);
    if (!clientModuleUrlValue || !val) return;

    const clientModuleUrl = absoluteUrl(clientModuleUrlValue, pageUrl);
    if (!clientModuleUrl) return;

    try {
      let pending = moduleCache.get(clientModuleUrl);
      if (!pending) {
        pending = mirrorFederatedModule(clientModuleUrl, assets);
        moduleCache.set(clientModuleUrl, pending);
      }
      const localClientModuleUrl = await pending;

      val.clientModuleUrl = localClientModuleUrl;
      $el.attr("data-loader", JSON.stringify(parsed));
    } catch (error) {
      log.warn(
        `Failed to mirror code component module ${clientModuleUrl}: ${(error as Error).message}`,
        clientModuleUrl
      );
    }
  });
}

async function mirrorFederatedModule(clientModuleUrl: string, assets: AssetDownloader): Promise<string> {
  const normalizedClientModuleUrl = normalizeUrlPath(clientModuleUrl);
  const { moduleBaseDir, modulePublicPath, loaderFileName } = getModulePaths(normalizedClientModuleUrl);
  const localLoaderPath = path.posix.join(moduleBaseDir, loaderFileName);

  const wfManifest = await fetchJson(normalizedClientModuleUrl);
  const entryRef = asString(wfManifest.entry) || "mf-manifest.json";
  const entryUrl = new URL(entryRef, normalizedClientModuleUrl).toString();
  const localEntryRelativePath = getLocalEntryRelativePath(
    normalizedClientModuleUrl,
    entryUrl,
    "mf-manifest.json"
  );
  const localEntryPath = path.posix.join(moduleBaseDir, localEntryRelativePath);

  const mfManifest = await fetchJson(entryUrl);
  const remotePublicPath = getFederationRemotePublicPath(mfManifest, entryUrl);
  patchFederationManifestPublicPath(mfManifest, modulePublicPath);

  const rewrittenRefs = new Map<string, string>();
  const assetRefs = collectFederationAssetRefs(mfManifest);
  await processNodesWithAssetConcurrency(assetRefs, async (assetRef) => {
    const absoluteAssetUrl = new URL(assetRef, remotePublicPath).toString();
    const { localAssetPath, manifestRef } = getLocalFederationAssetMapping(
      moduleBaseDir,
      assetRef,
      absoluteAssetUrl
    );
    rewrittenRefs.set(assetRef.trim(), manifestRef);
    try {
      await assets.downloadAssetToPath(absoluteAssetUrl, localAssetPath);
    } catch (error) {
      log.warn(
        `Failed to mirror federation asset ${absoluteAssetUrl}: ${(error as Error).message}`,
        absoluteAssetUrl
      );
    }
  });

  rewriteFederationManifestAssetRefs(mfManifest, rewrittenRefs);
  wfManifest.entry = toDotRelativePath(localEntryRelativePath);
  await assets.writeTextAssetAtPath(localLoaderPath, JSON.stringify(wfManifest));
  await assets.writeTextAssetAtPath(localEntryPath, JSON.stringify(mfManifest));
  return `/${localLoaderPath}`;
}

function collectFederationAssetRefs(manifest: Record<string, unknown>): string[] {
  const refs = new Set<string>();

  const metaData = asRecord(manifest.metaData);
  const remoteEntry = asRecord(metaData?.remoteEntry);
  const remoteEntryName = asString(remoteEntry?.name);
  const remoteEntryPath = asString(remoteEntry?.path) || "";
  if (remoteEntryName) {
    refs.add(path.posix.join(remoteEntryPath, remoteEntryName));
  }

  collectAssetRefsFromList(manifest.exposes, refs);
  collectAssetRefsFromList(manifest.shared, refs);
  collectAssetRefsFromList(manifest.remotes, refs);

  return Array.from(refs);
}

function collectAssetRefsFromList(value: unknown, refs: Set<string>) {
  if (!Array.isArray(value)) return;

  for (const item of value) {
    const itemRecord = asRecord(item);
    const assets = asRecord(itemRecord?.assets);
    if (!assets) continue;

    collectStringRefs(asRecord(assets.js)?.sync, refs);
    collectStringRefs(asRecord(assets.js)?.async, refs);
    collectStringRefs(asRecord(assets.css)?.sync, refs);
    collectStringRefs(asRecord(assets.css)?.async, refs);
  }
}

function collectStringRefs(value: unknown, refs: Set<string>) {
  if (!Array.isArray(value)) return;
  for (const item of value) {
    if (typeof item !== "string") continue;
    const normalized = item.trim();
    if (!normalized || normalized.startsWith("data:") || normalized.toLowerCase().startsWith("javascript:")) {
      continue;
    }
    refs.add(normalized);
  }
}

function patchFederationManifestPublicPath(manifest: Record<string, unknown>, localPublicPath: string) {
  const metaData = asRecord(manifest.metaData);
  if (metaData) {
    metaData.publicPath = localPublicPath;
  }
}

function getFederationRemotePublicPath(
  manifest: Record<string, unknown>,
  fallbackUrl: string
): string {
  const metaData = asRecord(manifest.metaData);
  const rawPublicPath = asString(metaData?.publicPath);
  if (!rawPublicPath) {
    return fallbackUrl;
  }

  try {
    const absolute = new URL(rawPublicPath, fallbackUrl).toString();
    return normalizeUrlPath(absolute);
  } catch {
    return fallbackUrl;
  }
}

function getLocalFederationAssetMapping(
  moduleBaseDir: string,
  assetRef: string,
  absoluteAssetUrl: string
): { localAssetPath: string; manifestRef: string } {
  const trimmed = assetRef.trim();
  const fallback = getUrlFileName(absoluteAssetUrl, "asset.bin");

  if (/^https?:\/\//i.test(trimmed)) {
    const manifestRef = normalizeRelativeAssetPath(getUrlFileName(trimmed, fallback), fallback);
    return {
      localAssetPath: path.posix.join(moduleBaseDir, manifestRef),
      manifestRef,
    };
  }

  const withoutPrefix = trimmed.startsWith("/")
    ? trimmed.replace(/^\/+/, "")
    : trimmed.startsWith("./")
      ? trimmed.slice(2)
      : trimmed;
  const manifestRef = normalizeRelativeAssetPath(withoutPrefix || fallback, fallback);
  return {
    localAssetPath: path.posix.join(moduleBaseDir, manifestRef),
    manifestRef,
  };
}

function rewriteFederationManifestAssetRefs(
  manifest: Record<string, unknown>,
  rewrittenRefs: Map<string, string>
) {
  rewriteAssetRefsFromList(manifest.exposes, rewrittenRefs);
  rewriteAssetRefsFromList(manifest.shared, rewrittenRefs);
  rewriteAssetRefsFromList(manifest.remotes, rewrittenRefs);

  const metaData = asRecord(manifest.metaData);
  const remoteEntry = asRecord(metaData?.remoteEntry);
  if (!remoteEntry) return;

  const remoteEntryName = asString(remoteEntry.name);
  const remoteEntryPath = asString(remoteEntry.path) || "";
  if (!remoteEntryName) return;

  const remoteEntryRef = path.posix.join(remoteEntryPath, remoteEntryName).trim();
  const rewrittenRemoteEntryRef = rewrittenRefs.get(remoteEntryRef);
  if (!rewrittenRemoteEntryRef) return;

  const normalized = normalizeRelativeAssetPath(rewrittenRemoteEntryRef, remoteEntryName);
  remoteEntry.name = path.posix.basename(normalized);
  const dirname = path.posix.dirname(normalized);
  remoteEntry.path = dirname === "." ? "" : `${dirname.replace(/\/+$/, "")}/`;
}

function rewriteAssetRefsFromList(value: unknown, rewrittenRefs: Map<string, string>) {
  if (!Array.isArray(value)) return;

  for (const item of value) {
    const itemRecord = asRecord(item);
    const assets = asRecord(itemRecord?.assets);
    if (!assets) continue;

    rewriteAssetRefsInArray(asRecord(assets.js)?.sync, rewrittenRefs);
    rewriteAssetRefsInArray(asRecord(assets.js)?.async, rewrittenRefs);
    rewriteAssetRefsInArray(asRecord(assets.css)?.sync, rewrittenRefs);
    rewriteAssetRefsInArray(asRecord(assets.css)?.async, rewrittenRefs);
  }
}

function rewriteAssetRefsInArray(value: unknown, rewrittenRefs: Map<string, string>) {
  if (!Array.isArray(value)) return;

  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (typeof item !== "string") continue;
    const rewritten = rewrittenRefs.get(item.trim());
    if (rewritten) {
      value[i] = rewritten;
    }
  }
}

function getLocalEntryRelativePath(clientModuleUrl: string, entryUrl: string, fallbackFileName: string): string {
  try {
    const clientModuleParsed = new URL(clientModuleUrl);
    const entryParsed = new URL(entryUrl);

    if (clientModuleParsed.origin === entryParsed.origin) {
      const clientModuleDir = path.posix.dirname(safeDecodeURIComponent(clientModuleParsed.pathname));
      const entryPath = safeDecodeURIComponent(entryParsed.pathname);
      if (entryPath.startsWith(`${clientModuleDir}/`)) {
        const relative = entryPath.slice(clientModuleDir.length + 1);
        return normalizeRelativeAssetPath(relative, fallbackFileName);
      }
    }
  } catch {
    // Fallback to filename below.
  }

  return normalizeRelativeAssetPath(getUrlFileName(entryUrl, fallbackFileName), fallbackFileName);
}

function normalizeRelativeAssetPath(candidate: string, fallbackFileName: string): string {
  const normalized = path.posix.normalize(candidate).replace(/^\/+/, "");
  if (!normalized || normalized === "." || normalized.startsWith("../")) {
    return fallbackFileName;
  }
  return normalized;
}

function toDotRelativePath(relativePath: string): string {
  return relativePath.startsWith("./") ? relativePath : `./${relativePath}`;
}

function getModulePaths(clientModuleUrl: string): {
  moduleBaseDir: string;
  modulePublicPath: string;
  loaderFileName: string;
} {
  const parsed = new URL(clientModuleUrl);
  const decodedPathname = safeDecodeURIComponent(parsed.pathname).replace(/^\/+/, "");
  const loaderFileName = path.posix.basename(decodedPathname) || "wf-manifest.json";
  const moduleDir = path.posix.dirname(decodedPathname);
  const moduleBaseDir =
    moduleDir && moduleDir !== "."
      ? path.posix.join("code-components", parsed.hostname, moduleDir)
      : path.posix.join("code-components", parsed.hostname);

  const modulePublicPath = `/${moduleBaseDir.replace(/\/+$/, "")}/`;
  return { moduleBaseDir, modulePublicPath, loaderFileName };
}

function normalizeUrlPath(url: string): string {
  const parsed = new URL(url);
  parsed.pathname = safeDecodeURIComponent(parsed.pathname);
  return parsed.toString();
}

function getUrlFileName(url: string, fallback: string): string {
  try {
    const parsed = new URL(url);
    const decodedPathname = safeDecodeURIComponent(parsed.pathname);
    const filename = path.posix.basename(decodedPathname);
    return filename || fallback;
  } catch {
    return fallback;
  }
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

async function fetchJson(url: string): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    redirect: "follow",
    headers: {
      "user-agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36",
      accept: "application/json, text/plain, */*",
    },
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  const text = await response.text();
  const parsed = JSON.parse(sanitizeJsonResponseText(text));
  if (!isRecord(parsed)) {
    throw new Error("Invalid JSON response shape");
  }
  return parsed;
}

function sanitizeJsonResponseText(text: string): string {
  let normalized = text.trimStart();

  // Strip UTF-8 BOM if present.
  if (normalized.charCodeAt(0) === 0xfeff) {
    normalized = normalized.slice(1);
  }

  // Some CDNs/API gateways prepend anti-XSSI prefixes.
  if (normalized.startsWith(")]}',")) {
    normalized = normalized.slice(5).trimStart();
  } else if (normalized.startsWith("for(;;);")) {
    normalized = normalized.slice(8).trimStart();
  }

  return normalized;
}

function parseJsonAttribute(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    try {
      return JSON.parse(value.replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
    } catch {
      return null;
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

async function processInlineStyles($: CheerioAPI, pageUrl: string, assets: AssetDownloader) {
  const styleTags = $("style");
  await processNodesWithAssetConcurrency(styleTags.toArray(), async (el) => {
    const $el = $(el);
    const css = $el.html();
    if (!css) return;
    const rewritten = await assets.rewriteInlineCss(css, pageUrl);
    $el.text(rewritten);
  });

  const nodesWithStyle = $("[style]");
  await processNodesWithAssetConcurrency(nodesWithStyle.toArray(), async (el) => {
    const $el = $(el);
    const style = $el.attr("style");
    if (!style) return;
    const rewritten = await assets.rewriteInlineCss(style, pageUrl);
    $el.attr("style", rewritten);
  });
}

function getAssetConcurrency(): number {
  return readPositiveIntEnv("CRAWL_ASSET_CONCURRENCY", DEFAULT_ASSET_CONCURRENCY);
}

async function processNodesWithAssetConcurrency<T>(
  items: Iterable<T>,
  worker: (item: T) => Promise<void>
): Promise<void> {
  await runWithConcurrencyLimit(items, getAssetConcurrency(), async (item) => {
    await worker(item);
  });
}

function removeIntegrity($el: Cheerio<AnyNode>) {
  if ($el.attr("integrity")) {
    $el.removeAttr("integrity");
  }
}

function normalizeLocalArchivePathsForOffline($: CheerioAPI, pageUrl: string) {
  const pageDir = getArchivedPageDir(pageUrl);
  const attrs = ["href", "src", "action", "poster", "content"];

  for (const attr of attrs) {
    $(`[${attr}]`).each((_, el) => {
      const $el = $(el);
      const raw = $el.attr(attr);
      if (!raw) return;
      const normalized = rewriteRootArchivePath(raw, pageDir);
      if (normalized !== raw) {
        $el.attr(attr, normalized);
      }
    });
  }

  $("[srcset]").each((_, el) => {
    const $el = $(el);
    const raw = $el.attr("srcset");
    if (!raw) return;

    const normalized = raw
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const [url, ...rest] = entry.split(/\s+/);
        const rewritten = rewriteRootArchivePath(url, pageDir);
        return rest.length ? `${rewritten} ${rest.join(" ")}` : rewritten;
      })
      .join(", ");

    if (normalized && normalized !== raw) {
      $el.attr("srcset", normalized);
    }
  });

  $("style").each((_, el) => {
    const $el = $(el);
    const css = $el.html();
    if (!css) return;
    const normalized = rewriteCssRootArchivePaths(css, pageDir);
    if (normalized !== css) {
      $el.text(normalized);
    }
  });

  $("[style]").each((_, el) => {
    const $el = $(el);
    const style = $el.attr("style");
    if (!style) return;
    const normalized = rewriteCssRootArchivePaths(style, pageDir);
    if (normalized !== style) {
      $el.attr("style", normalized);
    }
  });

  $("code-island[data-loader]").each((_, el) => {
    const $el = $(el);
    const rawLoader = $el.attr("data-loader");
    if (!rawLoader) return;
    const parsed = parseJsonAttribute(rawLoader);
    if (!isRecord(parsed)) return;
    const val = asRecord(parsed.val);
    const clientModuleUrl = asString(val?.clientModuleUrl);
    if (!val || !clientModuleUrl) return;
    const rewritten = rewriteRootArchivePath(clientModuleUrl, pageDir);
    if (rewritten !== clientModuleUrl) {
      val.clientModuleUrl = rewritten;
      $el.attr("data-loader", JSON.stringify(parsed));
    }
  });
}

function rewriteCssRootArchivePaths(css: string, pageDir: string): string {
  const urlPattern = /(url\(\s*['"]?)(\/(?:css|js|images|fonts|media|code-components|assets)\/[^)"'\s]+)(['"]?\s*\))/gi;
  return css.replace(urlPattern, (_m, prefix: string, rootPath: string, suffix: string) => {
    return `${prefix}${toPageRelativeArchivePath(rootPath, pageDir)}${suffix}`;
  });
}

function rewriteRootArchivePath(value: string, pageDir: string): string {
  if (!isArchiveRootPath(value)) return value;
  const { pathname, suffix } = splitPathSuffix(value);
  const relativePath = toPageRelativeArchivePath(pathname, pageDir);
  return `${relativePath}${suffix}`;
}

function isArchiveRootPath(value: string): boolean {
  return /^\/(?:css|js|images|fonts|media|code-components|assets)\//i.test(value);
}

function splitPathSuffix(value: string): { pathname: string; suffix: string } {
  const questionMarkIndex = value.indexOf("?");
  const hashIndex = value.indexOf("#");
  const indexes = [questionMarkIndex, hashIndex].filter((i) => i >= 0);
  if (indexes.length === 0) {
    return { pathname: value, suffix: "" };
  }
  const splitAt = Math.min(...indexes);
  return {
    pathname: value.slice(0, splitAt),
    suffix: value.slice(splitAt),
  };
}

function toPageRelativeArchivePath(rootPath: string, pageDir: string): string {
  const normalizedRoot = rootPath.replace(/^\/+/, "");
  const baseDir = pageDir && pageDir !== "." ? pageDir : ".";
  let relative = path.posix.relative(baseDir, normalizedRoot);
  if (!relative || relative === "") {
    relative = path.posix.basename(normalizedRoot);
  }
  if (!relative.startsWith(".")) {
    relative = `./${relative}`;
  }
  return relative;
}

function getArchivedPageDir(pageUrl: string): string {
  const parsed = new URL(pageUrl);
  parsed.hash = "";
  parsed.search = "";
  let pathname = parsed.pathname;

  if (!pathname || pathname === "/") {
    return ".";
  }

  if (!path.extname(pathname)) {
    if (!pathname.endsWith("/")) {
      pathname = `${pathname}/`;
    }
    pathname = `${pathname}index.html`;
  } else if (pathname.endsWith("/")) {
    pathname = `${pathname}index.html`;
  }

  const relativePath = pathname.replace(/^\/+/, "");
  return path.posix.dirname(relativePath) || ".";
}

function absoluteUrl(value: string | undefined, pageUrl: string): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (
    !trimmed ||
    trimmed.startsWith("data:") ||
    trimmed.startsWith("#") ||
    trimmed.toLowerCase().startsWith("javascript:")
  ) {
    return undefined;
  }
  try {
    return new URL(trimmed, pageUrl).toString();
  } catch {
    return undefined;
  }
}
