/**
 * The backend: the business logic. It is stateless, so any replica can
 * handle any request, and it stores each order in the database.
 */

import type { ProcessContext } from "@ngrok/webernetes";
import { AppImage, callTier, json, origin, UpstreamError, type AppProcess, type Origin } from "./app-image";
import type { StoredOrder } from "./database";

export interface BackendOrder extends StoredOrder {
  backend: Origin;
}

export class BackendImage extends AppImage {
  static readonly imageName = "shop/backend";
  static readonly imageVersion = "1.0";
  readonly defaultCommand = ["backend"];
  protected readonly tier = "backend";

  protected start(ctx: ProcessContext): AppProcess {
    return {
      async handle(request) {
        if (request.url.pathname !== "/orders" || request.method !== "POST") {
          return json(404, { error: "not found" });
        }
        try {
          const stored = await callTier<StoredOrder>(ctx, "db", "/orders", 201);
          const order: BackendOrder = { ...stored, backend: origin(ctx) };
          return json(201, order);
        } catch (error) {
          if (!(error instanceof UpstreamError)) throw error;
          return json(503, { error: error.message });
        }
      },
    };
  }
}
