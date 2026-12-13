/**
 * A teaching version of kube-scheduler. It replaces the Webernetes scheduler,
 * which ignores taints, node readiness and cordoned nodes.
 *
 * For every pod without a node it runs the two phases of the real scheduler:
 *   1. Filter: drop nodes the pod cannot run on (NotReady, cordoned, untolerated taint).
 *   2. Score:  rank the remaining nodes. Here: the node with the fewest pods wins.
 * Then it writes a Binding to the API server. The kubelet of that node starts the pod.
 */

import { BaseImage, type ProcessContext, type V1Node, type V1Pod } from "@ngrok/webernetes";
import { TIMINGS } from "../config";
import { isNodeReady, isSystemPod, isTerminating, podKey, taintsOf, tolerates } from "../cluster/k8s";
import { recordEvent } from "./events";

export const SCHEDULER_NAME = "default-scheduler";
const SOURCE = { component: SCHEDULER_NAME };

interface Decision {
  node?: string;
  message: string;
}

export class KubeSchedulerImage extends BaseImage {
  static readonly imageName = "showcase/kube-scheduler";
  static readonly imageVersion = "1.0";
  readonly defaultCommand = ["kube-scheduler"];

  private busy = false;
  /** Last FailedScheduling message per pod, so a waiting pod does not flood the event log. */
  private readonly lastFailure = new Map<string, string>();

  override async exec(ctx: ProcessContext, argv: readonly string[]): Promise<number> {
    if (argv[0] !== "kube-scheduler") {
      return await super.exec(ctx, argv);
    }
    ctx.setInterval(() => this.runCycle(ctx), TIMINGS.schedulerPollMs);
    return await ctx.waitUntilKilled();
  }

  private async runCycle(ctx: ProcessContext): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.scheduleWaitingPods(ctx);
    } catch {
      // The API may be busy or a pod may be gone; the next cycle tries again.
    } finally {
      this.busy = false;
    }
  }

  private async scheduleWaitingPods(ctx: ProcessContext): Promise<void> {
    const pods = (await ctx.api.corev1.listPodForAllNamespaces()).items;
    const waiting = pods.filter(needsScheduling).sort(byCreationTime);
    if (waiting.length === 0) return;

    const nodes = (await ctx.api.corev1.listNode()).items;
    const podsPerNode = countPodsPerNode(pods);
    for (const pod of waiting) {
      const decision = decide(pod, nodes, podsPerNode);
      if (decision.node) {
        await bind(ctx, pod, decision.node);
        podsPerNode.set(decision.node, (podsPerNode.get(decision.node) ?? 0) + 1);
        this.lastFailure.delete(podKey(pod));
        await recordEvent(ctx, SOURCE, pod, "Normal", "Scheduled", decision.message);
      } else if (this.lastFailure.get(podKey(pod)) !== decision.message) {
        this.lastFailure.set(podKey(pod), decision.message);
        await recordEvent(ctx, SOURCE, pod, "Warning", "FailedScheduling", decision.message);
      }
    }
  }
}

function needsScheduling(pod: V1Pod): boolean {
  const schedulerName = pod.spec?.schedulerName ?? SCHEDULER_NAME;
  return !pod.spec?.nodeName && !isTerminating(pod) && schedulerName === SCHEDULER_NAME;
}

function byCreationTime(a: V1Pod, b: V1Pod): number {
  return new Date(a.metadata?.creationTimestamp ?? 0).getTime() - new Date(b.metadata?.creationTimestamp ?? 0).getTime();
}

function countPodsPerNode(pods: V1Pod[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const pod of pods) {
    const node = pod.spec?.nodeName;
    if (node && !isSystemPod(pod) && !isTerminating(pod)) {
      counts.set(node, (counts.get(node) ?? 0) + 1);
    }
  }
  return counts;
}

/** Phase 1 (filter) and phase 2 (score) for one pod. */
function decide(pod: V1Pod, nodes: V1Node[], podsPerNode: Map<string, number>): Decision {
  const rejected = new Map<string, number>();
  const feasible: string[] = [];
  for (const node of nodes) {
    const reason = filterReason(pod, node);
    if (reason) rejected.set(reason, (rejected.get(reason) ?? 0) + 1);
    else feasible.push(node.metadata?.name ?? "");
  }
  const rejectedText = [...rejected].map(([reason, count]) => `${count} node(s) ${reason}`).join(", ");

  if (feasible.length === 0) {
    return { message: `0/${nodes.length} nodes are available: ${rejectedText}.` };
  }

  const scored = feasible
    .map((name) => ({ name, pods: podsPerNode.get(name) ?? 0 }))
    .sort((a, b) => a.pods - b.pods || a.name.localeCompare(b.name));
  const winner = scored[0];
  const scores = scored.map((s) => `${s.name}: ${s.pods} pod(s)`).join(", ");
  const filterText = rejectedText ? `filtered out ${rejectedText}` : "no node filtered out";
  return {
    node: winner.name,
    message:
      `Successfully assigned ${podKey(pod)} to ${winner.name} ` +
      `(filter: ${filterText}; score: fewest pods wins, ${scores})`,
  };
}

/** Why the pod cannot run on this node, or undefined if it can. */
function filterReason(pod: V1Pod, node: V1Node): string | undefined {
  if (!isNodeReady(node)) return "were not ready";
  if (node.spec?.unschedulable) return "were unschedulable (cordoned)";
  const blocking = taintsOf(node).find(
    (taint) => taint.effect !== "PreferNoSchedule" && !tolerates(pod.spec?.tolerations, taint),
  );
  if (blocking) return `had untolerated taint {${blocking.key}}`;
  return undefined;
}

async function bind(ctx: ProcessContext, pod: V1Pod, nodeName: string): Promise<void> {
  const name = pod.metadata?.name ?? "";
  const namespace = pod.metadata?.namespace ?? "default";
  await ctx.api.corev1.createNamespacedPodBinding({
    name,
    namespace,
    body: {
      apiVersion: "v1",
      kind: "Binding",
      metadata: { name, namespace },
      target: { apiVersion: "v1", kind: "Node", name: nodeName },
    },
  });
}
