/**
 * Kubernetes quantities: "250m" or "1.5" CPUs, "256Mi" or "1Gi" of memory.
 * Inside the showcase CPU is counted in millicores and memory in MiB.
 */

import type { V1Container, V1Pod } from "@ngrok/webernetes";

export type ResourceName = "cpu" | "memory";
export const RESOURCE_NAMES: ResourceName[] = ["cpu", "memory"];

/** Requests or limits of a container or pod. Undefined means: not set. */
export interface Amounts {
  cpu?: number;
  memory?: number;
}

const MEMORY_SUFFIX: Record<string, number> = {
  Ki: 1 / 1024,
  Mi: 1,
  Gi: 1024,
  Ti: 1024 * 1024,
  k: 1000 / 1024 / 1024,
  M: 1_000_000 / 1024 / 1024,
  G: 1_000_000_000 / 1024 / 1024,
};

/** "250m" → 250, "1" → 1000, "1.5" → 1500 */
export function parseCpu(text: string | number | undefined): number | undefined {
  if (text === undefined || text === "") return undefined;
  const value = String(text).trim();
  if (value.endsWith("m")) return Number(value.slice(0, -1));
  return Math.round(Number(value) * 1000);
}

/** "256Mi" → 256, "1Gi" → 1024, plain bytes → MiB */
export function parseMemory(text: string | number | undefined): number | undefined {
  if (text === undefined || text === "") return undefined;
  const match = /^([\d.]+)\s*([A-Za-z]*)$/.exec(String(text).trim());
  if (!match) return undefined;
  const factor = match[2] ? MEMORY_SUFFIX[match[2]] : 1 / 1024 / 1024;
  return factor === undefined ? undefined : Math.round(Number(match[1]) * factor);
}

export function parseAmount(resource: ResourceName, text: string | number | undefined): number | undefined {
  return resource === "cpu" ? parseCpu(text) : parseMemory(text);
}

/** 250 → "250m", 1000 → "1", 2500 → "2500m" (as kubectl prints quota usage) */
export function formatCpu(millicores: number): string {
  return millicores % 1000 === 0 ? String(millicores / 1000) : `${Math.round(millicores)}m`;
}

/** 256 → "256Mi", 1024 → "1Gi", 1536 → "1536Mi" */
export function formatMemory(mi: number): string {
  return mi % 1024 === 0 && mi > 0 ? `${mi / 1024}Gi` : `${Math.round(mi)}Mi`;
}

export function formatAmount(resource: ResourceName, value: number): string {
  return resource === "cpu" ? formatCpu(value) : formatMemory(value);
}

/** Short form for the diagram: 1500 → "1.5", 250 → "0.25" CPU; 1536 → "1.5Gi" */
export function shortCpu(millicores: number): string {
  return `${Number((millicores / 1000).toFixed(2))}`;
}

export function shortMemory(mi: number): string {
  return mi >= 1024 ? `${Number((mi / 1024).toFixed(1))}Gi` : `${Math.round(mi)}Mi`;
}

type ResourceMap = Record<string, string | number> | undefined;

export function containerRequests(container: V1Container): Amounts {
  return amounts(container.resources?.requests as ResourceMap);
}

export function containerLimits(container: V1Container): Amounts {
  return amounts(container.resources?.limits as ResourceMap);
}

function amounts(map: ResourceMap): Amounts {
  return { cpu: parseCpu(map?.cpu), memory: parseMemory(map?.memory) };
}

/** Sum over the containers of a pod. A resource is undefined if no container sets it. */
export function podRequests(pod: V1Pod): Amounts {
  return sum((pod.spec?.containers ?? []).map(containerRequests));
}

export function podLimits(pod: V1Pod): Amounts {
  return sum((pod.spec?.containers ?? []).map(containerLimits));
}

function sum(list: Amounts[]): Amounts {
  const result: Amounts = {};
  for (const item of list) {
    for (const resource of RESOURCE_NAMES) {
      if (item[resource] !== undefined) result[resource] = (result[resource] ?? 0) + (item[resource] ?? 0);
    }
  }
  return result;
}

export type QosClass = "Guaranteed" | "Burstable" | "BestEffort";

/**
 * The QoS class decides who is killed first when a node runs out of memory.
 * Guaranteed: every container has requests = limits for CPU and memory.
 * BestEffort: no container sets any request or limit. Everything else: Burstable.
 */
export function qosClass(pod: V1Pod): QosClass {
  const containers = pod.spec?.containers ?? [];
  const requests = containers.map(containerRequests);
  const limits = containers.map(containerLimits);
  const nothingSet = [...requests, ...limits].every((a) => a.cpu === undefined && a.memory === undefined);
  if (nothingSet) return "BestEffort";
  const guaranteed = containers.every((_, i) =>
    RESOURCE_NAMES.every((r) => limits[i][r] !== undefined && (requests[i][r] ?? limits[i][r]) === limits[i][r]),
  );
  return guaranteed ? "Guaranteed" : "Burstable";
}
