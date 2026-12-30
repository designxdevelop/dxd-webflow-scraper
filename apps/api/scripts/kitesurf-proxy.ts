import { fileURLToPath } from "node:url";
import { getPlatformProxy } from "wrangler";
import { renderKitesurf } from "../src/kitesurf.ts";

// Browser Run is the only live binding. No routes, secrets, queues or storage.
export async function openKitesurfProxy(mode: "prefer" | "compare") {
  const proxy = await getPlatformProxy<{ KITESURF_BROWSER: BrowserRun }>({
    configPath: fileURLToPath(new URL("./kitesurf.wrangler.jsonc", import.meta.url)),
    envFiles: [],
    persist: false,
  });
  return {
    send: (request: Request) => renderKitesurf(request, {
      KITESURF_BROWSER: proxy.env.KITESURF_BROWSER,
      CRAWL_KITESURF_MODE: mode,
    }),
    dispose: () => proxy.dispose(),
  };
}
