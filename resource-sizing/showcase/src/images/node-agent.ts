/**
 * What runs on every worker besides the pods, as far as resources go:
 *
 *  - the kernel (cgroups, CFS, OOM killer): shares the CPU between the
 *    containers and kills a container that reaches its memory limit,
 *  - the kubelet's eviction manager: when the node itself runs out of memory
 *    (memory.available below the eviction threshold), it reports the
 *    condition MemoryPressure, taints the node and evicts pods, first the ones
 *    that use the most memory above their request.
 *
 * Webernetes has none of this, so the showcase runs it as a small pod in
 * kube-system on every worker. The numbers come from the usage model.
 */

import { BaseImage, getClock, type ProcessContext, type V1Node, type V1Pod } from "@ngrok/webernetes";
import { EVICTION_HARD_MEMORY_MI, SYSTEM_MEMORY_MI, TAINTS, TIMINGS, WORKER_CAPACITY } from "../config";
import { MERGE_PATCH, hasMemoryPressure, isSystemPod, isTerminating, taintsOf, type Taint } from "../cluster/k8s";
import { formatMemory } from "../cluster/quantity";
import { recordEvent } from "./events";
import { usage, type Workload } from "./usage";

export class NodeAgentImage extends BaseImage {
  static readonly imageName = "showcase/node-agent";
  static readonly imageVersion = "1.0";
  readonly defaultCommand = ["node-agent"];

  override async exec(ctx: ProcessContext, argv: readonly string[]): Promise<number> {
    if (argv[0] !== "node-agent") return await super.exec(ctx, argv);
    const agent = new Agent(ctx, ctx.env.get("NODE_NAME") ?? "");
    ctx.setInterval(() => agent.tick(), TIMINGS.nodeAgentTickMs);
    return await ctx.waitUntilKilled();
  }
}

/** Memory the node has left: capacity minus OS and kubelet, minus all containers. */
export function memoryAvailable(node: string): number {
  return WORKER_CAPACITY.memory - SYSTEM_MEMORY_MI - usage.nodeUsage(node).memory;
}

class Agent {
  private busy = false;
  /** Last time memory was below the threshold. */
  private lastLowMs = 0;
  /** The pod being evicted; the next one is evicted only when it is gone. */
  private evicting: string | undefined;

  constructor(
    private readonly ctx: ProcessContext,
    private readonly nodeName: string,
  ) {}

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const killed of usage.tickNode(this.nodeName, TIMINGS.nodeAgentTickMs)) await this.reportOomKill(killed);
      await this.checkMemoryPressure();
    } catch {
      // Try again in the next tick.
    } finally {
      this.busy = false;
    }
  }

  private async reportOomKill(workload: Workload): Promise<void> {
    const pod = await this.readPod(workload);
    if (!pod) return;
    await recordEvent(
      this.ctx,
      { component: "kernel-monitor", host: this.nodeName },
      pod,
      "Warning",
      "OOMKilling",
      `Memory cgroup out of memory: Killed process of container ${workload.app} in pod ${workload.pod}: ` +
        `it used ${formatMemory(Math.round(workload.memory))}, its limit is ${formatMemory(workload.limits.memory ?? 0)}`,
    );
  }

  private async checkMemoryPressure(): Promise<void> {
    const now = getClock(this.ctx).nowMs();
    const available = memoryAvailable(this.nodeName);
    const node = await this.ctx.api.corev1.readNode({ name: this.nodeName });
    const pressure = hasMemoryPressure(node);
    if (available < EVICTION_HARD_MEMORY_MI) {
      this.lastLowMs = now;
      if (!pressure) {
        await this.setMemoryPressure(node, true);
        await recordEvent(this.ctx, this.source(), node, "Warning", "EvictionThresholdMet", "Attempting to reclaim memory");
      }
      await this.evictOne(available);
    } else if (pressure && now - this.lastLowMs > TIMINGS.evictionPressureTransitionMs) {
      await this.setMemoryPressure(node, false);
      await recordEvent(this.ctx, this.source(), node, "Normal", "NodeHasSufficientMemory", `Node ${this.nodeName} status is now: NodeHasSufficientMemory`);
    }
  }

  /**
   * The kubelet's ranking: first the pods that use more memory than they
   * request, by how much they are above it; then the others, by usage.
   * (The real kubelet also looks at the pod priority.)
   */
  private async evictOne(available: number): Promise<void> {
    const workloads = usage.onNode(this.nodeName);
    if (this.evicting && workloads.some((w) => w.pod === this.evicting)) return;
    this.evicting = undefined;
    const above = (w: Workload) => w.memory - (w.requests.memory ?? 0);
    const ranked = workloads.sort((a, b) => Number(above(b) > 0) - Number(above(a) > 0) || above(b) - above(a));
    const victim = ranked[0];
    const pod = victim ? await this.readPod(victim) : undefined;
    if (!victim || !pod || isTerminating(pod) || isSystemPod(pod)) return;

    this.evicting = victim.pod;
    await recordEvent(
      this.ctx,
      this.source(),
      pod,
      "Warning",
      "Evicted",
      `The node was low on resource: memory. Threshold quantity: ${formatMemory(EVICTION_HARD_MEMORY_MI)}, ` +
        `available: ${formatMemory(Math.max(0, Math.round(available)))}. Container ${victim.app} was using ` +
        `${formatMemory(Math.round(victim.memory))}, request is ${formatMemory(victim.requests.memory ?? 0)}, has larger consumption of memory.`,
    );
    await this.ctx.api.corev1.deleteNamespacedPod({ name: victim.pod, namespace: victim.namespace, gracePeriodSeconds: 0 });
  }

  /** Sets the condition and the matching taint, as the kubelet and the node lifecycle controller do. */
  private async setMemoryPressure(node: V1Node, on: boolean): Promise<void> {
    const now = getClock(this.ctx).now();
    const conditions = (node.status?.conditions ?? []).map((c) =>
      c.type === "MemoryPressure"
        ? {
            ...c,
            status: on ? "True" : "False",
            reason: on ? "KubeletHasInsufficientMemory" : "KubeletHasSufficientMemory",
            message: on ? "kubelet has insufficient memory available" : "kubelet has sufficient memory available",
            lastTransitionTime: now,
          }
        : c,
    );
    const taints: Taint[] = taintsOf(node).filter((t) => t.key !== TAINTS.memoryPressure);
    if (on) taints.push({ key: TAINTS.memoryPressure, effect: "NoSchedule", timeAdded: now.toISOString() });
    await this.ctx.api.corev1.patchNode({ name: this.nodeName, body: { spec: { taints }, status: { conditions } } }, MERGE_PATCH);
  }

  private async readPod(workload: Workload): Promise<V1Pod | undefined> {
    try {
      return await this.ctx.api.corev1.readNamespacedPod({ name: workload.pod, namespace: workload.namespace });
    } catch {
      return undefined;
    }
  }

  private source() {
    return { component: "kubelet", host: this.nodeName };
  }
}
