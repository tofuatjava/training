/** Buttons for user traffic, and what the users experience: success rate, load spread, last responses. */

import { nodeLabel, withNodeLabels } from "../cluster/topology";
import { TIER_NAMES, type Tier } from "../config";
import type { TrafficGenerator, TrafficResult, TrafficStats } from "../app/traffic";
import { escapeHtml, setHtml, shortPodName } from "./dom";

export class TrafficPanel {
  constructor(
    private readonly root: HTMLElement,
    private readonly traffic: TrafficGenerator,
    private readonly canSend: () => boolean,
    /** Names of the pods that exist now: deleted pods drop out of the bars. */
    private readonly existingPods: () => Set<string>,
  ) {
    root.innerHTML = `
      <div class="traffic-head">
        <h3>User traffic</h3>
        <button data-send>Send 1 request</button>
        <button data-toggle class="primary">▶ Start traffic</button>
        <button data-reset class="ghost">Reset counters</button>
        <div class="traffic-numbers" data-numbers></div>
      </div>
      <div class="traffic-body">
        <div><h4>Requests per pod <small>(each Service spreads the load over its pods)</small></h4><div class="tier-bars" data-bars></div></div>
        <div><h4>Last responses</h4><div class="responses" data-responses></div></div>
      </div>`;
    root.querySelector("[data-send]")?.addEventListener("click", () => void traffic.sendOne());
    root.querySelector("[data-toggle]")?.addEventListener("click", () => this.toggle());
    root.querySelector("[data-reset]")?.addEventListener("click", () => {
      traffic.reset();
      this.render(traffic.stats);
    });
    traffic.onResult((stats) => this.render(stats));
    this.render(traffic.stats);
  }

  toggle(): void {
    if (this.traffic.running) this.traffic.stop();
    else this.traffic.start();
    this.render(this.traffic.stats);
  }

  /** Enables the buttons once the frontend Service exists. */
  updateAvailability(): void {
    const enabled = this.canSend();
    for (const button of this.root.querySelectorAll<HTMLButtonElement>("[data-send], [data-toggle]")) {
      button.disabled = !enabled;
    }
  }

  private render(stats: TrafficStats): void {
    const toggle = this.root.querySelector<HTMLButtonElement>("[data-toggle]");
    if (toggle) toggle.textContent = this.traffic.running ? "■ Stop traffic" : "▶ Start traffic";
    const rate = stats.sent ? Math.round((100 * stats.succeeded) / stats.sent) : 100;
    setHtml(
      this.root,
      "[data-numbers]",
      `<span>${stats.sent} sent</span><span class="ok">${stats.succeeded} ok</span>
       <span class="${stats.failed ? "bad" : ""}">${stats.failed} failed</span><span class="rate">${rate}% success</span>`,
    );
    setHtml(
      this.root,
      "[data-bars]",
      stats.succeeded
        ? TIER_NAMES.map((tier) => tierBars(tier, stats.perPod[tier], this.existingPods())).join("")
        : `<p class="empty">No successful requests yet.</p>`,
    );
    setHtml(this.root, "[data-responses]", stats.recent.map(responseLine).join("") || `<p class="empty">–</p>`);
  }
}

function tierBars(tier: Tier, perPod: Map<string, number>, existing: Set<string>): string {
  const pods = [...perPod].filter(([pod]) => existing.has(pod));
  const max = Math.max(1, ...pods.map(([, count]) => count));
  const bars = pods
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(
      ([pod, count]) =>
        `<div class="bar" title="${escapeHtml(pod)}"><span class="bar-label">${escapeHtml(podSuffix(pod))}</span>
         <span class="bar-fill ${tier}" style="width:${(100 * count) / max}%"></span><span class="bar-count">${count}</span></div>`,
    )
    .join("");
  return `<div class="tier-group"><h5>${tier}</h5>${bars}</div>`;
}

/** frontend-6b5bf95fd4-dvrcm → …dvrcm: the tier is the heading above. */
function podSuffix(pod: string): string {
  return `…${pod.slice(pod.lastIndexOf("-") + 1)}`;
}

/** worker-2 → frontend-…abc (worker-1) → backend-…def (worker-3) → db-…ghi (worker-2) · order #12 */
function responseLine(result: TrafficResult): string {
  const hops = [
    `via ${escapeHtml(withNodeLabels(result.entryNode || "–"))}`,
    ...TIER_NAMES.flatMap((tier) => {
      const hop = result.path[tier];
      return hop ? [`<b>${escapeHtml(shortPodName(hop.pod))}</b> <small>(${escapeHtml(nodeLabel(hop.node))})</small>`] : [];
    }),
  ].join(" → ");
  if (!result.ok) {
    return `<div class="response bad">✘ ${hops}: ${escapeHtml(result.error ?? "failed")}</div>`;
  }
  const replicas = result.replicas === 1 ? "1 db replica" : `${result.replicas} db replicas`;
  return `<div class="response ok">✔ ${hops} · order <b>#${result.order ?? "?"}</b> <small>(${replicas})</small>
    <span class="version ${escapeHtml(result.version)}">${escapeHtml(result.version)}</span></div>`;
}
