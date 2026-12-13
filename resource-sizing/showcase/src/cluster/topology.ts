/**
 * The four nodes of the showcase. Webernetes names its nodes node-1 … node-4;
 * the UI shows them as master and worker-1 … worker-3.
 */

export type NodeRole = "control-plane" | "worker";

export interface NodeInfo {
  /** Name in the cluster (node-1 …) */
  name: string;
  /** Name shown in the UI (master, worker-1 …) */
  label: string;
  role: NodeRole;
  ip: string;
}

export const NODES: readonly NodeInfo[] = [
  { name: "node-1", label: "master", role: "control-plane", ip: "192.168.1.1" },
  { name: "node-2", label: "worker-1", role: "worker", ip: "192.168.1.2" },
  { name: "node-3", label: "worker-2", role: "worker", ip: "192.168.1.3" },
  { name: "node-4", label: "worker-3", role: "worker", ip: "192.168.1.4" },
];

export const MASTER_NODE = NODES[0];
export const WORKER_NODES = NODES.filter((node) => node.role === "worker");

export function nodeInfo(name: string | undefined): NodeInfo | undefined {
  return NODES.find((node) => node.name === name);
}

export function nodeLabel(name: string | undefined): string {
  return nodeInfo(name)?.label ?? name ?? "?";
}

export function isWorker(name: string | undefined): boolean {
  return nodeInfo(name)?.role === "worker";
}

/** Replaces node-1 … node-4 in a text with master … worker-3. */
export function withNodeLabels(text: string): string {
  return text.replace(/\bnode-(\d+)\b/g, (match) => nodeLabel(match));
}
