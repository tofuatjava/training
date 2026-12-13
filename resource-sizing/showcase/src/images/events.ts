/** Lets the showcase's own control-plane components write Kubernetes Events, like the real ones do. */

import { getClock, type ProcessContext, type V1Node, type V1Pod } from "@ngrok/webernetes";

export type EventType = "Normal" | "Warning";

export interface EventSource {
  component: string;
  host?: string;
}

export async function recordEvent(
  ctx: ProcessContext,
  source: EventSource,
  object: V1Pod | V1Node,
  type: EventType,
  reason: string,
  message: string,
): Promise<void> {
  const kind = "spec" in object && object.spec && "containers" in object.spec ? "Pod" : "Node";
  const namespace = kind === "Pod" ? (object.metadata?.namespace ?? "default") : "default";
  const now = getClock(ctx).now();
  try {
    await ctx.api.corev1.createNamespacedEvent({
      namespace,
      body: {
        metadata: { generateName: `${object.metadata?.name ?? "object"}.`, namespace },
        involvedObject: {
          kind,
          apiVersion: "v1",
          name: object.metadata?.name,
          namespace: kind === "Pod" ? namespace : undefined,
          uid: object.metadata?.uid,
        },
        type,
        reason,
        message,
        source,
        reportingComponent: source.component,
        reportingInstance: source.host,
        firstTimestamp: now,
        lastTimestamp: now,
        count: 1,
      },
    });
  } catch {
    // Events are best effort, as in Kubernetes.
  }
}
