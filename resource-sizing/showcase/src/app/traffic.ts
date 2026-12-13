/**
 * Simulated users. Each request enters through the NodePort of a worker,
 * goes to a frontend pod, which asks a catalog pod. The answer says which
 * pods handled it and how long each one worked: when a pod gets less CPU
 * than it needs, its part takes longer.
 */

import type { Cluster } from "@ngrok/webernetes";
import { FRONTEND_NODE_PORT, TIMINGS, type AppName } from "../config";
import { errorText } from "../cluster/k8s";
import type { AppResponse, Hop } from "../images/app-image";
import { usage } from "../images/usage";

export interface TrafficResult {
  ok: boolean;
  entryNode: string;
  hops: Hop[];
  /** Whole request as the user sees it, in ms. */
  totalMs: number;
  error?: string;
}

/** Response time per pod, smoothed: how fast is each pod right now? */
export interface PodLatency {
  app: AppName;
  node: string;
  ms: number;
  count: number;
}

export interface TrafficStats {
  sent: number;
  succeeded: number;
  failed: number;
  /** Requests slower than SLOW_MS. */
  slow: number;
  perPod: Map<string, PodLatency>;
  recent: TrafficResult[];
}

/** Without any CPU shortage a request takes about 100 ms. */
export const SLOW_MS = 150;
const RECENT_RESULTS = 8;
/** Weight of the newest request in the per-pod average. */
const SMOOTHING = 0.35;

type Listener = (stats: TrafficStats) => void;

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
    usage.underLoad = true;
    this.timer = globalThis.setInterval(() => {
      if (!this.cluster.isPaused()) void this.sendOne();
    }, TIMINGS.trafficIntervalMs);
    void this.sendOne();
  }

  stop(): void {
    globalThis.clearInterval(this.timer);
    this.timer = undefined;
    usage.underLoad = false;
    this.notify();
  }

  reset(): void {
    Object.assign(this.stats, emptyStats());
    this.notify();
  }

  async sendOne(): Promise<void> {
    const nodes = this.entryNodes();
    if (nodes.length === 0) return;
    this.nextEntry = (this.nextEntry + 1) % nodes.length;
    this.record(await this.request(nodes[this.nextEntry]));
  }

  private async request(entryNode: string): Promise<TrafficResult> {
    const started = this.cluster.clock.nowMs();
    const elapsed = () => Math.round(this.cluster.clock.nowMs() - started);
    try {
      const response = await this.cluster.fetch(`http://${entryNode}:${FRONTEND_NODE_PORT}/`);
      const body = parseJson(response.body);
      if (response.status === 200) return { ok: true, entryNode, hops: body.hops ?? [], totalMs: elapsed() };
      return { ok: false, entryNode, hops: [], totalMs: elapsed(), error: body.error ?? `HTTP ${response.status}` };
    } catch (error) {
      return { ok: false, entryNode, hops: [], totalMs: elapsed(), error: errorText(error) };
    }
  }

  private record(result: TrafficResult): void {
    const stats = this.stats;
    stats.sent += 1;
    if (result.ok) {
      stats.succeeded += 1;
      if (result.totalMs > SLOW_MS) stats.slow += 1;
      for (const hop of result.hops) {
        const previous = stats.perPod.get(hop.pod);
        const ms = previous ? previous.ms * (1 - SMOOTHING) + hop.ms * SMOOTHING : hop.ms;
        stats.perPod.set(hop.pod, { app: hop.app, node: hop.node, ms, count: (previous?.count ?? 0) + 1 });
      }
    } else {
      stats.failed += 1;
    }
    stats.recent = [result, ...stats.recent].slice(0, RECENT_RESULTS);
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener(this.stats);
  }
}

function emptyStats(): TrafficStats {
  return { sent: 0, succeeded: 0, failed: 0, slow: 0, perPod: new Map(), recent: [] };
}

function parseJson(text: string): Partial<AppResponse> & { error?: string } {
  try {
    return JSON.parse(text) as Partial<AppResponse> & { error?: string };
  } catch {
    return {};
  }
}
