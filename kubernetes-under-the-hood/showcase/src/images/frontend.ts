/**
 * The frontend: answers the users. It does no work of its own and asks the
 * backend for each order. Two versions exist, for the rolling update.
 */

import type { ProcessContext } from "@ngrok/webernetes";
import { AppImage, callTier, json, origin, UpstreamError, type AppProcess } from "./app-image";
import type { BackendOrder } from "./backend";

/** What a user gets back: the order, and which pods of each tier handled it. */
export interface ShopResponse extends BackendOrder {
  frontend: ReturnType<typeof origin>;
  version: string;
}

export class FrontendImage extends AppImage {
  static readonly imageName = "shop/frontend";
  static readonly imageVersion: string = "1.0";
  readonly defaultCommand = ["frontend"];
  protected readonly tier = "frontend";

  protected get version(): string {
    return "v1";
  }

  protected start(ctx: ProcessContext): AppProcess {
    const version = this.version;
    const header = { "x-pod": [ctx.pod.name], "x-version": [version] };
    return {
      async handle() {
        try {
          const order = await callTier<BackendOrder>(ctx, "backend", "/orders", 201);
          const response: ShopResponse = { ...order, frontend: origin(ctx), version };
          return json(200, response, header);
        } catch (error) {
          if (!(error instanceof UpstreamError)) throw error;
          return json(503, { error: error.message, frontend: origin(ctx) }, header);
        }
      },
    };
  }
}

export class FrontendImageV2 extends FrontendImage {
  static override readonly imageVersion: string = "2.0";

  protected override get version(): string {
    return "v2";
  }
}
