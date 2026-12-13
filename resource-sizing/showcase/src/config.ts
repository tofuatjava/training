/**
 * Settings of the showcase: the size of the nodes, the applications with
 * their manifests and their real usage, and the timings.
 *
 * CPU is counted in millicores (1000 = 1 CPU), memory in MiB.
 */

export const SHOP = "shop";
export const ANALYTICS = "analytics";
export const APP_NAMESPACES = [SHOP, ANALYTICS] as const;

/** What the hardware of each worker has. */
export const WORKER_CAPACITY = { cpu: 2000, memory: 4096 } as const;
/** What the scheduler may hand out: capacity minus system-reserved and kube-reserved (OS, kubelet, container runtime). */
export const WORKER_ALLOCATABLE = { cpu: 1800, memory: 3584 } as const;
/** Memory the OS, the kubelet and the container runtime use on each worker. */
export const SYSTEM_MEMORY_MI = 400;
/** The kubelet evicts pods when less memory than this is available. Real default: memory.available<100Mi. */
export const EVICTION_HARD_MEMORY_MI = 300;

export type AppName = "frontend" | "catalog" | "search" | "cart" | "recommendation" | "report-builder";

export interface ResourceText {
  cpu?: string;
  memory?: string;
}

export interface AppSpec {
  namespace: string;
  image: string;
  port: number;
  replicas: number;
  /** As written in the Deployment. Undefined: the manifest has no resources section. */
  requests?: ResourceText;
  limits?: ResourceText;
  /** A Service in front of the pods. The frontend is reachable from outside (NodePort). */
  service?: "NodePort" | "ClusterIP";
  /** Batch tools that must not run twice are replaced with Recreate. */
  strategy?: "Recreate";
  env?: Record<string, string>;
  /** One line for the lesson and the info box. */
  description: string;
}

/**
 * The manifests. The requests are what the teams guessed, not what the apps
 * use: compare them with USAGE below, or with `kubectl top pods`.
 */
export const APPS: Record<AppName, AppSpec> = {
  frontend: {
    namespace: SHOP,
    image: "shop/frontend:1.0",
    port: 8080,
    replicas: 3,
    service: "NodePort",
    description: "Answers the users and asks the catalog. No resources in the manifest.",
  },
  catalog: {
    namespace: SHOP,
    image: "shop/catalog:1.0",
    port: 8081,
    replicas: 2,
    requests: { cpu: "250m", memory: "256Mi" },
    limits: { cpu: "500m", memory: "512Mi" },
    service: "ClusterIP",
    description: "The product list. Called by the frontend for every request.",
  },
  search: {
    namespace: SHOP,
    image: "shop/search:1.0",
    port: 8082,
    replicas: 2,
    requests: { cpu: "1", memory: "1536Mi" },
    limits: { cpu: "1500m", memory: "2Gi" },
    description: "Full-text search on the JVM. Sized generously, 'to be on the safe side'.",
  },
  cart: {
    namespace: SHOP,
    image: "shop/cart:1.0",
    port: 8083,
    replicas: 2,
    requests: { cpu: "250m", memory: "256Mi" },
    limits: { cpu: "500m", memory: "512Mi" },
    description: "The shopping carts.",
  },
  recommendation: {
    namespace: SHOP,
    image: "shop/recommendation:1.0",
    port: 8084,
    replicas: 1,
    requests: { cpu: "1200m", memory: "1Gi" },
    limits: { cpu: "1500m", memory: "1536Mi" },
    description: "A new service with a machine-learning model: needs a big piece of one node.",
  },
  "report-builder": {
    namespace: ANALYTICS,
    image: "analytics/report-builder:1.0",
    port: 9090,
    replicas: 1,
    requests: { cpu: "1", memory: "512Mi" },
    strategy: "Recreate",
    env: { REPORT_MODE: "idle" },
    description: "Another team's batch job in its own namespace. Requests, but no limits.",
  },
};

export const APP_NAMES = Object.keys(APPS) as AppName[];

/** The shop apps in the order the lesson deploys them. */
export const SHOP_APPS: AppName[] = ["frontend", "catalog", "search", "cart", "recommendation"];

/** What the report-builder does, set with `kubectl set env … REPORT_MODE=…`. */
export type ReportMode = "idle" | "busy" | "leak";

/**
 * What the apps really use. The simulation makes the containers use this,
 * `kubectl top` shows it, and the scheduler never sees it: it only knows the requests.
 */
export interface Usage {
  /** CPU without user traffic. */
  cpuIdle: number;
  /** CPU while the user traffic runs. */
  cpuLoad: number;
  memory: number;
  /** Own work per request with all the CPU the app wants. Less CPU makes it slower. */
  latencyMs: number;
}

export const USAGE: Record<AppName, Usage> = {
  frontend: { cpuIdle: 20, cpuLoad: 400, memory: 110, latencyMs: 60 },
  catalog: { cpuIdle: 30, cpuLoad: 150, memory: 200, latencyMs: 30 },
  search: { cpuIdle: 150, cpuLoad: 150, memory: 700, latencyMs: 20 },
  cart: { cpuIdle: 50, cpuLoad: 50, memory: 150, latencyMs: 20 },
  recommendation: { cpuIdle: 600, cpuLoad: 600, memory: 800, latencyMs: 20 },
  "report-builder": { cpuIdle: 20, cpuLoad: 20, memory: 300, latencyMs: 20 },
};

/** The report-builder in each mode. */
export const REPORT_USAGE: Record<ReportMode, { cpu: number; memory: number; leakMiPerSecond: number }> = {
  idle: { cpu: 20, memory: 300, leakMiPerSecond: 0 },
  /** Many worker threads: it takes every CPU it can get. */
  busy: { cpu: 3000, memory: 400, leakMiPerSecond: 0 },
  /** A cache without a size limit: memory grows and is never freed. */
  leak: { cpu: 200, memory: 300, leakMiPerSecond: 150 },
};

/** Users reach the frontend through this port on every worker. */
export const FRONTEND_NODE_PORT = 30080;

/** In-cluster URL of an app's Service, resolved by CoreDNS. */
export function serviceUrl(app: AppName): string {
  return `http://${app}.${APPS[app].namespace}.svc.cluster.local:${APPS[app].port}`;
}

export const TIMINGS = {
  /** How often the scheduler looks for pods without a node. The real scheduler uses a watch. */
  schedulerPollMs: 400,
  /** How often each node agent shares the CPU, grows memory and checks the eviction threshold. */
  nodeAgentTickMs: 500,
  /** The kubelet keeps MemoryPressure this long after memory is back. Real default: 5 min. */
  evictionPressureTransitionMs: 6_000,
  /** One request every ... while user traffic is switched on. */
  trafficIntervalMs: 600,
  /** Longest wait between two restarts of a crashing container. Real default: 5 min. */
  maxContainerRestartMs: 20_000,
} as const;

export const TAINTS = {
  controlPlane: "node-role.kubernetes.io/control-plane",
  memoryPressure: "node.kubernetes.io/memory-pressure",
} as const;
