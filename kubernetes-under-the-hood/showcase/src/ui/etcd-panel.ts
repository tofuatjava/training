/** Shows the keys in etcd, the revision, and every write as it happens. */

import { stringify } from "yaml";
import { withNodeLabels } from "../cluster/topology";
import type { ApiCall } from "./api-calls";
import { escapeHtml, setHtml, throttleToFrame, type ComponentRef } from "./dom";
import { REGISTRY_PREFIX, type EtcdObserver, type EtcdWrite } from "./etcd-observer";

interface RecentWrite {
  revision: number;
  op: string;
  key: string;
  actor: string;
}

const MAX_RECENT = 14;
const HIDDEN_BY_DEFAULT = ["/registry/events/", "/registry/ranges/"];

export class EtcdPanel {
  private recent: RecentWrite[] = [];
  private selectedKey: string | undefined;
  private showHidden = false;
  private hideHeartbeats = true;
  private readonly scheduleRender = throttleToFrame(() => this.render());

  constructor(
    private readonly root: HTMLElement,
    private readonly etcd: EtcdObserver,
  ) {
    root.innerHTML = `
      <div class="etcd-head">
        <div><span class="big" data-revision>0</span> revision</div>
        <div><span class="big" data-count>0</span> keys</div>
        <label><input type="checkbox" data-show-hidden> Events &amp; internals</label>
        <label><input type="checkbox" data-heartbeats checked> hide heartbeats</label>
      </div>
      <h4>Latest writes <small>(every change goes through the API server into etcd)</small></h4>
      <div class="etcd-recent" data-recent></div>
      <h4>Keys <small>click a key to see the stored object</small></h4>
      <div class="etcd-split">
        <div class="etcd-keys" data-keys></div>
        <pre class="etcd-value" data-value>Select a key.</pre>
      </div>`;
    root.querySelector<HTMLInputElement>("[data-show-hidden]")?.addEventListener("change", (event) => {
      this.showHidden = (event.target as HTMLInputElement).checked;
      this.render();
    });
    root.querySelector<HTMLInputElement>("[data-heartbeats]")?.addEventListener("change", (event) => {
      this.hideHeartbeats = (event.target as HTMLInputElement).checked;
    });
    root.querySelector("[data-keys]")?.addEventListener("click", (event) => {
      const row = (event.target as HTMLElement).closest<HTMLElement>("[data-key]");
      if (row?.dataset.key) {
        this.selectedKey = row.dataset.key;
        this.render();
      }
    });
    this.render();
  }

  recordWrite(write: EtcdWrite, call: ApiCall | undefined): void {
    const hidden = HIDDEN_BY_DEFAULT.some((prefix) => write.key.startsWith(prefix));
    if ((!hidden || this.showHidden) && !(call?.heartbeat && this.hideHeartbeats)) {
      this.recent = [
        { revision: write.revision, op: write.op, key: write.key, actor: call ? actorName(call.actor) : "" },
        ...this.recent,
      ].slice(0, MAX_RECENT);
    }
    this.scheduleRender();
  }

  private render(): void {
    this.set("[data-revision]", String(this.etcd.revision));
    this.set("[data-count]", String(this.etcd.entries.size));
    this.set(
      "[data-recent]",
      this.recent
        .map(
          (w) => `<div class="write ${w.op}"><span class="rev">#${w.revision}</span><span class="op">${w.op.toUpperCase()}</span>
                  <span class="key">${escapeHtml(w.key.slice(REGISTRY_PREFIX.length - 1))}</span><span class="actor">${escapeHtml(w.actor)}</span></div>`,
        )
        .join("") || `<p class="empty">No writes yet.</p>`,
    );
    this.set("[data-keys]", this.keyList());
    this.set("[data-value]", this.selectedValue());
  }

  private keyList(): string {
    const keys = [...this.etcd.entries.values()]
      .filter((entry) => this.showHidden || !HIDDEN_BY_DEFAULT.some((prefix) => entry.key.startsWith(prefix)))
      .sort((a, b) => a.key.localeCompare(b.key));
    return keys
      .map(
        (entry) => `<div class="key-row ${entry.key === this.selectedKey ? "selected" : ""}" data-key="${escapeHtml(entry.key)}">
          <span>${escapeHtml(entry.key.slice(REGISTRY_PREFIX.length - 1))}${nodeHint(entry.key)}</span><span class="rev">rev ${entry.modRevision}</span></div>`,
      )
      .join("");
  }

  private selectedValue(): string {
    if (!this.selectedKey) return "Select a key.";
    const entry = this.etcd.entries.get(this.selectedKey);
    if (!entry) return `${this.selectedKey}\n\n(deleted)`;
    try {
      return escapeHtml(`# ${entry.key}  (mod revision ${entry.modRevision}, version ${entry.version})\n${stringify(JSON.parse(entry.value))}`);
    } catch {
      return escapeHtml(entry.value);
    }
  }

  private set(selector: string, html: string): void {
    setHtml(this.root, selector, html);
  }
}

/** Node keys use the cluster's names (node-4); show the UI name next to them. */
function nodeHint(key: string): string {
  const match = /^\/registry\/nodes\/(node-\d+)$/.exec(key);
  return match ? ` <span class="hint">= ${escapeHtml(withNodeLabels(match[1]))}</span>` : "";
}

function actorName(ref: ComponentRef): string {
  if (!("node" in ref)) return ref.kind;
  const name = ref.kind === "scheduler" ? "kube-scheduler" : ref.kind === "controller-manager" ? "controller-manager" : ref.kind;
  return ref.kind === "kubelet" ? `kubelet · ${withNodeLabels(ref.node)}` : name;
}
