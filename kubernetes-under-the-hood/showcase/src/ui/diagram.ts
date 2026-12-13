/**
 * The cluster diagram: three control-plane nodes with their components,
 * three workers with their pods, and the two clients (kubectl and users).
 */

import type { V1Node, V1Pod } from "@ngrok/webernetes";
import { APP_NAMESPACE } from "../config";
import { isPodReady, isTerminating, lastHeartbeatMs, nodeReadyStatus, restartCount, taintsOf } from "../cluster/k8s";
import { LEADER_NODE, MASTER_NODES, WORKER_NODES, type NodeInfo } from "../cluster/topology";
import type { ClusterState } from "./cluster-state";
import { componentId, escapeHtml, nodeElementId, podElementId, requireElement, shortPodName, type ComponentKind } from "./dom";

export interface DiagramHandlers {
  onComponent: (kind: string) => void;
  onPod: (pod: V1Pod, anchor: HTMLElement) => void;
  onNode: (node: NodeInfo, anchor: HTMLElement) => void;
}

export interface NodeFacts {
  isPoweredOff: (name: string) => boolean;
  nowMs: () => number;
}

const LABELS: Record<ComponentKind, string> = {
  apiserver: "kube-apiserver",
  etcd: "etcd",
  scheduler: "kube-scheduler",
  "controller-manager": "kube-controller-manager",
  kubelet: "kubelet",
  "kube-proxy": "kube-proxy",
  coredns: "CoreDNS",
};

export class Diagram {
  readonly stage: HTMLElement;
  readonly overlay: HTMLElement;
  private readonly rendered = new Map<string, string>();

  constructor(
    root: HTMLElement,
    private readonly state: ClusterState,
    private readonly facts: NodeFacts,
    handlers: DiagramHandlers,
  ) {
    root.innerHTML = `
      <div class="diagram" data-stage>
        <div class="client-row">
          <button class="client" id="${componentId({ kind: "kubectl" })}" data-component="kubectl">⌨ kubectl <small>you</small></button>
          <span class="client-note">→ load balancer → any API server</span>
        </div>
        <section class="plane">
          <h3>Control plane <small>3 nodes · tainted NoSchedule · etcd quorum 2 of 3</small></h3>
          <div class="node-row">${MASTER_NODES.map(masterCard).join("")}</div>
        </section>
        <section class="plane">
          <h3>Worker nodes <small>run the application pods</small></h3>
          <div class="pending-row" data-pending-row><span>waiting for a node:</span><div class="pending-pods" data-pending></div></div>
          <div class="node-row">${WORKER_NODES.map(workerCard).join("")}</div>
        </section>
        <div class="client-row">
          <button class="client" id="${componentId({ kind: "users" })}" data-component="users">👥 users <small>browser</small></button>
          <span class="client-note">→ external load balancer → NodePort 30080 on a Ready worker</span>
        </div>
        <div class="flight-layer" data-overlay></div>
      </div>`;
    this.stage = requireElement(root, "[data-stage]");
    this.overlay = requireElement(root, "[data-overlay]");
    this.stage.addEventListener("click", (event) => this.onClick(event, handlers));
  }

  /** Brings node status, heartbeat ages and pods up to date. */
  update(): void {
    for (const info of [...MASTER_NODES, ...WORKER_NODES]) {
      const card = document.getElementById(nodeElementId(info.name));
      if (!card) continue;
      const node = this.state.node(info.name);
      this.updateNodeStatus(card, info, node);
      if (info.role === "worker") this.updatePods(card, info.name);
    }
    this.updatePendingPods();
  }

  /** Pods the scheduler has not placed yet. */
  private updatePendingPods(): void {
    const pending = this.state.appPods().filter((pod) => !pod.spec?.nodeName);
    const row = requireElement(this.stage, "[data-pending-row]");
    row.classList.toggle("visible", pending.length > 0);
    const html = pending.map(podCard).join("");
    if (this.rendered.get("pending") !== html) {
      this.rendered.set("pending", html);
      requireElement(row, "[data-pending]").innerHTML = html;
    }
  }

  private updateNodeStatus(card: HTMLElement, info: NodeInfo, node: V1Node | undefined): void {
    const poweredOff = this.facts.isPoweredOff(info.name);
    const ready = node ? nodeReadyStatus(node) : "Deleted";
    const cordoned = Boolean(node?.spec?.unschedulable);
    const unreachable = node ? taintsOf(node).some((t) => t.key === "node.kubernetes.io/unreachable") : false;
    card.classList.toggle("powered-off", poweredOff);
    card.classList.toggle("deleted", !node);
    card.classList.toggle("not-ready", ready !== "True");

    const heartbeat = node ? lastHeartbeatMs(node) : undefined;
    const age = heartbeat === undefined ? "–" : `${Math.max(0, Math.round((this.facts.nowMs() - heartbeat) / 1000))} s ago`;
    const status = ready === "True" ? "Ready" : ready === "Deleted" ? "deleted" : `NotReady (${ready})`;
    const badges = [
      `<span class="status ${ready === "True" ? "ok" : "bad"}">${escapeHtml(status)}</span>`,
      cordoned ? `<span class="badge warn">SchedulingDisabled</span>` : "",
      unreachable ? `<span class="badge bad">taint: unreachable</span>` : "",
      poweredOff ? `<span class="badge off">⚡ powered off</span>` : "",
    ].join("");
    this.setHtml(card, "[data-status]", badges);
    this.setHtml(card, "[data-heartbeat]", `♥ ${escapeHtml(age)}`);
  }

