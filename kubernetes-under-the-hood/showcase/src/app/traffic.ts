/**
 * Simulated users. Each request enters the cluster through the NodePort of a
 * worker node, like through an external load balancer that only uses nodes
 * reported as Ready.
 */

import type { Cluster } from "@ngrok/webernetes";
import { FRONTEND_NODE_PORT, TIER_NAMES, TIMINGS, type Tier } from "../config";
import { errorText } from "../cluster/k8s";
import type { Origin } from "../images/app-image";
import type { ShopResponse } from "../images/frontend";

export interface TrafficResult {
  ok: boolean;
  entryNode: string;
  /** The pod of each tier that handled the request, as far as it got. */
  path: Partial<Record<Tier, Origin>>;
  order?: number;
  /** Database replicas running when the order was stored. */
  replicas?: number;
  version?: string;
  error?: string;
}

export interface TrafficStats {
  sent: number;
  succeeded: number;
  failed: number;
  /** Successful responses per pod of each tier: shows how the Services spread the load. */
  perPod: Record<Tier, Map<string, number>>;
  recent: TrafficResult[];
}

type Listener = (stats: TrafficStats, latest: TrafficResult) => void;

const RECENT_RESULTS = 8;

export class TrafficGenerator {
  private timer: ReturnType<typeof setInterval> | undefined;
  private nextEntry = 0;
  private readonly listeners: Listener[] = [];
  readonly stats: TrafficStats = emptyStats();

  constructor(
    private readonly cluster: Cluster,
    /** Workers an external load balancer would send traffic to. */
    private readonly entryNodes: () => string[],
  ) {}

  get running(): boolean {
    return this.timer !== undefined;
  }

  onResult(listener: Listener): void {
    this.listeners.push(listener);
  }

  start(): void {
    if (this.running) return;
    this.timer = globalThis.setInterval(() => {
      if (!this.cluster.isPaused()) void this.sendOne();
    }, TIMINGS.trafficIntervalMs);
    void this.sendOne();
  }

  stop(): void {
    globalThis.clearInterval(this.timer);
    this.timer = undefined;
  }

  reset(): void {
    Object.assign(this.stats, emptyStats());
  }

  async sendOne(): Promise<TrafficResult> {
    const result = await this.request(this.pickEntryNode());
    this.record(result);
    return result;
  }

  private pickEntryNode(): string {
    const nodes = this.entryNodes();
    if (nodes.length === 0) return "";
    this.nextEntry = (this.nextEntry + 1) % nodes.length;
    return nodes[this.nextEntry];
  }

  private async request(entryNode: string): Promise<TrafficResult> {
    if (!entryNode) return { ok: false, entryNode, path: {}, error: "no worker node is Ready" };
    try {
      const response = await this.cluster.fetch(`http://${entryNode}:${FRONTEND_NODE_PORT}/`);
      const body = parseJson(response.body);
      if (response.status === 200) {
        return {
          ok: true,
          entryNode,
          path: { frontend: body.frontend, backend: body.backend, db: body.db },
          order: body.order,
          replicas: body.db?.replicas,
          version: body.version,
        };
      }
      return { ok: false, entryNode, path: { frontend: body.frontend }, error: body.error ?? `HTTP ${response.status}` };
    } catch (error) {
      return { ok: false, entryNode, path: {}, error: errorText(error) };
    }
  }

  private record(result: TrafficResult): void {
    const stats = this.stats;
    stats.sent += 1;
    if (result.ok) {
      stats.succeeded += 1;
      for (const tier of TIER_NAMES) {
        const pod = result.path[tier]?.pod;
        if (pod) stats.perPod[tier].set(pod, (stats.perPod[tier].get(pod) ?? 0) + 1);
      }
    } else {
      stats.failed += 1;
    }
    stats.recent = [result, ...stats.recent].slice(0, RECENT_RESULTS);
    for (const listener of this.listeners) listener(stats, result);
  }
}

function emptyStats(): TrafficStats {
  return { sent: 0, succeeded: 0, failed: 0, perPod: { frontend: new Map(), backend: new Map(), db: new Map() }, recent: [] };
}

/** The frontend answers with a ShopResponse, or with { error } when a tier behind it fails. */
function parseJson(text: string): Partial<ShopResponse> & { error?: string } {
  try {
    return JSON.parse(text) as Partial<ShopResponse> & { error?: string };
  } catch {
    return {};
  }
}
