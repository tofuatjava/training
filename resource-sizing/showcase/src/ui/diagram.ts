/**
 * The cluster diagram: the control plane, and the three workers with what
 * is requested on them (what the scheduler sees), what is really used (what
 * the kernel sees) and their pods.
 */

import type { V1Node, V1Pod } from "@ngrok/webernetes";
import { EVICTION_HARD_MEMORY_MI, SYSTEM_MEMORY_MI, WORKER_ALLOCATABLE, WORKER_CAPACITY } from "../config";
import { allocatable, containerProblem, hasMemoryPressure, isNodeReady, isPodReady, isTerminating, restartCount, taintsOf } from "../cluster/k8s";
import { podLimits, podRequests, qosClass, shortCpu, shortMemory } from "../cluster/quantity";
import { MASTER_NODE, WORKER_NODES, type NodeInfo } from "../cluster/topology";
import { usage, type Workload } from "../images/usage";
import type { ClusterState } from "./cluster-state";
import { escapeHtml, nodeElementId, podElementId, requireElement, setHtml, shortPodName } from "./dom";

export interface DiagramHandlers {
  onComponent: (kind: string) => void;
  onPod: (pod: V1Pod, anchor: HTMLElement) => void;
  onNode: (node: NodeInfo, anchor: HTMLElement) => void;
}

const QOS_SHORT = { Guaranteed: "G", Burstable: "Bu", BestEffort: "BE" } as const;

export class Diagram {
  constructor(
    private readonly root: HTMLElement,
    private readonly state: ClusterState,
    handlers: DiagramHandlers,
  ) {
    root.innerHTML = `
      <div class="diagram">
        <section class="plane control">
          <h3>Control plane <small>${escapeHtml(MASTER_NODE.label)} · tainted NoSchedule</small></h3>
          <div class="components">
            ${chip("apiserver", "kube-apiserver", "admission: LimitRanger, ResourceQuota")}
            ${chip("etcd", "etcd", "stores requests and limits; not the usage")}
            ${chip("scheduler", "kube-scheduler", "filter: NodeResourcesFit · score: LeastAllocated")}
            ${chip("controller-manager", "kube-controller-manager", "ReplicaSets create the pods")}
            ${chip("metrics-server", "metrics-server", "kubectl top: the real usage")}
          </div>
        </section>
        <section class="plane">
          <h3>Worker nodes <small>each: capacity ${shortCpu(WORKER_CAPACITY.cpu)} CPU / ${shortMemory(WORKER_CAPACITY.memory)},
            allocatable ${shortCpu(WORKER_ALLOCATABLE.cpu)} CPU / ${shortMemory(WORKER_ALLOCATABLE.memory)}</small></h3>
          <div class="pending-row" data-pending-row><span>Pending, no node fits:</span><div class="pending-pods" data-pending></div></div>
          <div class="node-row">${WORKER_NODES.map(workerCard).join("")}</div>
        </section>
        <p class="legend">
          <span><i class="swatch requested"></i> requested (what the scheduler counts)</span>
          <span><i class="swatch used"></i> really used</span>
          <span><b>G</b> / <b>Bu</b> / <b>BE</b>: QoS Guaranteed, Burstable, BestEffort</span>
        </p>
      </div>`;
    root.addEventListener("click", (event) => this.onClick(event, handlers));
  }

  update(): void {
    for (const info of WORKER_NODES) {
      const card = document.getElementById(nodeElementId(info.name));
      if (!card) continue;
      const node = this.state.node(info.name);
      setHtml(card, "[data-status]", statusBadges(node));
      setHtml(card, "[data-meters]", node ? meters(node, this.state.appPodsOn(info.name)) : "");
      const pods = this.state.appPodsOn(info.name);
      setHtml(card, "[data-pods]", pods.length ? pods.map(podCard).join("") : `<div class="no-pods">no pods</div>`);
    }
    const pending = this.state.appPods().filter((pod) => !pod.spec?.nodeName);
    const row = requireElement(this.root, "[data-pending-row]");
    row.classList.toggle("visible", pending.length > 0);
    setHtml(row, "[data-pending]", pending.map(podCard).join(""));
  }

