/**
 * A teaching version of kube-scheduler. It replaces the Webernetes scheduler,
 * which knows neither taints nor resources.
 *
 * For every pod without a node it runs the two phases of the real scheduler:
 *   1. Filter: drop nodes the pod cannot run on: NotReady, cordoned, a taint
 *      the pod does not tolerate, or not enough free CPU or memory
 *      (NodeResourcesFit: requests of the pods on the node + this pod's
 *      requests must fit into the node's allocatable).
 *   2. Score: rank the remaining nodes. Like the default NodeResourcesFit
 *      strategy LeastAllocated: the node with the most free CPU and memory
 *      (after placing the pod) wins.
 * Then it writes a Binding. The scheduler only looks at requests, never at
 * what the pods really use.
 */

import { BaseImage, type ProcessContext, type V1Node, type V1Pod } from "@ngrok/webernetes";
import { TIMINGS } from "../config";
import { allocatable, isNodeReady, isTerminal, isTerminating, podKey, taintsOf, tolerates } from "../cluster/k8s";
import { podRequests, type Amounts } from "../cluster/quantity";
import { recordEvent } from "./events";

export const SCHEDULER_NAME = "default-scheduler";
const SOURCE = { component: SCHEDULER_NAME };

/** For scoring only, like the real scheduler: a pod without requests counts as 100m CPU and 200Mi. */
const NON_ZERO_DEFAULT = { cpu: 100, memory: 200 };

interface Decision {
  node?: string;
  message: string;
}

type Requested = Map<string, { cpu: number; memory: number }>;

export class KubeSchedulerImage extends BaseImage {
  static readonly imageName = "showcase/kube-scheduler";
  static readonly imageVersion = "1.0";
  readonly defaultCommand = ["kube-scheduler"];

  private busy = false;
  /** Last FailedScheduling message per pod, so a waiting pod does not flood the event log. */
  private readonly lastFailure = new Map<string, string>();

  override async exec(ctx: ProcessContext, argv: readonly string[]): Promise<number> {
    if (argv[0] !== "kube-scheduler") return await super.exec(ctx, argv);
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
    const requested = requestedPerNode(pods);
    for (const pod of waiting) {
      const decision = decide(pod, nodes, requested);
      if (decision.node) {
        await bind(ctx, pod, decision.node);
        const current = requested.get(decision.node) ?? { cpu: 0, memory: 0 };
        const add = podRequests(pod);
        requested.set(decision.node, { cpu: current.cpu + (add.cpu ?? 0), memory: current.memory + (add.memory ?? 0) });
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

/**
 * The requests of all pods bound to each node. Terminating pods still count
 * until they are gone: their containers may still be running.
 */
export function requestedPerNode(pods: V1Pod[]): Requested {
  const result: Requested = new Map();
  for (const pod of pods) {
    const node = pod.spec?.nodeName;
    if (!node || isTerminal(pod)) continue;
    const requests = podRequests(pod);
    const current = result.get(node) ?? { cpu: 0, memory: 0 };
    result.set(node, { cpu: current.cpu + (requests.cpu ?? 0), memory: current.memory + (requests.memory ?? 0) });
  }
  return result;
}

/** Phase 1 (filter) and phase 2 (score) for one pod. */
function decide(pod: V1Pod, nodes: V1Node[], requested: Requested): Decision {
  const want = podRequests(pod);
  const rejected = new Map<string, number>();
  const feasible: V1Node[] = [];
  for (const node of nodes) {
    const reasons = filterReasons(pod, node, want, requested);
    for (const reason of reasons) rejected.set(reason, (rejected.get(reason) ?? 0) + 1);
    if (reasons.length === 0) feasible.push(node);
  }
  const rejectedText = [...rejected].map(([reason, count]) => `${count} ${reason}`).join(", ");

  if (feasible.length === 0) {
    return {
      message:
        `0/${nodes.length} nodes are available: ${rejectedText}. ` +
        `preemption: 0/${nodes.length} nodes are available: no lower-priority pods to preempt.`,
    };
  }

  const scored = feasible
    .map((node) => ({ name: node.metadata?.name ?? "", score: leastAllocatedScore(node, want, requested) }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  const winner = scored[0];
  const scores = scored.map((s) => `${s.name}: ${s.score}`).join(", ");
  const filterText = rejectedText ? `filtered out ${rejectedText}` : "no node filtered out";
  return {
    node: winner.name,
    message: `Successfully assigned ${podKey(pod)} to ${winner.name} (filter: ${filterText}; score LeastAllocated: ${scores})`,
  };
}

/** Why the pod cannot run on this node; empty if it can. Same wording as the real scheduler. */
function filterReasons(pod: V1Pod, node: V1Node, want: Amounts, requested: Requested): string[] {
  if (!isNodeReady(node)) return ["node(s) were not ready"];
  if (node.spec?.unschedulable) return ["node(s) were unschedulable"];
  const blocking = taintsOf(node).find((taint) => taint.effect !== "PreferNoSchedule" && !tolerates(pod.spec?.tolerations, taint));
  if (blocking) return [`node(s) had untolerated taint {${blocking.key}: ${blocking.value ?? ""}}`];

  const free = allocatable(node);
  const used = requested.get(node.metadata?.name ?? "") ?? { cpu: 0, memory: 0 };
  const reasons: string[] = [];
  if ((want.cpu ?? 0) > free.cpu - used.cpu) reasons.push("Insufficient cpu");
  if ((want.memory ?? 0) > free.memory - used.memory) reasons.push("Insufficient memory");
  return reasons;
}

/** 0 … 100: the average share of CPU and memory that stays free after placing the pod. */
function leastAllocatedScore(node: V1Node, want: Amounts, requested: Requested): number {
  const free = allocatable(node);
  const used = requested.get(node.metadata?.name ?? "") ?? { cpu: 0, memory: 0 };
  const cpu = (free.cpu - used.cpu - (want.cpu ?? NON_ZERO_DEFAULT.cpu)) / free.cpu;
  const memory = (free.memory - used.memory - (want.memory ?? NON_ZERO_DEFAULT.memory)) / free.memory;
  return Math.round(((cpu + memory) / 2) * 100);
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
