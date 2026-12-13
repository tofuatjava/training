/**
 * What the three shop images have in common: an HTTP server on the tier's
 * port, /livez and /readyz for the probes and a graceful shutdown.
 */

import { BaseImage, type HttpRequest, type HttpResponse, type ProcessContext } from "@ngrok/webernetes";
import { serviceUrl, TIERS, type Tier } from "../config";

/** The liveness probe checks for this file. `kubectl exec … rm` breaks the container. */
export const HEALTH_FILE = "/tmp/healthy";

/**
 * After SIGTERM the app keeps serving this long before it exits. Meanwhile
 * the pod is removed from the Service's EndpointSlice, so no request hits a
 * container that is already gone.
 */
const SHUTDOWN_DELAY_MS = 3_000;

/** Where a response came from: shown to the users, so they can follow a request through the tiers. */
export interface Origin {
  pod: string;
  node: string;
}

/** One running container of a tier. */
export interface AppProcess {
  handle(request: HttpRequest): Promise<HttpResponse>;
  /** False while the process cannot serve yet (the readiness probe fails). */
  isReady?(): boolean;
  /** Called on SIGTERM: the process should stop taking on new work. */
  terminate?(): void;
  /** Called once the container stops, however it stops (also SIGKILL, power off). */
  stop?(): void;
}

export class UpstreamError extends Error {}

export abstract class AppImage extends BaseImage {
  protected abstract readonly tier: Tier;
  abstract readonly defaultCommand: string[];

  /** The running process of each container, to pass signals on. */
  private readonly processes = new WeakMap<ProcessContext, AppProcess>();

  protected abstract start(ctx: ProcessContext): AppProcess;

  override async exec(ctx: ProcessContext, argv: readonly string[]): Promise<number> {
    if (argv[0] !== this.defaultCommand[0]) {
      return await super.exec(ctx, argv);
    }
    const process = this.start(ctx);
    this.processes.set(ctx, process);
    ctx.fs.write(HEALTH_FILE, "ok");
    ctx.listenHttp(TIERS[this.tier].port, async (_requestCtx, request) => {
      if (request.url.pathname === "/livez") return liveness(ctx);
      if (request.url.pathname === "/readyz") return readiness(ctx, process);
      return await process.handle(request);
    });
    try {
      return await ctx.waitUntilKilled();
    } finally {
      process.stop?.();
    }
  }

  /** Kubernetes sends SIGTERM first when it stops a container (pod deleted, scale down, rolling update, liveness restart). */
  signalHandler(ctx: ProcessContext, signal: "SIGTERM" | "SIGKILL"): void {
    if (signal !== "SIGTERM") return;
    ctx.writeStdout(`SIGTERM received, stopping in ${SHUTDOWN_DELAY_MS} ms\n`);
    this.processes.get(ctx)?.terminate?.();
    ctx.setTimeout(() => ctx.exit(0), SHUTDOWN_DELAY_MS);
  }
}

export function origin(ctx: ProcessContext): Origin {
  return { pod: ctx.pod.name, node: ctx.env.get("NODE_NAME") ?? "?" };
}

export function json(status: number, body: object, header: Record<string, string[]> = {}): HttpResponse {
  return { status, header: { "content-type": ["application/json"], ...header }, body: JSON.stringify(body) };
}

/**
 * Calls the next tier through its Service, and once more if that fails: the
 * Service then most likely picks another pod. Throws UpstreamError with a
 * message for the user.
 */
export async function callTier<T>(ctx: ProcessContext, tier: Tier, path: string, expectedStatus: number): Promise<T> {
  try {
    return await callTierOnce<T>(ctx, tier, path, expectedStatus);
  } catch (error) {
    if (!(error instanceof UpstreamError)) throw error;
    return await callTierOnce<T>(ctx, tier, path, expectedStatus);
  }
}

async function callTierOnce<T>(ctx: ProcessContext, tier: Tier, path: string, expectedStatus: number): Promise<T> {
  let response: HttpResponse;
  try {
    response = await ctx.fetch(`${serviceUrl(tier)}${path}`, { method: "POST" });
  } catch (error) {
    throw new UpstreamError(`${tier} unreachable: ${error instanceof Error ? error.message : String(error)}`);
  }
  const body = parseJson(response.body ?? "");
  if (response.status !== expectedStatus) {
    throw new UpstreamError(typeof body.error === "string" ? body.error : `${tier} answered ${response.status}`);
  }
  return body as T;
}

/** Liveness probe: is the process still working? If not, the kubelet restarts the container. */
function liveness(ctx: ProcessContext): HttpResponse {
  return ctx.fs.has(HEALTH_FILE) ? { status: 200, body: "ok\n" } : { status: 500, body: `${HEALTH_FILE} is missing\n` };
}

/** Readiness probe: may the pod get traffic? If not, it leaves the Service's EndpointSlice. */
function readiness(ctx: ProcessContext, process: AppProcess): HttpResponse {
  if (process.isReady && !process.isReady()) return { status: 503, body: "not ready yet\n" };
  return liveness(ctx);
}

function parseJson(text: string): Record<string, unknown> {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return {};
  }
}