  private onClick(event: Event, handlers: DiagramHandlers): void {
    const target = event.target as HTMLElement;
    const component = target.closest<HTMLElement>("[data-component]")?.dataset.component;
    if (component) {
      handlers.onComponent(component);
      return;
    }
    const podElement = target.closest<HTMLElement>("[data-pod]");
    if (podElement) {
      const pod = this.state.appPods().find((p) => `${p.metadata?.namespace}/${p.metadata?.name}` === podElement.dataset.pod);
      if (pod) handlers.onPod(pod, podElement);
      return;
    }
    const nodeHeader = target.closest<HTMLElement>("[data-node-menu]");
    const info = WORKER_NODES.find((n) => n.name === nodeHeader?.dataset.nodeMenu);
    if (nodeHeader && info) handlers.onNode(info, nodeHeader);
  }
}

function chip(kind: string, name: string, note: string): string {
  return `<button class="chip ${kind}" data-component="${kind}"><span class="chip-name">${name}</span><span class="role">${escapeHtml(note)}</span></button>`;
}

function workerCard(info: NodeInfo): string {
  return `
    <article class="node worker" id="${nodeElementId(info.name)}">
      <header class="node-head" data-node-menu="${info.name}" title="Click: kubectl describe node">
        <strong>${info.label}</strong><span class="ip">${info.ip}</span>
        <span class="node-status" data-status></span>
      </header>
      <div class="meters" data-meters></div>
      <div class="pods" data-pods></div>
      <footer class="node-foot">
        <button class="chip kubelet" data-component="kubelet"><span class="chip-name">kubelet</span></button>
        <button class="chip kernel" data-component="kernel"><span class="chip-name">kernel · cgroups</span></button>
      </footer>
    </article>`;
}

function statusBadges(node: V1Node | undefined): string {
  if (!node) return "";
  const pressure = hasMemoryPressure(node);
  return [
    `<span class="status ${isNodeReady(node) ? "ok" : "bad"}">${isNodeReady(node) ? "Ready" : "NotReady"}</span>`,
    pressure ? `<span class="badge bad">MemoryPressure</span>` : "",
    taintsOf(node).some((t) => t.key.endsWith("memory-pressure")) ? `<span class="badge warn">taint: memory-pressure</span>` : "",
  ].join("");
}

/** Two bars per node: CPU and memory. Requested (segments per pod), really used (line), limits (text). */
function meters(node: V1Node, pods: V1Pod[]): string {
  const free = allocatable(node);
  const name = node.metadata?.name ?? "";
  const used = usage.nodeUsage(name);
  const live = pods.filter((p) => !isTerminating(p) || usage.pod(p.metadata?.namespace, p.metadata?.name));
  const sum = (pick: (p: V1Pod) => number | undefined) => live.reduce((total, p) => total + (pick(p) ?? 0), 0);
  const requested = { cpu: sum((p) => podRequests(p).cpu), memory: sum((p) => podRequests(p).memory) };
  const limits = { cpu: sum((p) => podLimits(p).cpu), memory: sum((p) => podLimits(p).memory) };
  const segments = (resource: "cpu" | "memory", total: number) =>
    live
      .map((p) => {
        const value = podRequests(p)[resource] ?? 0;
        return value
          ? `<i class="segment ${escapeHtml(p.metadata?.labels?.app)}" style="width:${(100 * value) / total}%" title="${escapeHtml(p.metadata?.name)}: ${value}"></i>`
          : "";
      })
      .join("");
  const marker = (value: number, total: number, cls = "used") =>
    `<i class="marker ${cls}" style="left:${Math.min(100, (100 * value) / total)}%"></i>`;
  // Memory: the kubelet evicts when the node's memory (incl. OS) leaves less than the threshold.
  const evictAt = WORKER_CAPACITY.memory - SYSTEM_MEMORY_MI - EVICTION_HARD_MEMORY_MI;
  const percent = (value: number, total: number) => `${Math.round((100 * value) / total)}%`;
  return `
    <div class="meter">
      <span class="meter-label">CPU</span>
      <div class="bar">${segments("cpu", free.cpu)}${marker(used.cpu, free.cpu)}</div>
      <span class="meter-text">req <b>${shortCpu(requested.cpu)}</b>/${shortCpu(free.cpu)} · used <b>${shortCpu(used.cpu)}</b>
        · lim ${shortCpu(limits.cpu)} <span class="${limits.cpu > free.cpu ? "over" : ""}">(${percent(limits.cpu, free.cpu)})</span></span>
    </div>
    <div class="meter">
      <span class="meter-label">RAM</span>
      <div class="bar">${segments("memory", free.memory)}${marker(used.memory, free.memory)}${marker(evictAt, free.memory, "evict")}</div>
      <span class="meter-text">req <b>${shortMemory(requested.memory)}</b>/${shortMemory(free.memory)} · used <b>${shortMemory(used.memory)}</b>
        · lim ${shortMemory(limits.memory)} <span class="${limits.memory > free.memory ? "over" : ""}">(${percent(limits.memory, free.memory)})</span></span>
    </div>`;
}

