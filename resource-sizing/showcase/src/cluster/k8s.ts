/** Small helpers for reading Kubernetes objects. */

import type { V1Node, V1Pod, V1Toleration } from "@ngrok/webernetes";
import { WORKER_ALLOCATABLE } from "../config";
import { parseCpu, parseMemory } from "./quantity";

/** The generated client types have no taints on NodeSpec, but the API stores them. */
export interface Taint {
  key: string;
  value?: string;
  effect: "NoSchedule" | "PreferNoSchedule" | "NoExecute";
  timeAdded?: string;
}

export const MERGE_PATCH = { headers: { "Content-Type": "application/merge-patch+json" } };

export const SYSTEM_NAMESPACE = "kube-system";

export function isSystemPod(pod: V1Pod): boolean {
  return pod.metadata?.namespace === SYSTEM_NAMESPACE;
}

export function isPodReady(pod: V1Pod): boolean {
  return pod.status?.conditions?.some((c) => c.type === "Ready" && c.status === "True") === true;
}

export function isTerminating(pod: V1Pod): boolean {
  return Boolean(pod.metadata?.deletionTimestamp);
}

/** Succeeded and Failed pods no longer count for the scheduler or a ResourceQuota. */
export function isTerminal(pod: V1Pod): boolean {
  return pod.status?.phase === "Succeeded" || pod.status?.phase === "Failed";
}

export function restartCount(pod: V1Pod): number {
  return (pod.status?.containerStatuses ?? []).reduce((sum, s) => sum + (s.restartCount ?? 0), 0);
}

/** Why the first container is not running, e.g. CrashLoopBackOff; or why it stopped last time, e.g. OOMKilled. */
export function containerProblem(pod: V1Pod): { now?: string; last?: string } {
  const status = pod.status?.containerStatuses?.[0];
  return {
    now: status?.state?.waiting?.reason ?? status?.state?.terminated?.reason,
    last: status?.lastState?.terminated?.reason,
  };
}

export function podKey(pod: V1Pod): string {
  return `${pod.metadata?.namespace ?? "default"}/${pod.metadata?.name ?? ""}`;
}

export function condition(node: V1Node, type: string): string | undefined {
  return node.status?.conditions?.find((c) => c.type === type)?.status;
}

export function isNodeReady(node: V1Node): boolean {
  return condition(node, "Ready") === "True";
}

export function hasMemoryPressure(node: V1Node): boolean {
  return condition(node, "MemoryPressure") === "True";
}

/** What the scheduler may hand out on this node. */
export function allocatable(node: V1Node): { cpu: number; memory: number } {
  const values = node.status?.allocatable as Record<string, string> | undefined;
  return {
    cpu: parseCpu(values?.cpu) ?? WORKER_ALLOCATABLE.cpu,
    memory: parseMemory(values?.memory) ?? WORKER_ALLOCATABLE.memory,
  };
}

export function taintsOf(node: V1Node): Taint[] {
  return ((node.spec as { taints?: Taint[] } | undefined)?.taints ?? []).slice();
}

export function hasTaint(node: V1Node, key: string): boolean {
  return taintsOf(node).some((taint) => taint.key === key);
}

export function tolerates(tolerations: V1Toleration[] | undefined, taint: Taint): boolean {
  return (tolerations ?? []).some(
    (t) =>
      (t.key === undefined || t.key === taint.key) &&
      (t.effect === undefined || t.effect === taint.effect) &&
      (t.operator === "Exists" || t.value === taint.value),
  );
}

/** Text of an API error, for logs. */
export function errorText(error: unknown): string {
  const status = (error as { body?: { message?: string } } | undefined)?.body;
  if (typeof status?.message === "string") return status.message;
  return error instanceof Error ? error.message : String(error);
}
