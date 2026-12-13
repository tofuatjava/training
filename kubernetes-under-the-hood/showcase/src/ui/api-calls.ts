/**
 * Works out from an etcd write which component made the API call, and which
 * components are watching for it. Only the API server writes to etcd, so the
 * actor is inferred from what changed, e.g. "a pod got a nodeName" can only
 * be the scheduler.
 */

import { LEADER_NODE, MASTER_NODES, WORKER_NODES } from "../cluster/topology";
import type { ComponentRef } from "./dom";
import { parseKey, type EtcdWrite } from "./etcd-observer";

export interface ApiCall {
  actor: ComponentRef;
  verb: "create" | "update" | "delete";
  resource: string;
  namespace?: string;
  name: string;
  /** Components whose watch receives the change. */
  watchers: ComponentRef[];
  /** A kubelet heartbeat: only the timestamp changed. */
  heartbeat: boolean;
}

type Json = Record<string, unknown> | undefined;

export interface CallContext {
  /** True while a kubectl command of the user is running. */
  userIsActing: () => boolean;
  /** Nodes that have lost power. */
  isNodeFailed: (name: string) => boolean;
}

const leader = LEADER_NODE.name;
const scheduler: ComponentRef = { kind: "scheduler", node: leader };
const controllerManager: ComponentRef = { kind: "controller-manager", node: leader };
const kubectl: ComponentRef = { kind: "kubectl" };
const kubelet = (node: string | undefined): ComponentRef => ({ kind: "kubelet", node: node ?? leader });
const kubeProxies = (): ComponentRef[] => WORKER_NODES.map((n) => ({ kind: "kube-proxy", node: n.name }));

const IGNORED_RESOURCES = new Set(["events", "ranges"]);

export function describeWrite(write: EtcdWrite, context: CallContext): ApiCall | undefined {
  const { resource, namespace, name } = parseKey(write.key);
  if (IGNORED_RESOURCES.has(resource) || namespace === "kube-system") return undefined;
  const verb = write.op === "delete" ? "delete" : write.previous ? "update" : "create";
  const base = { verb, resource, namespace, name, heartbeat: false } as const;
  const { previous, current } = write;

  switch (resource) {
    case "pods":
      return { ...base, ...describePod(verb, previous, current, context) };
    case "deployments": {
      const userChange = verb === "create" || get(previous, "metadata.generation") !== get(current, "metadata.generation");
      return { ...base, actor: userChange ? kubectl : controllerManager, watchers: userChange ? [controllerManager] : [] };
    }
    case "replicasets":
      return { ...base, actor: controllerManager, watchers: [controllerManager] };
    case "endpointslices":
      return { ...base, actor: controllerManager, watchers: kubeProxies() };
    case "services":
      return { ...base, actor: kubectl, watchers: [controllerManager, ...kubeProxies()] };
    case "namespaces":
      return { ...base, actor: verb === "create" ? kubectl : controllerManager, watchers: [controllerManager] };
    case "nodes":
      return { ...base, ...describeNode(verb, name, previous, current, context) };
    default:
      return undefined;
  }
}

function describePod(verb: ApiCall["verb"], previous: Json, current: Json, context: CallContext): Pick<ApiCall, "actor" | "watchers"> {
  const node = (get(current ?? previous, "spec.nodeName") as string | undefined) ?? undefined;
  if (verb === "create") return { actor: controllerManager, watchers: [scheduler] };
  if (verb === "delete") {
    const actor = !node || context.isNodeFailed(node) ? controllerManager : kubelet(node);
    return { actor, watchers: [controllerManager] };
  }
  if (!get(previous, "spec.nodeName") && node) return { actor: scheduler, watchers: [kubelet(node)] };
  if (!get(previous, "metadata.deletionTimestamp") && get(current, "metadata.deletionTimestamp")) {
    return { actor: context.userIsActing() ? kubectl : controllerManager, watchers: node ? [kubelet(node)] : [] };
  }
  const markedByController = JSON.stringify(get(current, "status.conditions")).includes("NodeNotReady");
  return { actor: markedByController ? controllerManager : kubelet(node), watchers: [controllerManager] };
}

function describeNode(
  verb: ApiCall["verb"],
  name: string,
  previous: Json,
  current: Json,
  context: CallContext,
): Pick<ApiCall, "actor" | "watchers" | "heartbeat"> {
  if (verb !== "update") return { actor: kubectl, watchers: [controllerManager, scheduler], heartbeat: false };
  if (onlyHeartbeatChanged(previous, current)) return { actor: kubelet(name), watchers: [], heartbeat: true };
  if (get(previous, "spec.unschedulable") !== get(current, "spec.unschedulable") || context.userIsActing()) {
    return { actor: kubectl, watchers: [scheduler], heartbeat: false };
  }
  const readyBefore = readyStatus(previous);
  const readyNow = readyStatus(current);
  const actor = readyNow === "True" && readyBefore !== "True" ? kubelet(name) : controllerManager;
  return { actor, watchers: [scheduler, controllerManager], heartbeat: false };
}

function onlyHeartbeatChanged(previous: Json, current: Json): boolean {
  const strip = (node: Json) =>
    JSON.stringify(node, (key, value) => (key === "lastHeartbeatTime" || key === "resourceVersion" || key === "managedFields" ? undefined : value));
  return strip(previous) === strip(current);
}

function readyStatus(node: Json): string | undefined {
  const conditions = (get(node, "status.conditions") as { type: string; status: string }[] | undefined) ?? [];
  return conditions.find((c) => c.type === "Ready")?.status;
}

function get(object: Json, path: string): unknown {
  let value: unknown = object;
  for (const part of path.split(".")) {
    if (value === null || typeof value !== "object") return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

/**
 * Which API server a component talks to. Control-plane components use the
 * API server on their own node; kubelets and kubectl go through the load
 * balancer, here: worker-N to master-N, kubectl round-robin.
 */
export function apiServerFor(ref: ComponentRef, roundRobin: number): string {
  if ("node" in ref) {
    const workerIndex = WORKER_NODES.findIndex((n) => n.name === ref.node);
    if (workerIndex >= 0) return MASTER_NODES[workerIndex % MASTER_NODES.length].name;
    return ref.node;
  }
  return MASTER_NODES[roundRobin % MASTER_NODES.length].name;
}