function podCard(pod: V1Pod): string {
  const app = pod.metadata?.labels?.app ?? "";
  const requests = podRequests(pod);
  const limits = podLimits(pod);
  const qos = qosClass(pod);
  const workload = usage.pod(pod.metadata?.namespace, pod.metadata?.name);
  const phase = podPhase(pod);
  const restarts = restartCount(pod);
  const last = containerProblem(pod).last;
  const flags = [
    workload?.starved ? `<span class="flag bad" title="gets less CPU than it needs: its neighbours took it">CPU starved</span>` : "",
    workload?.throttled ? `<span class="flag warn" title="held back by its own CPU limit">throttled</span>` : "",
    restarts ? `<span class="flag bad">↻${restarts}${last ? ` ${escapeHtml(last)}` : ""}</span>` : "",
  ].join("");
  const amount = (cpu: number | undefined, memory: number | undefined) =>
    cpu === undefined && memory === undefined ? "–" : `${cpu === undefined ? "–" : shortCpu(cpu)} · ${memory === undefined ? "–" : shortMemory(memory)}`;
  return `
    <button class="pod ${escapeHtml(app)} ${phase.cls}" id="${podElementId(pod.metadata?.namespace, pod.metadata?.name)}"
            data-pod="${escapeHtml(pod.metadata?.namespace)}/${escapeHtml(pod.metadata?.name)}" title="${escapeHtml(pod.metadata?.name)}: click for actions">
      <span class="pod-top"><span class="pod-name">${escapeHtml(shortPodName(pod.metadata?.name))}</span><span class="qos ${qos}" title="QoS class ${qos}">${QOS_SHORT[qos]}</span></span>
      <span class="pod-res">req ${amount(requests.cpu, requests.memory)}</span>
      <span class="pod-res">lim ${amount(limits.cpu, limits.memory)}</span>
      ${workload ? usageBars(workload) : ""}
      <span class="pod-state">${escapeHtml(phase.text)}</span>
      ${flags ? `<span class="pod-flags">${flags}</span>` : ""}
    </button>`;
}

/** Usage against request (and limit, if any): the bar is full at the request, red beyond it. */
function usageBars(w: Workload): string {
  const bar = (label: string, value: number, request: number | undefined, limit: number | undefined, format: (n: number) => string) => {
    const scale = Math.max(value, request ?? 0, limit ?? 0, 1);
    const reqMark = request ? `<i class="req-mark" style="left:${(100 * request) / scale}%"></i>` : "";
    const over = request !== undefined && value > request;
    return `<span class="mini" title="${label}: uses ${format(value)}, requests ${request === undefined ? "nothing" : format(request)}, limit ${limit === undefined ? "none" : format(limit)}">
      <span class="mini-label">${label}</span><span class="mini-bar"><i class="mini-fill ${over ? "over" : ""}" style="width:${(100 * value) / scale}%"></i>${reqMark}</span>
      <span class="mini-value">${format(value)}</span></span>`;
  };
  return (
    bar("cpu", w.cpuGranted, w.requests.cpu, w.limits.cpu, (n) => `${Math.round(n)}m`) +
    bar("mem", w.memory, w.requests.memory, w.limits.memory, (n) => shortMemory(n))
  );
}

function podPhase(pod: V1Pod): { cls: string; text: string } {
  if (isTerminating(pod)) return { cls: "terminating", text: "Terminating" };
  if (!pod.spec?.nodeName) return { cls: "pending", text: "Pending" };
  const problem = containerProblem(pod).now;
  if (problem) return { cls: "not-ready", text: problem };
  if (isPodReady(pod)) return { cls: "ready", text: "Running" };
  return { cls: "not-ready", text: "Starting" };
}
