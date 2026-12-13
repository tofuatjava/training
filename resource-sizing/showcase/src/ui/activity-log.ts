/**
 * The activity log: your kubectl commands and the Kubernetes Events the
 * components write. Each line names the component that acted. An event that
 * repeats (a ReplicaSet retrying a rejected pod) is counted, like
 * `kubectl get events` shows it, instead of filling the log.
 */

import type { CoreV1Event } from "@ngrok/webernetes";
import { nodeLabel, withNodeLabels } from "../cluster/topology";
import { escapeHtml } from "./dom";

interface Entry {
  time: string;
  sourceClass: string;
  source: string;
  text: string;
  warning: boolean;
  /** Same source, reason and object: repeats are counted on this entry. */
  key: string;
  count: number;
}

const MAX_ENTRIES = 160;

/** Routine kubelet events that would drown the interesting ones. */
const HIDDEN_REASONS = new Set(["Pulling", "Pulled", "Created", "Started", "Killing", "SandboxChanged"]);

const CONTROLLERS = new Set([
  "deployment-controller",
  "replicaset-controller",
  "endpointslice-controller",
  "garbage-collector",
]);

export class ActivityLog {
  private entries: Entry[] = [];

  constructor(
    private readonly root: HTMLElement,
    private readonly clock: () => string,
  ) {
    this.render();
  }

  addCommand(command: string): void {
    this.add({ time: this.clock(), sourceClass: "kubectl", source: "kubectl", text: command, warning: false, key: `cmd-${Math.random()}`, count: 1 });
  }

  addEvent(event: CoreV1Event): void {
    if (HIDDEN_REASONS.has(event.reason ?? "")) return;
    const component = event.source?.component ?? event.reportingComponent ?? "";
    const host = event.source?.host ?? event.reportingInstance ?? "";
    const source = describeSource(component, host);
    const object = `${event.involvedObject?.kind?.toLowerCase() ?? ""}/${event.involvedObject?.name ?? ""}`;
    const message = withNodeLabels(event.message ?? "");
    const key = `${source.label}|${event.reason}|${event.involvedObject?.name}|${message.replace(/"[^"]*"/g, "")}`;
    const text = `<b>${escapeHtml(event.reason)}</b> ${escapeHtml(withNodeLabels(object))}: ${escapeHtml(message)}`;
    const existing = this.entries.find((e) => e.key === key);
    if (existing) {
      existing.count += 1;
      existing.time = this.clock();
      existing.text = text;
      this.entries = [existing, ...this.entries.filter((e) => e !== existing)];
      this.render();
      return;
    }
    this.add({ time: this.clock(), sourceClass: source.cls, source: source.label, text, warning: event.type === "Warning", key, count: 1 });
  }

  private add(entry: Entry): void {
    this.entries = [entry, ...this.entries].slice(0, MAX_ENTRIES);
    this.render();
  }

  private render(): void {
    if (this.entries.length === 0) {
      this.root.innerHTML = `<p class="empty">Nothing has happened yet. Start with the lesson on the left.</p>`;
      return;
    }
    this.root.innerHTML = this.entries
      .map(
        (e) => `
        <div class="log-entry ${e.warning ? "warning" : ""}">
          <span class="time">${e.time}</span>
          <span class="source ${e.sourceClass}">${escapeHtml(e.source)}</span>
          <span class="text">${e.sourceClass === "kubectl" ? `<code>${escapeHtml(e.text)}</code>` : e.text}${e.count > 1 ? ` <span class="count">×${e.count}</span>` : ""}</span>
        </div>`,
      )
      .join("");
  }
}

function describeSource(component: string, host: string): { label: string; cls: string } {
  if (component === "kubelet") return { label: `kubelet · ${nodeLabel(host)}`, cls: "kubelet" };
  if (component === "kernel-monitor") return { label: `kernel · ${nodeLabel(host)}`, cls: "kernel" };
  if (component === "default-scheduler") return { label: "kube-scheduler", cls: "scheduler" };
  if (CONTROLLERS.has(component)) return { label: `controller-manager · ${component}`, cls: "controller-manager" };
  return { label: component || "?", cls: "other" };
}
