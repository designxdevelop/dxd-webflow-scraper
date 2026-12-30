import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { load } from "cheerio";
import { AssetDownloader } from "./asset-downloader.js";
import { rewriteHtmlDocument } from "./url-rewriter.js";

const originalFetch = globalThis.fetch;
const originalAssetConcurrency = process.env.CRAWL_ASSET_CONCURRENCY;
const createdTempDirs: string[] = [];

afterEach(async () => {
  globalThis.fetch = originalFetch;
  if (originalAssetConcurrency === undefined) {
    delete process.env.CRAWL_ASSET_CONCURRENCY;
  } else {
    process.env.CRAWL_ASSET_CONCURRENCY = originalAssetConcurrency;
  }
  await Promise.all(createdTempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

it("keeps a rendered Gist once and preserves loaders that have no matching embed", async () => {
  const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "dxd-rendered-embed-"));
  createdTempDirs.push(outputDir);
  const assets = new AssetDownloader(outputDir);
  const downloaded: string[] = [];
  assets.downloadAsset = async url => {
    downloaded.push(url);
    return "/assets/" + path.basename(new URL(url).pathname);
  };
  const gist = "https://gist.github.com/author/abc123";
  const embed = `<div class="gist"><div class="gist-file"><a href="${gist}/raw/123/example">Source</a></div></div>`;
  try {
    const html = await rewriteHtmlDocument({
      html: `<body><script src="${gist}.js?file=example"></script><link rel="stylesheet" href="/gist.css">${embed}
        <script src="https://gist.github.com/author/def456.js"></script>${embed}
        <script src="${gist}.js"></script></body>`,
      pageUrl: "https://example.com/",
      assets,
    });
    const $ = load(html);
    assert.equal($(".gist-file").length, 2);
    assert.equal($("script").length, 2);
    assert.ok(!downloaded.includes(gist + ".js?file=example"));
    assert.ok(downloaded.includes(gist + ".js"));
    assert.ok(downloaded.includes("https://gist.github.com/author/def456.js"));
    assert.ok(downloaded.includes("https://example.com/gist.css"));
  } finally {
    assets.dispose();
  }
});

describe("rewriteHtmlDocument code component mirroring", () => {
  it("rewrites federation manifests to local module-relative asset paths", async () => {
    const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "dxd-code-components-"));
    createdTempDirs.push(outputDir);

    const responses = new Map<string, Response>([
      [
        "https://cdn.example.com/components/wf-manifest.json",
        jsonResponse({
          entry: "/federation/mf-manifest.json",
        }),
      ],
      [
        "https://cdn.example.com/federation/mf-manifest.json",
        jsonResponse({
          metaData: {
            publicPath: "/federation/",
            remoteEntry: {
              path: "/chunks/",
              name: "remote.js",
            },
          },
          exposes: [
            {
              assets: {
                js: {
                  sync: [
                    "/chunks/main.js",
                    "https://cdn.example.com/chunks/vendor.js",
                    "./local.js",
                  ],
                  async: [],
                },
                css: {
                  sync: [],
                  async: ["/styles/main.css"],
                },
              },
            },
          ],
          shared: [],
          remotes: [],
        }),
      ],
      ["https://cdn.example.com/chunks/remote.js", textResponse("console.log('remote')")],
      ["https://cdn.example.com/chunks/main.js", textResponse("console.log('main')")],
      ["https://cdn.example.com/chunks/vendor.js", textResponse("console.log('vendor')")],
      ["https://cdn.example.com/federation/local.js", textResponse("console.log('local')")],
      ["https://cdn.example.com/styles/main.css", textResponse("body{}")],
    ]);

    globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const response = responses.get(url);
      if (!response) {
        throw new Error(`Unexpected fetch URL in test: ${url}`);
      }
      return response.clone();
    };

    const assets = new AssetDownloader(outputDir);
    await assets.init();

    const rewritten = await rewriteHtmlDocument({
      html: `<html><body><code-island data-loader='{"tag":"FEDERATION","val":{"clientModuleUrl":"https://cdn.example.com/components/wf-manifest.json"}}'></code-island></body></html>`,
      pageUrl: "https://example.com/",
      assets,
      removeWebflowBadge: false,
    });

    const $ = load(rewritten);
    const dataLoader = $("code-island").attr("data-loader");
    assert.ok(dataLoader, "Expected rewritten data-loader attribute");

    const parsedLoader = JSON.parse(dataLoader);
    assert.equal(
      parsedLoader?.val?.clientModuleUrl,
      "./code-components/cdn.example.com/components/wf-manifest.json"
    );

    const wfManifestPath = path.join(outputDir, "code-components/cdn.example.com/components/wf-manifest.json");
    const localWfManifest = JSON.parse(await fs.readFile(wfManifestPath, "utf8"));
    assert.equal(localWfManifest.entry, "./mf-manifest.json");

    const mfManifestPath = path.join(outputDir, "code-components/cdn.example.com/components/mf-manifest.json");
    const localMfManifest = JSON.parse(await fs.readFile(mfManifestPath, "utf8"));
    assert.equal(localMfManifest?.metaData?.publicPath, "/code-components/cdn.example.com/components/");
    assert.equal(localMfManifest?.metaData?.remoteEntry?.path, "chunks/");
    assert.equal(localMfManifest?.metaData?.remoteEntry?.name, "remote.js");
    assert.deepEqual(localMfManifest.exposes[0].assets.js.sync, ["chunks/main.js", "vendor.js", "local.js"]);
    assert.deepEqual(localMfManifest.exposes[0].assets.css.async, ["styles/main.css"]);

    await assertFileExists(path.join(outputDir, "code-components/cdn.example.com/components/chunks/remote.js"));
    await assertFileExists(path.join(outputDir, "code-components/cdn.example.com/components/chunks/main.js"));
    await assertFileExists(path.join(outputDir, "code-components/cdn.example.com/components/vendor.js"));
    await assertFileExists(path.join(outputDir, "code-components/cdn.example.com/components/local.js"));
    await assertFileExists(path.join(outputDir, "code-components/cdn.example.com/components/styles/main.css"));
  });

  it("parses federation manifests with anti-XSSI JSON prefixes", async () => {
    const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "dxd-code-components-xssi-"));
    createdTempDirs.push(outputDir);

    const responses = new Map<string, Response>([
      [
        "https://cdn.example.com/components/wf-manifest.json",
        prefixedJsonResponse({
          entry: "/federation/mf-manifest.json",
        }),
      ],
      [
        "https://cdn.example.com/federation/mf-manifest.json",
        prefixedJsonResponse({
          metaData: {
            publicPath: "/federation/",
            remoteEntry: {
              path: "/chunks/",
              name: "remote.js",
            },
          },
          exposes: [],
          shared: [],
          remotes: [],
        }),
      ],
      ["https://cdn.example.com/chunks/remote.js", textResponse("console.log('remote')")],
    ]);

    globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const response = responses.get(url);
      if (!response) {
        throw new Error(`Unexpected fetch URL in test: ${url}`);
      }
      return response.clone();
    };

    const assets = new AssetDownloader(outputDir);
    await assets.init();

    const rewritten = await rewriteHtmlDocument({
      html: `<html><body><code-island data-loader='{"tag":"FEDERATION","val":{"clientModuleUrl":"https://cdn.example.com/components/wf-manifest.json"}}'></code-island></body></html>`,
      pageUrl: "https://example.com/",
      assets,
      removeWebflowBadge: false,
    });

    const $ = load(rewritten);
    const dataLoader = $("code-island").attr("data-loader");
    assert.ok(dataLoader, "Expected rewritten data-loader attribute");

    const parsedLoader = JSON.parse(dataLoader);
    assert.equal(
      parsedLoader?.val?.clientModuleUrl,
      "./code-components/cdn.example.com/components/wf-manifest.json"
    );
  });
});

