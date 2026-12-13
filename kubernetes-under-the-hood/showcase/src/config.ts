/** Settings of the showcase. Times are shorter than in a real cluster so a lesson does not wait minutes. */

export const APP_NAMESPACE = "shop";

/** The three tiers of the shop. Each one is a Deployment with a Service of the same name. */
export const TIERS = {
  frontend: { port: 8080, replicas: 3 },
  backend: { port: 8081, replicas: 2 },
  db: { port: 5432, replicas: 1 },
} as const;

export type Tier = keyof typeof TIERS;
export const TIER_NAMES = Object.keys(TIERS) as Tier[];

/** Users reach the frontend through this port on every worker. */
export const FRONTEND_NODE_PORT = 30080;

/** In-cluster URL of a tier, resolved by CoreDNS to the Service's cluster IP. */
export function serviceUrl(tier: Tier): string {
  return `http://${tier}.${APP_NAMESPACE}.svc.cluster.local:${TIERS[tier].port}`;
}

export const TIMINGS = {
  /** How often a kubelet reports that its node is alive. Real default: 10 s (node Lease). */
  heartbeatIntervalMs: 2_000,
  /** How often the node lifecycle controller checks the nodes. Real default: 5 s. */
  nodeMonitorPeriodMs: 1_000,
  /** No heartbeat for this long: the node becomes NotReady/Unknown. Real default: 40 s. */
  nodeMonitorGracePeriodMs: 8_000,
  /** NotReady for this long: pods on the node are evicted. Real default: 300 s (tolerationSeconds). */
  podEvictionTimeoutMs: 6_000,
  /** How often the scheduler looks for pods without a node. The real scheduler uses a watch. */
  schedulerPollMs: 400,
  /** A new database replica copies the data of a running one before it reports ready. */
  databaseSyncMs: 1_500,
  /** One request every ... while user traffic is switched on. */
  trafficIntervalMs: 900,
} as const;

/** Labels and annotations used by the simulated control plane. */
export const LABELS = {
  controlPlaneRole: "node-role.kubernetes.io/control-plane",
  workerRole: "node-role.kubernetes.io/worker",
} as const;

export const TAINTS = {
  controlPlane: "node-role.kubernetes.io/control-plane",
  unreachable: "node.kubernetes.io/unreachable",
  unschedulable: "node.kubernetes.io/unschedulable",
} as const;
