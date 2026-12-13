/** Small helpers for reading Kubernetes objects. */

import type { V1Node, V1NodeCondition, V1Pod, V1Toleration } from "@ngrok/webernetes";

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

export function restartCount(pod: V1Pod): number {
  return (pod.status?.containerStatuses ?? []).reduce((sum, s) => sum + (s.restartCount ?? 0), 0);
}

export function podKey(pod: V1Pod): string {
  return `${pod.metadata?.namespace ?? "default"}/${pod.metadata?.name ?? ""}`;
}

export function readyCondition(node: V1Node): V1NodeCondition | undefined {
  return node.status?.conditions?.find((c) => c.type === "Ready");
}

/** "True", "False" or "Unknown" */
export function nodeReadyStatus(node: V1Node): string {
  return readyCondition(node)?.status ?? "Unknown";
}

export function isNodeReady(node: V1Node): boolean {
  return nodeReadyStatus(node) === "True";
}

export function lastHeartbeatMs(node: V1Node): number | undefined {
  const value = readyCondition(node)?.lastHeartbeatTime;
  return value === undefined ? undefined : new Date(value).getTime();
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
  return error instanceof Error ? error.message : String(error);
}
