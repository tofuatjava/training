/**
 * ResourceQuota and LimitRange, the two admission plugins of this lesson.
 *
 * Webernetes has neither the two resources nor admission plugins. The
 * showcase keeps the two kinds of objects here and hooks into the API
 * server's pod storage, so that every pod creation passes them, exactly
 * like in a real API server:
 *
 *   1. LimitRanger (mutating): fills in default requests and limits for
 *      containers that set none.
 *   2. ResourceQuota (validating): rejects the pod if the namespace would go
 *      over its quota. The pod is never stored: no Pending pod, nothing for
 *      the scheduler. Only the ReplicaSet notices (event FailedCreate).
 */

import type { Cluster, V1Container, V1Pod } from "@ngrok/webernetes";
import { isTerminal } from "./k8s";
import { formatAmount, parseAmount, podLimits, podRequests, type Amounts, type ResourceName } from "./quantity";

/** The quota keys this lesson uses. */
export type QuotaResource = "requests.cpu" | "requests.memory" | "limits.cpu" | "limits.memory" | "pods";
export const QUOTA_RESOURCES: QuotaResource[] = ["requests.cpu", "requests.memory", "limits.cpu", "limits.memory", "pods"];

export interface ResourceQuota {
  apiVersion: "v1";
  kind: "ResourceQuota";
  metadata: { name: string; namespace: string };
  spec: { hard: Partial<Record<QuotaResource, string>> };
}

export interface LimitRange {
  apiVersion: "v1";
  kind: "LimitRange";
  metadata: { name: string; namespace: string };
  spec: {
    limits: {
      type: "Container";
      default?: Partial<Record<ResourceName, string>>;
      defaultRequest?: Partial<Record<ResourceName, string>>;
    }[];
  };
}

/** Errors that print like the API server's: `pods "x" is forbidden: …` (no "Error:" in front). */
export class Forbidden extends Error {
  override readonly name = "Forbidden";

  override toString(): string {
    return this.message;
  }
}

type Listener = () => void;

/** A pod that passed admission but is not in the store yet. */
interface Reservation {
  namespace: string;
  pod: V1Pod;
  expiresMs: number;
}

const RESERVATION_MS = 10_000;

export class Policies {
  private readonly quotas = new Map<string, ResourceQuota>();
  private readonly limitRanges = new Map<string, LimitRange>();
  private readonly listeners: Listener[] = [];

  quota(namespace: string): ResourceQuota | undefined {
    return this.quotas.get(namespace);
  }

  limitRange(namespace: string): LimitRange | undefined {
    return this.limitRanges.get(namespace);
  }

  allQuotas(): ResourceQuota[] {
    return [...this.quotas.values()];
  }

  allLimitRanges(): LimitRange[] {
    return [...this.limitRanges.values()];
  }

  /** `kubectl apply`: creates or replaces. Returns "created" or "configured". */
  apply(object: ResourceQuota | LimitRange): "created" | "configured" {
    const map: Map<string, ResourceQuota | LimitRange> = object.kind === "ResourceQuota" ? this.quotas : this.limitRanges;
    const existed = map.has(object.metadata.namespace);
    map.set(object.metadata.namespace, structuredClone(object));
    for (const listener of this.listeners) listener();
    return existed ? "configured" : "created";
  }

  onChange(listener: Listener): void {
    this.listeners.push(listener);
  }
}

/** What one pod counts against a quota. */
export function quotaUsageOf(pod: V1Pod): Record<QuotaResource, number> {
  const requests = podRequests(pod);
  const limits = podLimits(pod);
  return {
    "requests.cpu": requests.cpu ?? 0,
    "requests.memory": requests.memory ?? 0,
    "limits.cpu": limits.cpu ?? 0,
    "limits.memory": limits.memory ?? 0,
    pods: 1,
  };
}

/** status.used of a quota: the sum over all pods in the namespace that are not finished. */
export function quotaUsed(pods: V1Pod[]): Record<QuotaResource, number> {
  const used: Record<QuotaResource, number> = { "requests.cpu": 0, "requests.memory": 0, "limits.cpu": 0, "limits.memory": 0, pods: 0 };
  for (const pod of pods.filter((p) => !isTerminal(p))) {
    const usage = quotaUsageOf(pod);
    for (const key of QUOTA_RESOURCES) used[key] += usage[key];
  }
  return used;
}

