import { openKitesurfProxy } from "../../../apps/api/scripts/kitesurf-proxy.ts";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium } from "bloodwright-core";
import { AssetDownloader } from "../dist/asset-downloader.js";
import { createKitesurfRenderer, isKitesurfUrl } from "../dist/kitesurf.js";
import { processPage } from "../dist/page-processor.js";
import { checkOfflinePlayback } from "./offline-playback.ts";

// One explicitly chosen public URL. Never start the queue, persist credentials or publish files.
const target = new URL(process.argv[2]);
if (!isKitesurfUrl(target)) throw new Error("Use a public HTTPS URL without credentials, query or fragment.");
const mode = process.argv.includes("--prefer") ? "prefer" : "compare";
const proxy = await openKitesurfProxy(mode);
const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "kitesurf-smoke-"));
const assets = new AssetDownloader(outputDir);
let local: Awaited<ReturnType<typeof chromium.launch>> | undefined;
const getBrowser = async () => (local ??= await chromium.launch({ channel: "chromium", headless: true }));
try {
  const kitesurf = createKitesurfRenderer(target.href, {
    CRAWL_KITESURF_MODE: mode,
    CRAWL_KITESURF_BINDING: "1",
  }, proxy.send);
  if (!kitesurf) throw new Error("Kitesurf renderer unavailable.");
  await assets.init();
  const result = await processPage({
    browser: getBrowser,
    url: target.href, outputDir, assets, kitesurf, tryStaticFirst: process.argv.includes("--auto"),
  });
  const archived = await fs.stat(path.join(outputDir, result.relativePath));
  if (!archived.size || !result.kitesurf) throw new Error("No Kitesurf capture completed.");
  const engine = result.kitesurf === "archived" ? "Kitesurf" : "Chromium";
  console.log(`${engine} archive HTML: ${archived.size} bytes`);
  if (process.argv.includes("--offline")) await checkOfflinePlayback(await getBrowser(), outputDir, result);
} finally {
  await proxy.dispose();
  await local?.close();
  assets.dispose();
  await fs.rm(outputDir, { recursive: true, force: true });
}
