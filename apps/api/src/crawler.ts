import { Container } from "@cloudflare/containers";
import type { Env } from "./index.js";
import { renderKitesurf } from "./kitesurf.js";
import { crawlerEnv } from "./crawler-env.js";

/**
 * Singleton crawler container. It has no HTTP server: it drains the Postgres queue and exits,
 * which stops the container (and billing). sleepAfter is only a safety ceiling; kicks while it
 * is running renew it.
 */
export class Crawler extends Container<Env> {
  // Register via the inherited setter so ContainerProxy can look up this class.
  static {
    this.outboundByHost = { "kitesurf.internal": renderKitesurf };
  }

  sleepAfter = "2h";

  async kick(crawlId?: string): Promise<void> {
    if (this.ctx.container?.running) {
      this.renewActivityTimeout();
      return;
    }

    await this.start({ envVars: crawlerEnv(this.env, crawlId) });
  }

  override onStop(params: { exitCode?: number; reason?: string }) {
    console.log(`[Crawler] container stopped`, params);
  }
}