  private updatePods(card: HTMLElement, nodeName: string): void {
    const pods = this.state.podsOn(nodeName).filter((pod) => pod.metadata?.namespace === APP_NAMESPACE);
    const html = pods.length ? pods.map(podCard).join("") : `<div class="no-pods">no pods</div>`;
    this.setHtml(card, "[data-pods]", html);
  }

  /** Replaces the content only if it changed, so elements (and running dots) stay in place. */
  private setHtml(card: HTMLElement, selector: string, html: string): void {
    const key = `${card.id}${selector}`;
    if (this.rendered.get(key) === html) return;
    this.rendered.set(key, html);
    requireElement(card, selector).innerHTML = html;
  }

  private onClick(event: Event, handlers: DiagramHandlers): void {
    const target = event.target as HTMLElement;
    const component = target.closest<HTMLElement>("[data-component]");
    if (component?.dataset.component) {
      handlers.onComponent(component.dataset.component);
      return;
    }
    const podElement = target.closest<HTMLElement>("[data-pod]");
    if (podElement) {
      const pod = this.state.appPods().find((p) => p.metadata?.name === podElement.dataset.pod);
      if (pod) handlers.onPod(pod, podElement);
      return;
    }
    const nodeHeader = target.closest<HTMLElement>("[data-node-menu]");
    const info = [...MASTER_NODES, ...WORKER_NODES].find((n) => n.name === nodeHeader?.dataset.nodeMenu);
    if (nodeHeader && info) handlers.onNode(info, nodeHeader);
  }
}

function chip(kind: ComponentKind, node: string, extra = ""): string {
  return `<button class="chip ${kind}" id="${componentId({ kind, node })}" data-component="${kind}">
      <span class="chip-name">${LABELS[kind]}</span>${extra}</button>`;
}

function nodeHeader(info: NodeInfo): string {
  return `
    <header class="node-head" data-node-menu="${info.name}" title="Click for node actions">
      <strong>${info.label}</strong><span class="ip">${info.ip}</span>
      <span class="node-status" data-status></span>
    </header>`;
}

function masterCard(info: NodeInfo): string {
  const isLeader = info.name === LEADER_NODE.name;
  const role = (text: string, active: boolean) => `<span class="role ${active ? "active" : ""}">${text}</span>`;
  return `
    <article class="node master" id="${nodeElementId(info.name)}">
      ${nodeHeader(info)}
      <div class="components">
        ${chip("apiserver", info.name, role("active", true))}
        ${chip("etcd", info.name, role(isLeader ? "leader" : "follower", isLeader))}
        ${chip("scheduler", info.name, role(isLeader ? "leader" : "standby", isLeader))}
        ${chip("controller-manager", info.name, role(isLeader ? "leader" : "standby", isLeader))}
      </div>
      <footer class="node-foot">
        ${chip("kubelet", info.name, `<span class="heartbeat" data-heartbeat></span>`)}
        ${isLeader ? chip("coredns", info.name) : ""}
      </footer>
    </article>`;
}

function workerCard(info: NodeInfo): string {
  return `
    <article class="node worker" id="${nodeElementId(info.name)}">
      ${nodeHeader(info)}
      <div class="pods" data-pods></div>
      <footer class="node-foot">
        ${chip("kubelet", info.name, `<span class="heartbeat" data-heartbeat></span>`)}
        ${chip("kube-proxy", info.name)}
        <span class="runtime" title="Container runtime">containerd</span>
      </footer>
    </article>`;
}

function podCard(pod: V1Pod): string {
  const app = pod.metadata?.labels?.app ?? "";
  const image = pod.spec?.containers?.[0]?.image ?? "";
  const version = image.endsWith(":2.0") ? "v2" : "";
  const restarts = restartCount(pod);
  const phase = podPhase(pod);
  return `
    <button class="pod ${escapeHtml(app)} ${phase.cls} ${version}" id="${podElementId(pod.metadata?.namespace, pod.metadata?.name)}"
            data-pod="${escapeHtml(pod.metadata?.name)}" title="${escapeHtml(pod.metadata?.name)}: click for actions">
      <span class="pod-name">${escapeHtml(shortPodName(pod.metadata?.name))}</span>
      <span class="pod-state">${phase.text}${version ? ` · ${version}` : ""}${restarts ? ` · ↻${restarts}` : ""}</span>
    </button>`;
}

function podPhase(pod: V1Pod): { cls: string; text: string } {
  if (isTerminating(pod)) return { cls: "terminating", text: "Terminating" };
  if (!pod.spec?.nodeName) return { cls: "pending", text: "Pending" };
  if (isPodReady(pod)) return { cls: "ready", text: "Ready" };
  const waiting = pod.status?.containerStatuses?.[0]?.state?.waiting?.reason;
  return { cls: "not-ready", text: waiting ?? (pod.status?.phase === "Running" ? "NotReady" : "Starting") };
}
