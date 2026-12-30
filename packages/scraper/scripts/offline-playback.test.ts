import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { chromium } from "bloodwright-core";
import { checkOfflinePlayback } from "./offline-playback.js";

it("replays a nested archive and rejects broken local assets or changed content", {
  timeout: 20_000,
  skip: !existsSync(chromium.executablePath()) && "Install Playwright Chromium to run playback checks",
}, async () => {
  const browser = await chromium.launch({ channel: "chromium", headless: true });
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "offline-playback-"));
  const html = '<title>Demo</title><link rel="stylesheet" href="../demo.css">' +
    '<main><h1>Offline fixture</h1><img src="../demo.svg"></main>';
  const result = { relativePath: "about/index.html", html };
  try {
    await fs.mkdir(path.join(root, "about"));
    await fs.writeFile(path.join(root, result.relativePath), html);
    await fs.writeFile(path.join(root, "demo.css"), "main {display:block}");
    await fs.writeFile(path.join(root, "demo.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>');
    await checkOfflinePlayback(browser, root, result);

    await fs.writeFile(path.join(root, result.relativePath), html.replace("Offline fixture", "Different heading"));
    await assert.rejects(checkOfflinePlayback(browser, root, result), /Offline playback lost/);

    await fs.writeFile(path.join(root, result.relativePath), html.replace("../demo.svg", "https://cdn.example.invalid/demo.svg"));
    await assert.rejects(checkOfflinePlayback(browser, root, result), /Offline playback lost/);

    await fs.writeFile(path.join(root, result.relativePath), html);
    await fs.unlink(path.join(root, "demo.svg"));
    await assert.rejects(checkOfflinePlayback(browser, root, result), /Offline playback lost/);
  } finally {
    await browser.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