export function parseQuota(resource: QuotaResource, text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  if (resource === "pods") return Number(text);
  return parseAmount(resourceOf(resource), text);
}

export function formatQuota(resource: QuotaResource, value: number): string {
  return resource === "pods" ? String(value) : formatAmount(resourceOf(resource), value);
}

function resourceOf(key: QuotaResource): ResourceName {
  return key.endsWith("cpu") ? "cpu" : "memory";
}

// ---- the admission hook ------------------------------------------------------

interface PodStoreLike {
  list(namespace?: string): Promise<V1Pod[]>;
  validateCreate(pod: V1Pod): Promise<void>;
  validateUpdate(pod: V1Pod, existing: V1Pod): Promise<void>;
}

/**
 * Two things a real API server does that Webernetes 0.6 does not:
 *
 *  - Errors print as their message: the ReplicaSet controller writes
 *    `Error creating: pods "…" is forbidden: exceeded quota …` into its event,
 *    not the client's whole HTTP error text.
 *  - A pod that is not scheduled yet is deleted at once: there is no kubelet
 *    that would have to stop its containers first. Without this, Pending pods
 *    of a scaled-down Deployment would stay Terminating forever (and still
 *    count against the quota).
 */
export async function installApiServerFixes(cluster: Cluster): Promise<void> {
  const failure = await cluster.api.corev1.readNamespace({ name: "does-not-exist" }).catch((error: unknown) => error);
  const exception = Object.getPrototypeOf(failure) as { toString(): string };
  exception.toString = function (this: { body?: { message?: string }; message: string }): string {
    return this.body?.message ?? this.message;
  };

  type DeleteRequest = Parameters<Cluster["api"]["corev1"]["deleteNamespacedPod"]>[0];
  const api = Object.getPrototypeOf(cluster.api.corev1) as Cluster["api"]["corev1"];
  const originalDelete = api.deleteNamespacedPod;
  api.deleteNamespacedPod = async function (this: Cluster["api"]["corev1"], request: DeleteRequest) {
    const pod = await this.readNamespacedPod({ name: request.name, namespace: request.namespace }).catch(() => undefined);
    const unscheduled = pod !== undefined && !pod.spec?.nodeName;
    return await originalDelete.call(this, unscheduled ? { ...request, gracePeriodSeconds: 0 } : request);
  };
}

/**
 * Hooks LimitRanger and ResourceQuota into the API server. Every API client
 * of Webernetes has its own pod storage object, but they all share one class,
 * so the hook goes on the class's prototype.
 */
export function installAdmission(cluster: Cluster, policies: Policies): void {
  const store = (cluster.api.corev1 as unknown as { pods: PodStoreLike }).pods;
  const prototype = Object.getPrototypeOf(store) as PodStoreLike;
  const originalCreate = prototype.validateCreate;
  const originalUpdate = prototype.validateUpdate;
  const updating = new WeakSet<V1Pod>();
  const reservations = new Map<string, Reservation>();

  // The pod storage checks updates with the create check, too. Admission is only for creates.
  prototype.validateUpdate = async function (this: PodStoreLike, pod: V1Pod, existing: V1Pod): Promise<void> {
    updating.add(pod);
    try {
      await originalUpdate.call(this, pod, existing);
    } finally {
      updating.delete(pod);
    }
  };

  prototype.validateCreate = async function (this: PodStoreLike, pod: V1Pod): Promise<void> {
    await originalCreate.call(this, pod);
    if (updating.has(pod)) return;
    const namespace = pod.metadata?.namespace ?? "default";
    applyLimitRange(pod, policies.limitRange(namespace));
    const quota = policies.quota(namespace);
    if (!quota) return;

    const stored = await this.list(namespace);
    const now = cluster.clock.nowMs();
    for (const [key, reservation] of reservations) {
      const arrived = stored.some((p) => p.metadata?.name === reservation.pod.metadata?.name);
      if (arrived || reservation.expiresMs < now) reservations.delete(key);
    }
    // From here on, everything is synchronous: two pods created at the same time cannot both slip through.
    const pending = [...reservations.values()].filter((r) => r.namespace === namespace).map((r) => r.pod);
    checkQuota(pod, quota, quotaUsed([...stored, ...pending]));
    reservations.set(`${namespace}/${pod.metadata?.name}`, { namespace, pod, expiresMs: now + RESERVATION_MS });
  };
}

