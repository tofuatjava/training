/**
 * The activity log: your kubectl commands and the Kubernetes Events the
 * components write. Each line names the component that acted.
 */

import type { CoreV1Event } from "@ngrok/webernetes";
import { nodeLabel, withNodeLabels } from "../cluster/topology";
import { componentId, escapeHtml, flash, type ComponentRef } from "./dom";

interface Entry {
  time: string;
  sourceClass: string;
  source: string;
  text: string;
  warning: boolean;
}

const MAX_ENTRIES = 160;

const CONTROLLERS = new Set([
  "deployment-controller",
  "replicaset-controller",
  "endpointslice-controller",
  "node-controller",
  "taint-eviction-controller",
  "pod-garbage-collector",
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
    this.add({ time: this.clock(), sourceClass: "kubectl", source: "kubectl", text: command, warning: false });
  }

  addEvent(event: CoreV1Event): void {
    const component = event.source?.component ?? event.reportingComponent ?? "";
    const host = event.source?.host ?? event.reportingInstance ?? "";
    const source = describeSource(component, host);
    const object = `${event.involvedObject?.kind?.toLowerCase() ?? ""}/${event.involvedObject?.name ?? ""}`;
    this.add({
      time: this.clock(),
      sourceClass: source.cls,
      source: source.label,
      text: `<b>${escapeHtml(event.reason)}</b> ${escapeHtml(withNodeLabels(object))}: ${escapeHtml(withNodeLabels(event.message ?? ""))}`,
      warning: event.type === "Warning",
    });
    if (source.ref) flash(document.getElementById(componentId(source.ref)), "acting", 900);
  }

  private add(entry: Entry): void {
    this.entries = [entry, ...this.entries].slice(0, MAX_ENTRIES);
    this.render();
  }

  private render(): void {
    if (this.entries.length === 0) {
      this.root.innerHTML = `<p class="empty">Nothing has happened yet. Deploy something!</p>`;
      return;
    }
    this.root.innerHTML = this.entries
      .map(
        (e) => `
        <div class="log-entry ${e.warning ? "warning" : ""}">
          <span class="time">${e.time}</span>
          <span class="source ${e.sourceClass}">${escapeHtml(e.source)}</span>
          <span class="text">${e.sourceClass === "kubectl" ? `<code>${escapeHtml(e.text)}</code>` : e.text}</span>
        </div>`,
      )
      .join("");
  }
}

function describeSource(component: string, host: string): { label: string; cls: string; ref?: ComponentRef } {
  if (component === "kubelet") {
    return { label: `kubelet · ${nodeLabel(host)}`, cls: "kubelet", ref: { kind: "kubelet", node: host } };
  }
  if (component === "default-scheduler") {
    return { label: "kube-scheduler", cls: "scheduler", ref: { kind: "scheduler", node: "node-1" } };
  }
  if (CONTROLLERS.has(component)) {
    return { label: `controller-manager · ${component}`, cls: "controller-manager", ref: { kind: "controller-manager", node: "node-1" } };
  }
  return { label: component || "?", cls: "other" };
}
