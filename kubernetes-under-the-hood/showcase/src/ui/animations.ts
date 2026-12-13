/**
 * Turns what happens in the cluster into moving dots:
 *  - API calls:    component → kube-apiserver → etcd (leader, then followers) → watchers
 *  - App traffic:  users → kube-proxy on the entry node → pod → … (from the simulated network)
 *  - Probes:       kubelet → pod
 */

import {
  healthCheckHeader,
  type NetworkHop,
  type PreNetworkRequestEvent,
  type PreNetworkResponseEvent,
} from "@ngrok/webernetes";
import { LEADER_NODE, MASTER_NODES } from "../cluster/topology";
import { apiServerFor, type ApiCall } from "./api-calls";
import { componentId, flash, podElementId, type ComponentRef } from "./dom";
import type { FlightLayer } from "./flights";

export interface AnimationSettings {
  apiCalls: boolean;
  heartbeats: boolean;
  probes: boolean;
}

const API_HOP_MS = 420;
/** Pixels per millisecond for network traffic. */
const NETWORK_SPEED = 0.9;
const PROBE_LATENCY_MS = 120;

type NetworkEvent = PreNetworkRequestEvent | PreNetworkResponseEvent;

export class Animations {
  readonly settings: AnimationSettings = { apiCalls: true, heartbeats: false, probes: false };
  private roundRobin = 0;

  constructor(private readonly flights: FlightLayer) {}

  // ---- API calls ---------------------------------------------------------

  async showApiCall(call: ApiCall): Promise<void> {
    if (call.heartbeat) {
      flash(document.getElementById(componentId(call.actor)), "beat", 700);
      if (!this.settings.heartbeats) return;
    } else if (!this.settings.apiCalls) {
      return;
    }
    if (this.flights.busy) return;

    const apiServer = componentId({ kind: "apiserver", node: apiServerFor(call.actor, this.roundRobin++) });
    const etcdLeader = componentId({ kind: "etcd", node: LEADER_NODE.name });
    const kind = call.heartbeat ? "heartbeat" : "api";
    await this.flights.flyPath([componentId(call.actor), apiServer, etcdLeader], kind, API_HOP_MS * 2);
    flash(document.getElementById(etcdLeader), "write");
    await Promise.all([this.replicate(), ...call.watchers.map((watcher) => this.notify(watcher))]);
  }

  /** Raft: the etcd leader sends every write to its followers. */
  private async replicate(): Promise<void> {
    const leader = componentId({ kind: "etcd", node: LEADER_NODE.name });
    const followers = MASTER_NODES.filter((n) => n.name !== LEADER_NODE.name);
    await Promise.all(
      followers.map(async (node) => {
        const follower = componentId({ kind: "etcd", node: node.name });
        await this.flights.flyPath([leader, follower], "replication", API_HOP_MS);
        flash(document.getElementById(follower), "write");
      }),
    );
  }

  /** etcd → the API server the watcher is connected to → the watcher. */
  private async notify(watcher: ComponentRef): Promise<void> {
    const etcdLeader = componentId({ kind: "etcd", node: LEADER_NODE.name });
    const apiServer = componentId({ kind: "apiserver", node: apiServerFor(watcher, this.roundRobin) });
    await this.flights.flyPath([etcdLeader, apiServer, componentId(watcher)], "watch", API_HOP_MS * 2);
    flash(document.getElementById(componentId(watcher)), "notified", 600);
  }

  // ---- network traffic ---------------------------------------------------

  /** Used as the simulator's latency provider: the request takes as long as the dot needs. */
  latencyMs(event: NetworkEvent): number {
    if (isProbe(event)) return PROBE_LATENCY_MS;
    const length = this.flights.pathLength(networkPath(event));
    return Math.min(1400, Math.max(150, Math.round(length / NETWORK_SPEED)));
  }

  showNetwork(event: NetworkEvent & { latencyMs: number }, direction: "request" | "response"): void {
    const probe = isProbe(event);
    if (probe && !this.settings.probes) return;
    const failed = Boolean(event.error) || ("response" in event && (event.response?.status ?? 200) >= 400);
    const path = probe ? probePath(event, direction) : networkPath(event);
    void this.flights.flyPath(path, probe ? "probe" : failed ? "failed" : "traffic", event.latencyMs || 200);
  }
}

function isProbe(event: NetworkEvent): boolean {
  const header = event.request.header ?? {};
  return Object.keys(header).some((key) => key.toLowerCase() === healthCheckHeader.toLowerCase());
}

function probePath(event: NetworkEvent, direction: "request" | "response"): string[] {
  const podHop = event.chain.find((hop) => hop.type === "pod");
  if (!podHop || podHop.type !== "pod") return [];
  const pod = podHop.resource;
  const ids = [componentId({ kind: "kubelet", node: pod.spec?.nodeName ?? "" }), podElementId(pod.metadata?.namespace, pod.metadata?.name)];
  return direction === "request" ? ids : ids.reverse();
}

/**
 * Element ids along a network chain. Requests from outside start at node-1
 * (the simulator's origin) and are shown as coming from the users. Nodes and
 * Services are shown as the kube-proxy rules of the node the packet is on.
 */
function networkPath(event: NetworkEvent): string[] {
  const ids: string[] = [];
  let currentNode = "";
  event.chain.forEach((hop: NetworkHop, index) => {
    const id = hopId(hop, index, event.chain, currentNode);
    if (hop.type === "node") currentNode = hop.resource.metadata?.name ?? currentNode;
    if (hop.type === "pod") currentNode = hop.resource.spec?.nodeName ?? currentNode;
    if (id && ids[ids.length - 1] !== id) ids.push(id);
  });
  return ids;
}

function hopId(hop: NetworkHop, index: number, chain: NetworkHop[], currentNode: string): string | undefined {
  switch (hop.type) {
    case "external":
      return componentId({ kind: "users" });
    case "pod":
      return podElementId(hop.resource.metadata?.namespace, hop.resource.metadata?.name);
    case "node": {
      const name = hop.resource.metadata?.name ?? "";
      const isOrigin = name === LEADER_NODE.name && (index === 0 || index === chain.length - 1) && chain.filter((h) => h.type === "node").length > 1;
      return isOrigin ? componentId({ kind: "users" }) : componentId({ kind: "kube-proxy", node: name });
    }
    case "service":
      return currentNode ? componentId({ kind: "kube-proxy", node: currentNode }) : undefined;
  }
}
