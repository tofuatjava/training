/**
 * What the containers really use, and how a node shares its CPU and memory
 * between them. This is the part of a real node that the Linux kernel does
 * (cgroups, the CFS scheduler, the OOM killer) and that cAdvisor and the
 * metrics-server report. All containers run in the same browser tab, so they
 * share this one object; each node agent computes its own node.
 *
 * CPU is compressible: when the containers on a node want more CPU than
 * there is, each one gets a share in proportion to its CPU request (cgroup
 * cpu.weight), but never more than its limit (CFS quota). Work then simply
 * takes longer.
 *
 * Memory is not compressible: a container above its memory limit is killed
 * at once (OOMKilled). A container without a limit can grow until the node
 * runs out; then the kubelet evicts pods (see node-agent.ts).
 */

import { APPS, REPORT_USAGE, USAGE, WORKER_ALLOCATABLE, type AppName, type ReportMode } from "../config";
import type { Amounts } from "../cluster/quantity";

/** CPU weight of a container without CPU request (cgroup cpu.shares = 2). */
const MIN_SHARES = 2;
/** A container that gets less than this part of the CPU it wants counts as starved. */
const STARVED_BELOW = 0.95;

export interface Workload {
  readonly app: AppName;
  readonly namespace: string;
  readonly pod: string;
  readonly node: string;
  readonly requests: Amounts;
  readonly limits: Amounts;
  readonly mode: ReportMode;
  /** Current memory use in MiB. */
  memory: number;
  /** CPU the container wants right now, and what it got in the last tick. */
  cpuWanted: number;
  cpuGranted: number;
  /** Held back by its own CPU limit (CFS throttling). */
  throttled: boolean;
  /** Got less CPU than it wanted although its limit allows more: the neighbours took it. */
  starved: boolean;
  /** Stops the container. Set by the image that runs it. */
  readonly kill: (reason: "OOMKilled") => void;
}

export interface NodeUsage {
  cpu: number;
  memory: number;
}

export type WorkloadInit = Omit<Workload, "memory" | "cpuWanted" | "cpuGranted" | "throttled" | "starved">;

type Listener = () => void;

export class UsageModel {
  /** True while user traffic runs: frontend and catalog then need more CPU. */
  underLoad = false;
  private readonly workloads = new Set<Workload>();
  private readonly listeners: Listener[] = [];

  register(init: WorkloadInit): Workload {
    const workload: Workload = { ...init, memory: baseMemory(init), cpuWanted: 0, cpuGranted: 0, throttled: false, starved: false };
    workload.cpuWanted = cpuWanted(workload, this.underLoad);
    workload.cpuGranted = workload.cpuWanted;
    this.workloads.add(workload);
    this.notify();
    return workload;
  }

  unregister(workload: Workload): void {
    this.workloads.delete(workload);
    this.notify();
  }

  onNode(node: string): Workload[] {
    return [...this.workloads].filter((w) => w.node === node);
  }

  /** The running container of a pod. */
  pod(namespace: string | undefined, name: string | undefined): Workload | undefined {
    return [...this.workloads].find((w) => w.namespace === namespace && w.pod === name);
  }

  nodeUsage(node: string): NodeUsage {
    return this.onNode(node).reduce((sum, w) => ({ cpu: sum.cpu + w.cpuGranted, memory: sum.memory + w.memory }), { cpu: 0, memory: 0 });
  }

  /**
   * One step of the kernel on a node: share the CPU, grow the memory, kill
   * containers above their memory limit. Returns the containers it killed.
   */
  tickNode(node: string, elapsedMs: number): Workload[] {
    const workloads = this.onNode(node);
    for (const w of workloads) {
      w.cpuWanted = cpuWanted(w, this.underLoad);
      w.memory += REPORT_USAGE[w.mode].leakMiPerSecond * (w.app === "report-builder" ? elapsedMs / 1000 : 0);
    }
    shareCpu(workloads, WORKER_ALLOCATABLE.cpu);

    const killed = workloads.filter((w) => w.limits.memory !== undefined && w.memory >= w.limits.memory);
    for (const w of killed) {
      this.workloads.delete(w);
      w.kill("OOMKilled");
    }
    this.notify();
    return killed;
  }

  onChange(listener: Listener): void {
    this.listeners.push(listener);
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

function baseMemory(w: WorkloadInit): number {
  return w.app === "report-builder" ? REPORT_USAGE[w.mode].memory : USAGE[w.app].memory;
}

function cpuWanted(w: Workload, underLoad: boolean): number {
  if (w.app === "report-builder") return REPORT_USAGE[w.mode].cpu;
  const usage = USAGE[w.app];
  const servesUsers = APPS[w.app].service !== undefined;
  return underLoad && servesUsers ? usage.cpuLoad : usage.cpuIdle;
}

/**
 * Shares the node's CPU like the Linux CFS scheduler with cgroups:
 *  - no container gets more than its limit (or more than it wants),
 *  - if the rest is not enough for all, it is shared in proportion to the
 *    CPU requests (cpu.weight); what a container does not need goes to the others.
 */
export function shareCpu(workloads: Workload[], capacity: number): void {
  const cap = (w: Workload) => Math.min(w.cpuWanted, w.limits.cpu ?? Infinity);
  for (const w of workloads) w.cpuGranted = 0;
  let open = workloads.filter((w) => cap(w) > 0);
  let left = capacity;
  while (open.length && left > 0.5) {
    const weights = open.reduce((sum, w) => sum + weight(w), 0);
    const perWeight = left / weights;
    const satisfied = open.filter((w) => cap(w) - w.cpuGranted <= weight(w) * perWeight);
    if (satisfied.length === 0) {
      for (const w of open) w.cpuGranted += weight(w) * perWeight;
      left = 0;
      break;
    }
    for (const w of satisfied) {
      left -= cap(w) - w.cpuGranted;
      w.cpuGranted = cap(w);
    }
    open = open.filter((w) => !satisfied.includes(w));
  }
  for (const w of workloads) {
    w.throttled = w.limits.cpu !== undefined && w.cpuWanted > w.limits.cpu;
    w.starved = cap(w) > 0 && w.cpuGranted < cap(w) * STARVED_BELOW;
  }
}

function weight(w: Workload): number {
  return Math.max(MIN_SHARES, w.requests.cpu ?? 0);
}

/** How much slower a container works than with all the CPU it wants: 1 = full speed. */
export function slowdown(w: Workload | undefined): number {
  if (!w || w.cpuWanted <= 0) return 1;
  return Math.min(10, Math.max(1, w.cpuWanted / Math.max(1, w.cpuGranted)));
}

export const usage = new UsageModel();
