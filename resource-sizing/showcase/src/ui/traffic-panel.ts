/** User traffic: start and stop it, and see how fast each pod answers. */

import { USAGE, type AppName } from "../config";
import { nodeLabel } from "../cluster/topology";
import { SLOW_MS, type TrafficGenerator, type TrafficResult, type TrafficStats } from "../app/traffic";
import { escapeHtml, setHtml, shortPodName } from "./dom";

const TIERS: AppName[] = ["frontend", "catalog"];

export class TrafficPanel {
  constructor(
    private readonly root: HTMLElement,
    private readonly traffic: TrafficGenerator,
    private readonly canSend: () => boolean,
    /** Pods that exist now: deleted pods drop out of the list. */
    private readonly existingPods: () => Set<string>,
  ) {
    root.innerHTML = `
      <div class="traffic-head">
        <h3>User traffic</h3>
        <button data-toggle class="primary">▶ Start traffic</button>
        <button data-reset class="ghost">Reset counters</button>
        <div class="traffic-numbers" data-numbers></div>
      </div>
      <div class="traffic-body">
        <div><h4>Response time per pod <small>(own work; normal: frontend ${USAGE.frontend.latencyMs} ms, catalog ${USAGE.catalog.latencyMs} ms)</small></h4><div class="tier-bars" data-bars></div></div>
        <div><h4>Last requests <small>users → frontend → catalog</small></h4><div class="responses" data-responses></div></div>
      </div>`;
    root.querySelector("[data-toggle]")?.addEventListener("click", () => this.toggle());
    root.querySelector("[data-reset]")?.addEventListener("click", () => traffic.reset());
    traffic.onResult((stats) => this.render(stats));
    this.render(traffic.stats);
  }

  toggle(): void {
    if (this.traffic.running) this.traffic.stop();
    else this.traffic.start();
    this.render(this.traffic.stats);
  }

  updateAvailability(): void {
    const button = this.root.querySelector<HTMLButtonElement>("[data-toggle]");
    if (button) button.disabled = !this.canSend() && !this.traffic.running;
  }

  private render(stats: TrafficStats): void {
    const toggle = this.root.querySelector<HTMLButtonElement>("[data-toggle]");
    if (toggle) toggle.textContent = this.traffic.running ? "■ Stop traffic" : "▶ Start traffic";
    setHtml(
      this.root,
      "[data-numbers]",
      `<span>${stats.sent} sent</span><span class="ok">${stats.succeeded} ok</span>
       <span class="${stats.slow ? "warn" : ""}">${stats.slow} slow (&gt; ${SLOW_MS} ms)</span>
       <span class="${stats.failed ? "bad" : ""}">${stats.failed} failed</span>`,
    );
    const existing = this.existingPods();
    setHtml(
      this.root,
      "[data-bars]",
      stats.perPod.size ? TIERS.map((tier) => tierBars(tier, stats, existing)).join("") : `<p class="empty">Start the traffic to see the response times.</p>`,
    );
    setHtml(this.root, "[data-responses]", stats.recent.map(responseLine).join("") || `<p class="empty">–</p>`);
  }
}

function tierBars(tier: AppName, stats: TrafficStats, existing: Set<string>): string {
  const normal = USAGE[tier].latencyMs;
  const pods = [...stats.perPod].filter(([pod, l]) => l.app === tier && existing.has(pod)).sort((a, b) => a[0].localeCompare(b[0]));
  const bars = pods
    .map(([pod, l]) => {
      const slow = l.ms > normal * 1.3;
      return `<div class="bar" title="${escapeHtml(pod)} on ${escapeHtml(nodeLabel(l.node))}">
        <span class="bar-label">${escapeHtml(shortPodName(pod))} <small>${escapeHtml(nodeLabel(l.node))}</small></span>
        <span class="bar-track"><span class="bar-fill ${tier} ${slow ? "slow" : ""}" style="width:${Math.min(100, (100 * l.ms) / (normal * 4))}%"></span></span>
        <span class="bar-count ${slow ? "slow" : ""}">${Math.round(l.ms)} ms</span></div>`;
    })
    .join("");
  return `<div class="tier-group"><h5>${tier}</h5>${bars || `<p class="empty">–</p>`}</div>`;
}

function responseLine(result: TrafficResult): string {
  if (!result.ok) return `<div class="response bad">✘ via ${escapeHtml(nodeLabel(result.entryNode))}: ${escapeHtml(result.error ?? "failed")}</div>`;
  const hops = result.hops.map((h) => `${escapeHtml(shortPodName(h.pod))} <small>(${escapeHtml(nodeLabel(h.node))}, ${h.ms} ms)</small>`).join(" → ");
  return `<div class="response ${result.totalMs > SLOW_MS ? "slow" : "ok"}">${result.totalMs > SLOW_MS ? "◔" : "✔"} <b>${result.totalMs} ms</b> ${hops}</div>`;
}
