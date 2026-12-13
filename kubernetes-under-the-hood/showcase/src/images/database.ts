/**
 * A simulated database that can scale. It keeps its data in memory, without
 * a volume, and copies every write to all other running replicas.
 *
 * - A new replica copies the data of a running one before it reports ready.
 * - As long as one replica runs, no order is lost.
 * - A replica leaves the group as soon as it gets SIGTERM.
 * - When the last replica stops, the data is gone: the next one starts again
 *   at order 1 (see the storage lesson).
 */

import type { ProcessContext } from "@ngrok/webernetes";
import { TIMINGS } from "../config";
import { AppImage, json, origin, type AppProcess, type Origin } from "./app-image";
import { ReplicaGroup } from "./replica-group";

export interface StoredOrder {
  order: number;
  db: Origin & { replicas: number };
}

/** All database replicas of the cluster. Shared by every database container of the page. */
const replicas = new ReplicaGroup();

export class DatabaseImage extends AppImage {
  static readonly imageName = "shop/database";
  static readonly imageVersion = "1.0";
  readonly defaultCommand = ["database"];
  protected readonly tier = "db";

  protected start(ctx: ProcessContext): AppProcess {
    const replica = replicas.join(ctx.pod.name);
    let ready = replica.copiedFrom === undefined;
    if (replica.copiedFrom) {
      ctx.writeStdout(`copying ${replica.orders} orders from ${replica.copiedFrom}\n`);
      ctx.setTimeout(() => {
        ready = true;
      }, TIMINGS.databaseSyncMs);
    } else {
      ctx.writeStdout("no other replica is running: starting with an empty database\n");
    }
    let shuttingDown = false;
    const leave = () => {
      shuttingDown = true;
      replicas.leave(replica);
    };
    return {
      isReady: () => ready && !shuttingDown,
      terminate: leave,
      stop: leave,
      async handle(request) {
        if (request.url.pathname !== "/orders" || request.method !== "POST") {
          return json(404, { error: "not found" });
        }
        if (shuttingDown) {
          return json(503, { error: `db replica ${ctx.pod.name} is shutting down` });
        }
        const order = replicas.write(replica);
        const stored: StoredOrder = { order, db: { ...origin(ctx), replicas: replicas.size } };
        return json(201, stored);
      },
    };
  }
}
