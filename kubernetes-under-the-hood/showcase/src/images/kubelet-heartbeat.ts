/**
 * The heartbeat part of the kubelet: it regularly tells the API server that
 * its node is alive. The Webernetes kubelet does not do this, so the showcase
 * runs it as an extra process on every node. When the node fails, the
 * heartbeat stops with it.
 *
 * Real Kubernetes renews a Lease object in the namespace kube-node-lease
 * instead, and updates the node status less often.
 */

import { BaseImage, getClock, type ProcessContext } from "@ngrok/webernetes";
import { TIMINGS } from "../config";
import { MERGE_PATCH, readyCondition } from "../cluster/k8s";

export class KubeletHeartbeatImage extends BaseImage {
  static readonly imageName = "showcase/kubelet-heartbeat";
  static readonly imageVersion = "1.0";
  readonly defaultCommand = ["heartbeat"];

  override async exec(ctx: ProcessContext, argv: readonly string[]): Promise<number> {
    if (argv[0] !== "heartbeat") {
      return await super.exec(ctx, argv);
    }
    const nodeName = ctx.env.get("NODE_NAME") ?? "";
    const beat = () => sendHeartbeat(ctx, nodeName).catch(() => undefined);
    await beat();
    ctx.setInterval(beat, TIMINGS.heartbeatIntervalMs);
    return await ctx.waitUntilKilled();
  }
}

async function sendHeartbeat(ctx: ProcessContext, nodeName: string): Promise<void> {
  const node = await ctx.api.corev1.readNode({ name: nodeName });
  const previous = readyCondition(node);
  const now = getClock(ctx).now();
  const wasReady = previous?.status === "True";
  await ctx.api.corev1.patchNode(
    {
      name: nodeName,
      body: {
        status: {
          conditions: [
            {
              type: "Ready",
              status: "True",
              reason: "KubeletReady",
              message: "kubelet is posting ready status",
              lastHeartbeatTime: now,
              lastTransitionTime: wasReady ? previous?.lastTransitionTime : now,
            },
          ],
        },
      },
    },
    MERGE_PATCH,
  );
}
