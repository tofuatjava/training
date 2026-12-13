/**
 * The six nodes of the showcase. Webernetes names its nodes node-1 … node-6;
 * the UI shows them as master-1 … master-3 and worker-1 … worker-3.
 */

export type NodeRole = "control-plane" | "worker";

export interface NodeInfo {
  /** Name in the cluster (node-1 …) */
  name: string;
  /** Name shown in the UI (master-1 …) */
  label: string;
  role: NodeRole;
  ip: string;
}

export const NODES: readonly NodeInfo[] = [
  { name: "node-1", label: "master-1", role: "control-plane", ip: "192.168.1.1" },
  { name: "node-2", label: "master-2", role: "control-plane", ip: "192.168.1.2" },
  { name: "node-3", label: "master-3", role: "control-plane", ip: "192.168.1.3" },
  { name: "node-4", label: "worker-1", role: "worker", ip: "192.168.1.4" },
  { name: "node-5", label: "worker-2", role: "worker", ip: "192.168.1.5" },
  { name: "node-6", label: "worker-3", role: "worker", ip: "192.168.1.6" },
];

export const MASTER_NODES = NODES.filter((node) => node.role === "control-plane");
export const WORKER_NODES = NODES.filter((node) => node.role === "worker");

/**
 * Webernetes runs all of its control-plane pods on the first node. In the
 * showcase this is master-1, the current leader of the control plane.
 */
export const LEADER_NODE = NODES[0];

export function nodeInfo(name: string | undefined): NodeInfo | undefined {
  return NODES.find((node) => node.name === name);
}

export function nodeLabel(name: string | undefined): string {
  return nodeInfo(name)?.label ?? name ?? "?";
}

export function isWorker(name: string | undefined): boolean {
  return nodeInfo(name)?.role === "worker";
}

/** Replaces node-1 … node-6 in a text with master-1 … worker-3. */
export function withNodeLabels(text: string): string {
  return text.replace(/\bnode-(\d+)\b/g, (match) => nodeLabel(match));
}
