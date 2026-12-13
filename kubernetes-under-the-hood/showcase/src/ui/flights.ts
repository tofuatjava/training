/** Moving dots between elements of the diagram. */

import { byId, centerOf } from "./dom";

export type FlightKind = "api" | "watch" | "replication" | "heartbeat" | "traffic" | "probe" | "failed";

/** Above this many dots in the air, low-priority flights are skipped. */
const MAX_ACTIVE = 70;

export class FlightLayer {
  private active = 0;

  constructor(
    private readonly stage: HTMLElement,
    private readonly overlay: HTMLElement,
  ) {}

  get busy(): boolean {
    return this.active > MAX_ACTIVE;
  }

  /** Flies a dot along the elements with the given ids, in totalMs. Missing elements are skipped. */
  async flyPath(ids: string[], kind: FlightKind, totalMs: number): Promise<void> {
    const points = this.points(ids);
    if (points.length < 2) return;
    const lengths = points.slice(1).map((p, i) => Math.hypot(p.x - points[i].x, p.y - points[i].y));
    const total = lengths.reduce((a, b) => a + b, 0) || 1;
    const dot = this.createDot(kind, points[0]);
    this.active += 1;
    try {
      for (let i = 1; i < points.length; i += 1) {
        await this.move(dot, points[i - 1], points[i], Math.max(60, (totalMs * lengths[i - 1]) / total));
      }
    } finally {
      dot.remove();
      this.active -= 1;
    }
  }

  /** Length in pixels of the path through these elements. */
  pathLength(ids: string[]): number {
    const points = this.points(ids);
    return points.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - points[i].x, p.y - points[i].y), 0);
  }

  private points(ids: string[]): { x: number; y: number }[] {
    return ids
      .map((id) => byId(id))
      .filter((element): element is HTMLElement => element !== null && element.isConnected)
      .map((element) => centerOf(element, this.stage));
  }

  private createDot(kind: FlightKind, at: { x: number; y: number }): HTMLElement {
    const dot = document.createElement("div");
    dot.className = `flight ${kind}`;
    dot.style.transform = translate(at);
    this.overlay.appendChild(dot);
    return dot;
  }

  private async move(dot: HTMLElement, from: { x: number; y: number }, to: { x: number; y: number }, ms: number): Promise<void> {
    const animation = dot.animate([{ transform: translate(from) }, { transform: translate(to) }], {
      duration: ms,
      easing: "linear",
      fill: "forwards",
    });
    await animation.finished.catch(() => undefined);
  }
}

function translate(point: { x: number; y: number }): string {
  return `translate(${point.x}px, ${point.y}px) translate(-50%, -50%)`;
}
