/**
 * The programs in the application pods. All six apps are the same program
 * with a different usage profile (config.ts): it reports its CPU and memory
 * use to the usage model, answers HTTP requests and works slower when it
 * gets less CPU than it wants.
 */

import { BaseImage, type HttpResponse, type ImageConstructor, type ProcessContext } from "@ngrok/webernetes";
import { APPS, serviceUrl, USAGE, type AppName, type ReportMode } from "../config";
import { containerLimits, containerRequests } from "../cluster/quantity";
import { slowdown, usage, type Workload } from "./usage";

/** After SIGTERM the app keeps serving this long, while the pod leaves the Service's EndpointSlice. */
const SHUTDOWN_DELAY_MS = 2_000;
/** Exit code of a process killed with SIGKILL, which is what the OOM killer sends. */
const SIGKILL_EXIT_CODE = 137;

/** One hop of a user request: which pod answered, on which node, and how long its own work took. */
export interface Hop {
  app: AppName;
  pod: string;
  node: string;
  ms: number;
}

export interface AppResponse {
  hops: Hop[];
}

abstract class AppImage extends BaseImage {
  protected abstract readonly app: AppName;
  readonly defaultCommand = ["app"];
  private readonly running = new WeakMap<ProcessContext, Workload>();

  override async exec(ctx: ProcessContext, argv: readonly string[]): Promise<number> {
    if (argv[0] !== "app") return await super.exec(ctx, argv);
    const workload = usage.register({
      app: this.app,
      namespace: ctx.pod.namespace,
      pod: ctx.pod.name,
      node: ctx.env.get("NODE_NAME") ?? "?",
      requests: containerRequests(ctx.container.apiContainer),
      limits: containerLimits(ctx.container.apiContainer),
      mode: (ctx.env.get("REPORT_MODE") ?? "idle") as ReportMode,
      kill: () => oomKill(ctx),
    });
    this.running.set(ctx, workload);
    ctx.writeStdout(`${this.app} started, using ${Math.round(workload.memory)}Mi\n`);
    ctx.listenHttp(APPS[this.app].port, async (_requestCtx, request) => {
      if (request.url.pathname === "/healthz") return { status: 200, body: "ok\n" };
      return await this.handle(ctx, workload);
    });
    try {
      return await ctx.waitUntilKilled();
    } finally {
      usage.unregister(workload);
    }
  }

  /** Kubernetes sends SIGTERM first when it stops a container. */
  signalHandler(ctx: ProcessContext, signal: "SIGTERM" | "SIGKILL"): void {
    if (signal !== "SIGTERM") return;
    ctx.setTimeout(() => ctx.exit(0), SHUTDOWN_DELAY_MS);
  }

  /** Calls the next app first (frontend → catalog), then does its own work, slower with less CPU. */
  private async handle(ctx: ProcessContext, workload: Workload): Promise<HttpResponse> {
    const hops: Hop[] = [];
    const next = this.app === "frontend" ? "catalog" : undefined;
    if (next) {
      try {
        const response = await ctx.fetch(`${serviceUrl(next)}/`, { method: "GET" });
        if (response.status !== 200) return json(503, { error: `${next} answered ${response.status}` });
        hops.push(...(JSON.parse(response.body ?? "{}") as AppResponse).hops);
      } catch (error) {
        return json(503, { error: `${next} unreachable: ${error instanceof Error ? error.message : String(error)}` });
      }
    }
    const ms = Math.round(USAGE[this.app].latencyMs * slowdown(workload));
    await ctx.sleep(ms);
    const response: AppResponse = { hops: [{ app: this.app, pod: ctx.pod.name, node: workload.node, ms }, ...hops] };
    return json(200, response);
  }
}

/**
 * The kernel's OOM killer sends SIGKILL. The container runtime then reports
 * the reason OOMKilled, which the kubelet copies into the pod status.
 */
function oomKill(ctx: ProcessContext): void {
  const container = ctx.container as unknown as { status: () => Record<string, unknown> };
  const status = container.status.bind(container);
  container.status = () => {
    const current = status();
    return current.state === "Exited" ? { ...current, reason: "OOMKilled", exitCode: SIGKILL_EXIT_CODE } : current;
  };
  ctx.writeStdout("Memory cgroup out of memory: Killed process 1 (app)\n");
  ctx.setTimeout(() => ctx.exit(SIGKILL_EXIT_CODE), 0);
}

function json(status: number, body: object): HttpResponse {
  return { status, header: { "content-type": ["application/json"] }, body: JSON.stringify(body) };
}

/** One image per app, named like in the manifests: shop/frontend:1.0 … */
export const APP_IMAGES: ImageConstructor[] = (Object.keys(APPS) as AppName[]).map((app) => {
  const [imageName, imageVersion] = APPS[app].image.split(":");
  return class extends AppImage {
    static readonly imageName = imageName;
    static readonly imageVersion = imageVersion;
    protected readonly app = app;
  } as unknown as ImageConstructor;
});
