import fs from "node:fs/promises";
import path from "node:path";
import { load } from "cheerio";
import type { Browser } from "playwright";
import type { PageResult } from "../src/types.js";

const archiveOrigin = "https://archive.invalid";

function content(html: string) {
  const $ = load(html);
  $("script,style,noscript,template,.w-webflow-badge").remove();
  const normalize = (text: string) => text.replace(/\s+/g, " ").trim();
  return {
    title: normalize($("title").text()),
    images: $("img[src], img[data-src], img[srcset], img[data-srcset]").length,
    styles: $('link[rel~="stylesheet"]').length,
    headings: $("h1,h2,h3").toArray().map(node => normalize($(node).text())).filter(Boolean),
    text: normalize($("body").text()),
  };
}

/** Replay the rewritten archive in a fresh, network-disabled browser context. */
export async function checkOfflinePlayback(browser: Browser, root: string, result: PageResult) {
  const expected = content(result.html);
  const files = new Map<string, string>();
  for (const entry of await fs.readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    files.set(path.relative(root, file).split(path.sep).join("/"), file);
  }

  const local = new Set<string>();
  const missing = new Set<string>();
  const blocked = new Set<string>();
  const errors = new Set<string>();
  const context = await browser.newContext({ offline: true, serviceWorkers: "block" });
  try {
    // Fulfill only files in the archive. Never fall through to the network, even
    // for absolute URLs on the original site or requests from injected scripts.
    await context.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== archiveOrigin) {
        const asset = path.posix.basename(url.pathname).slice(-64);
        blocked.add(`${request.resourceType()} ${url.hostname}/${asset}`);
        return route.abort("internetdisconnected");
      }
      let key: string;
      try {
        key = decodeURIComponent(url.pathname.slice(1));
      } catch {
        missing.add("invalid path");
        return route.abort("failed");
      }
      const file = files.get(key);
      if (!file || !(await fs.stat(file)).size) {
        missing.add(key);
        return route.abort("failed");
      }
      local.add(key);
      return route.fulfill({ path: file });
    });
    await context.routeWebSocket("**/*", socket => socket.close());
    const page = await context.newPage();
    page.on("pageerror", error => errors.add(error.name));
    await page.goto(`${archiveOrigin}/${result.relativePath}`, { waitUntil: "load", timeout: 15_000 });
    // Exercise viewport-triggered loading and request even offscreen images.
    await page.evaluate(async () => {
      for (const image of document.images) image.loading = "eager";
      for (let y = 0; y < Math.min(document.documentElement.scrollHeight, 40 * innerHeight); y += innerHeight) {
        scrollTo(0, y);
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      scrollTo(0, 0);
    });
    await page.waitForLoadState("networkidle", { timeout: 10_000 });
    const status = await page.evaluate(() => {
      const images = Array.from(document.images).filter(img =>
        !img.closest(".w-webflow-badge") && (img.currentSrc || img.src || img.srcset || img.dataset.src || img.dataset.srcset),
      );
      const styles = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"]'));
      return {
        visibleText: document.body.innerText.trim().length,
        images: images.length,
        brokenImages: images.filter(img => !img.complete || !img.naturalWidth).length,
        styles: styles.length,
        brokenStyles: styles.filter(link => !link.sheet).length,
      };
    });
    const actual = content(await page.content());
    const textMatches = actual.text === expected.text;
    const lostImages = Math.max(0, expected.images - status.images);
    const lostStyles = Math.max(0, expected.styles - status.styles);
    const headingsMatch = JSON.stringify(actual.headings) === JSON.stringify(expected.headings);
    const titleMatches = actual.title === expected.title;
    console.log("Offline playback", JSON.stringify({
      titleMatches, headingsMatch, textMatches, headings: actual.headings.length, ...status, lostImages, lostStyles,
      filesServed: local.size, filesInArchive: files.size, missing: [...missing],
      blockedExternal: [...blocked], scriptErrors: [...errors],
    }));
    if (!status.visibleText || !titleMatches || !headingsMatch || !textMatches ||
        missing.size || lostImages || lostStyles || status.brokenImages || status.brokenStyles || errors.size) {
      throw new Error("Offline playback lost content or resources.");
    }
  } finally {
    await context.close();
  }
}
