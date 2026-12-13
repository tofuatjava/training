/**
 * The node lifecycle controller, part of kube-controller-manager. Webernetes
 * has none, so the showcase brings its own. It watches the heartbeats:
 *
 *   1. No heartbeat for nodeMonitorGracePeriod: the node's Ready condition
 *      becomes Unknown, the node gets the taint node.kubernetes.io/unreachable
 *      and its pods are marked NotReady. The EndpointSlice controller then
 *      removes them from their Services, so no more traffic goes there.
 *   2. Still unreachable after podEvictionTimeout: the pods are evicted
 *      (deleted). Their ReplicaSets create replacements, which the scheduler
 *      places on healthy nodes. The old pods stay "Terminating", because no
 *      kubelet is left to confirm that their containers are gone.
 *   3. Pod garbage collection: when a node object is deleted, its pods are
 *      removed for good.
 */

import { BaseImage, getClock, type ProcessContext, type V1Node, type V1Pod } from "@ngrok/webernetes";
import { TIMINGS, TAINTS } from "../config";
import {
  MERGE_PATCH,
  hasTaint,
  isSystemPod,
  isTerminating,
  lastHeartbeatMs,
  readyCondition,
  taintsOf,
  type Taint,
} from "../cluster/k8s";
import { recordEvent } from "./events";

const SOURCE = { component: "node-controller" };
const POD_GC_SOURCE = { component: "pod-garbage-collector" };

export class NodeLifecycleControllerImage extends BaseImage {
  static readonly imageName = "showcase/node-lifecycle-controller";
  static readonly imageVersion = "1.0";
  readonly defaultCommand = ["node-lifecycle-controller"];

  private busy = false;

  override async exec(ctx: ProcessContext, argv: readonly string[]): Promise<number> {
    if (argv[0] !== "node-lifecycle-controller") {
      return await super.exec(ctx, argv);
    }
    ctx.setInterval(() => this.runCycle(ctx), TIMINGS.nodeMonitorPeriodMs);
    return await ctx.waitUntilKilled();
  }

  private async runCycle(ctx: ProcessContext): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const nodes = (await ctx.api.corev1.listNode()).items;
      const pods = (await ctx.api.corev1.listPodForAllNamespaces()).items;
      for (const node of nodes) {
        await monitorNode(ctx, node, podsOn(pods, node));
      }
      await collectOrphanedPods(ctx, pods, nodes);
    } catch {
      // Try again in the next cycle.
    } finally {
      this.busy = false;
    }
  }
}

function podsOn(pods: V1Pod[], node: V1Node): V1Pod[] {
  return pods.filter((pod) => pod.spec?.nodeName === node.metadata?.name && !isSystemPod(pod));
}

async function monitorNode(ctx: ProcessContext, node: V1Node, pods: V1Pod[]): Promise<void> {
  const now = getClock(ctx).nowMs();
  const condition = readyCondition(node);
  const heartbeat = lastHeartbeatMs(node) ?? now;

  if (condition?.status === "True" && now - heartbeat > TIMINGS.nodeMonitorGracePeriodMs) {
    await markUnreachable(ctx, node, pods);
    return;
  }
  const since = new Date(condition?.lastTransitionTime ?? now).getTime();
  if (condition?.status !== "True" && now - since > TIMINGS.podEvictionTimeoutMs) {
    await evictPods(ctx, pods);
  }
}

async function markUnreachable(ctx: ProcessContext, node: V1Node, pods: V1Pod[]): Promise<void> {
  const name = node.metadata?.name ?? "";
  const now = getClock(ctx).now();
  const condition = readyCondition(node);
  const taints: Taint[] = taintsOf(node).filter((t) => t.key !== TAINTS.unreachable);
  taints.push(
    { key: TAINTS.unreachable, effect: "NoSchedule", timeAdded: now.toISOString() },
    { key: TAINTS.unreachable, effect: "NoExecute", timeAdded: now.toISOString() },
  );
  await ctx.api.corev1.patchNode(
    {
      name,
      body: {
        spec: { taints },
        status: {
          conditions: [
            {
              type: "Ready",
              status: "Unknown",
              reason: "NodeStatusUnknown",
              message: "Kubelet stopped posting node status.",
              lastHeartbeatTime: condition?.lastHeartbeatTime,
              lastTransitionTime: now,
            },
          ],
        },
      },
    },
    MERGE_PATCH,
  );
  await recordEvent(ctx, SOURCE, node, "Normal", "NodeNotReady", `Node ${name} status is now: NodeNotReady`);

  for (const pod of pods.filter((p) => !isTerminating(p))) {
    await markPodNotReady(ctx, pod);
  }
}

async function markPodNotReady(ctx: ProcessContext, pod: V1Pod): Promise<void> {
  const conditions = (pod.status?.conditions ?? []).map((c) =>
    c.type === "Ready" ? { ...c, status: "False", reason: "NodeNotReady" } : c,
  );
  await ctx.api.corev1.patchNamespacedPodStatus(
    {
      name: pod.metadata?.name ?? "",
      namespace: pod.metadata?.namespace ?? "default",
      body: { status: { conditions } },
    },
    MERGE_PATCH,
  );
  await recordEvent(ctx, SOURCE, pod, "Warning", "NodeNotReady", "Node is not ready");
}

async function evictPods(ctx: ProcessContext, pods: V1Pod[]): Promise<void> {
  for (const pod of pods.filter((p) => !isTerminating(p))) {
    await ctx.api.corev1.deleteNamespacedPod({
      name: pod.metadata?.name ?? "",
      namespace: pod.metadata?.namespace ?? "default",
    });
    await recordEvent(
      ctx,
      { component: "taint-eviction-controller" },
      pod,
      "Normal",
      "TaintManagerEviction",
      `Marking for deletion Pod ${pod.metadata?.namespace}/${pod.metadata?.name}`,
    );
  }
}

/** Pods whose node object no longer exists are deleted immediately. */
async function collectOrphanedPods(ctx: ProcessContext, pods: V1Pod[], nodes: V1Node[]): Promise<void> {
  const nodeNames = new Set(nodes.map((node) => node.metadata?.name));
  const orphans = pods.filter((pod) => pod.spec?.nodeName && !nodeNames.has(pod.spec.nodeName) && !isSystemPod(pod));
  for (const pod of orphans) {
    await ctx.api.corev1.deleteNamespacedPod({
      name: pod.metadata?.name ?? "",
      namespace: pod.metadata?.namespace ?? "default",
      gracePeriodSeconds: 0,
    });
    await recordEvent(
      ctx,
      POD_GC_SOURCE,
      pod,
      "Normal",
      "PodGarbageCollected",
      `Deleted orphaned pod: node ${pod.spec?.nodeName} no longer exists`,
    );
  }
}

/** Used by the UI to show whether a node carries the unreachable taint. */
export function isUnreachable(node: V1Node): boolean {
  return hasTaint(node, TAINTS.unreachable);
}