/**
 * LimitRanger: containers without requests or limits get the defaults.
 * Before that, the API server's own defaulting: a container with a limit
 * but no request gets request = limit.
 */
function applyLimitRange(pod: V1Pod, limitRange: LimitRange | undefined): void {
  for (const container of pod.spec?.containers ?? []) {
    const resources = (container.resources ??= {});
    const requests = (resources.requests ??= {}) as Record<string, string>;
    const limits = (resources.limits ??= {}) as Record<string, string>;
    for (const name of ["cpu", "memory"] as const) {
      if (limits[name] !== undefined && requests[name] === undefined) requests[name] = limits[name];
    }
  }
  const defaults = limitRange?.spec.limits.find((l) => l.type === "Container");
  if (!defaults) return;
  const changes: string[] = [];
  for (const container of pod.spec?.containers ?? []) {
    const set = setDefaults(container, defaults.defaultRequest, defaults.default);
    if (set.requests.length) changes.push(`${set.requests.join(", ")} request for container ${container.name}`);
    if (set.limits.length) changes.push(`${set.limits.join(", ")} limit for container ${container.name}`);
  }
  if (changes.length && pod.metadata) {
    pod.metadata.annotations = { ...pod.metadata.annotations, "kubernetes.io/limit-ranger": `LimitRanger plugin set: ${changes.join("; ")}` };
  }
}

function setDefaults(
  container: V1Container,
  defaultRequest: Partial<Record<ResourceName, string>> = {},
  defaultLimit: Partial<Record<ResourceName, string>> = {},
): { requests: string[]; limits: string[] } {
  const requests = container.resources?.requests as Record<string, string>;
  const limits = container.resources?.limits as Record<string, string>;
  const set = { requests: [] as string[], limits: [] as string[] };
  for (const name of ["cpu", "memory"] as const) {
    if (requests[name] === undefined && (defaultRequest[name] ?? defaultLimit[name])) {
      requests[name] = (defaultRequest[name] ?? defaultLimit[name]) as string;
      set.requests.push(name);
    }
    if (limits[name] === undefined && defaultLimit[name]) {
      limits[name] = defaultLimit[name] as string;
      set.limits.push(name);
    }
  }
  return set;
}

/** Throws like the ResourceQuota admission plugin. */
function checkQuota(pod: V1Pod, quota: ResourceQuota, used: Record<QuotaResource, number>): void {
  const name = pod.metadata?.name ?? "";
  const quotaName = quota.metadata.name;
  const tracked = QUOTA_RESOURCES.filter((r) => quota.spec.hard[r] !== undefined);

  // A quota on requests.cpu means: every container must say how much CPU it requests.
  const missing: string[] = [];
  for (const key of tracked.filter((r) => r !== "pods")) {
    const [kind, resource] = key.split(".") as ["requests" | "limits", ResourceName];
    const without = (pod.spec?.containers ?? []).filter((c) => (c.resources?.[kind] as Amounts | undefined)?.[resource] === undefined);
    if (without.length) missing.push(`${key} for: ${without.map((c) => c.name).join(",")}`);
  }
  if (missing.length) {
    throw new Forbidden(`pods "${name}" is forbidden: failed quota: ${quotaName}: must specify ${missing.join("; ")}`);
  }

  const requested = quotaUsageOf(pod);
  const exceeded = tracked.filter((r) => used[r] + requested[r] > (parseQuota(r, quota.spec.hard[r]) ?? Infinity));
  if (exceeded.length) {
    const list = (values: (r: QuotaResource) => string) => exceeded.map((r) => `${r}=${values(r)}`).join(",");
    throw new Forbidden(
      `pods "${name}" is forbidden: exceeded quota: ${quotaName}, ` +
        `requested: ${list((r) => formatQuota(r, requested[r]))}, ` +
        `used: ${list((r) => formatQuota(r, used[r]))}, ` +
        `limited: ${list((r) => quota.spec.hard[r] ?? "")}`,
    );
  }
}