describe("rewriteHtmlDocument offline path normalization", () => {
  it("rewrites local archive root paths to page-relative paths for nested pages", async () => {
    const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "dxd-offline-paths-"));
    createdTempDirs.push(outputDir);

    const responses = new Map<string, Response>([
      [
        "https://example.com/css/main.css",
        textResponse("body{background:url('/images/from-css.png')}"),
      ],
      ["https://example.com/js/app.js", textResponse("const logo = '/images/logo.png';")],
      ["https://example.com/images/logo.png", binaryResponse("image/png")],
      ["https://example.com/images/logo@2x.png", binaryResponse("image/png")],
      ["https://example.com/images/bg.png", binaryResponse("image/png")],
      ["https://example.com/images/hero.png", binaryResponse("image/png")],
      ["https://example.com/images/from-css.png", binaryResponse("image/png")],
    ]);

    globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const response = responses.get(url);
      if (!response) {
        throw new Error(`Unexpected fetch URL in test: ${url}`);
      }
      return response.clone();
    };

    const assets = new AssetDownloader(outputDir);
    await assets.init();

    const rewritten = await rewriteHtmlDocument({
      html: `
        <html><head>
          <link rel="stylesheet" href="/css/main.css" />
          <script src="/js/app.js"></script>
          <style>.hero{background-image:url('/images/hero.png')}</style>
        </head><body>
          <img src="/images/logo.png" srcset="/images/logo.png 1x, /images/logo@2x.png 2x" />
          <div style="background-image:url('/images/bg.png')"></div>
        </body></html>
      `,
      pageUrl: "https://example.com/docs/guide/",
      assets,
      removeWebflowBadge: false,
    });

    const $ = load(rewritten);
    assert.match($('link[rel="stylesheet"]').attr("href") || "", /^\.\.\/\.\.\/css\//);
    assert.match($("script[src]").attr("src") || "", /^\.\.\/\.\.\/js\//);
    assert.match($("img[src]").attr("src") || "", /^\.\.\/\.\.\/images\//);
    assert.match($("img[src]").attr("srcset") || "", /^\.\.\/\.\.\/images\//);
    assert.match($("style").text(), /\.\.\/\.\.\/images\//);
    assert.match($("div[style]").attr("style") || "", /\.\.\/\.\.\/images\//);

    const cssDir = path.join(outputDir, "css");
    const cssFiles = await fs.readdir(cssDir);
    assert.ok(cssFiles.length > 0, "Expected rewritten CSS file");
    const cssContent = await fs.readFile(path.join(cssDir, cssFiles[0]), "utf8");
    assert.match(cssContent, /\.\.\/images\//);
    assert.doesNotMatch(cssContent, /url\(['"]?\/images\//);
  });
});

describe("rewriteHtmlDocument bounded concurrency", () => {
  it("limits per-page asset fanout with CRAWL_ASSET_CONCURRENCY", async () => {
    const outputDir = await fs.mkdtemp(path.join(os.tmpdir(), "dxd-url-rewriter-concurrency-"));
    createdTempDirs.push(outputDir);
    process.env.CRAWL_ASSET_CONCURRENCY = "2";

    let activeFetches = 0;
    let maxActiveFetches = 0;

    globalThis.fetch = async (input: RequestInfo | URL): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      activeFetches += 1;
      maxActiveFetches = Math.max(maxActiveFetches, activeFetches);
      await new Promise((resolve) => setTimeout(resolve, 10));
      activeFetches -= 1;
      return new Response(new Uint8Array([0, 1, 2]), {
        status: 200,
        headers: {
          "content-type": url.endsWith(".js") ? "application/javascript" : "image/png",
        },
      });
    };

    const assets = new AssetDownloader(outputDir);
    await assets.init();

    await rewriteHtmlDocument({
      html: `
        <html><body>
          <script src="/js/a.js"></script>
          <script src="/js/b.js"></script>
          <script src="/js/c.js"></script>
          <img src="/images/1.png" />
          <img src="/images/2.png" />
          <img src="/images/3.png" />
        </body></html>
      `,
      pageUrl: "https://example.com/",
      assets,
      removeWebflowBadge: false,
    });

    assert.ok(maxActiveFetches <= 2, `expected at most 2 concurrent fetches, saw ${maxActiveFetches}`);
  });
});

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: {
      "content-type": "application/json",
    },
  });
}

function prefixedJsonResponse(data: unknown): Response {
  return new Response(`)]}',\n${JSON.stringify(data)}`, {
    status: 200,
    headers: {
      "content-type": "application/json",
    },
  });
}

function textResponse(text: string): Response {
  return new Response(text, {
    status: 200,
    headers: {
      "content-type": "text/plain",
    },
  });
}

function binaryResponse(contentType: string): Response {
  return new Response(new Uint8Array([0, 1, 2]), {
    status: 200,
    headers: {
      "content-type": contentType,
    },
  });
}

async function assertFileExists(filePath: string): Promise<void> {
  await fs.access(filePath);
}
