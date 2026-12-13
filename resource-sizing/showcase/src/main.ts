/** Entry point: boots the cluster in the browser and connects it to the UI. */

import "./styles.css";
import { newLatencyProvider, type V1Pod } from "@ngrok/webernetes";
import { Kubectl, type ConsoleLine } from "./app/kubectl";
import { TrafficGenerator } from "./app/traffic";
import { Policies } from "./cluster/admission";
import { bootCluster } from "./cluster/boot";
import { isNodeReady } from "./cluster/k8s";
import { WORKER_NODES, type NodeInfo } from "./cluster/topology";
import { APPS, type AppName } from "./config";
import { usage } from "./images/usage";
import { autoplay } from "./lesson/autoplay";
import { STEPS, type LessonContext, type Tab } from "./lesson/steps";
import { ActivityLog } from "./ui/activity-log";
import { BudgetPanel } from "./ui/budget-panel";
import { ClusterState } from "./ui/cluster-state";
import { COMPONENT_INFO } from "./ui/component-info";
import { Console } from "./ui/console";
import { Diagram } from "./ui/diagram";
import { escapeHtml, requireElement, throttleToFrame } from "./ui/dom";
import { Guide } from "./ui/guide";
import { Popover, type MenuItem } from "./ui/popover";
import { ResourcesPanel, podResourceText } from "./ui/resources-panel";
import { TrafficPanel } from "./ui/traffic-panel";

/** Network latency per hop. Small, so the response times show the CPU, not the network. */
const NETWORK_LATENCY_MS = 4;

const app = requireElement(document, "#app");
app.innerHTML = `
  <header class="topbar">
    <h1>Resource <span>sizing</span></h1>
    <span class="sim-time" data-time>booting…</span>
    <button data-pause>❚❚ Pause</button>
    <button data-reset class="ghost">↺ Reset</button>
  </header>
  <main class="layout">
    <aside class="left">
      <section class="guide" data-guide></section>
      <section class="terminal"><h3>Terminal</h3><div class="console" data-console></div></section>
    </aside>
    <section class="center">
      <div class="panel" data-diagram></div>
      <section class="panel budget" data-budget></section>
      <section class="panel traffic" data-traffic></section>
      <aside class="panel info" data-info><p class="empty">Click a component in the diagram to see what it does with resources.</p></aside>
    </section>
    <aside class="right">
      <nav class="tabs">
        <button data-tab-button="activity" class="active">Activity</button>
        <button data-tab-button="resources">kubectl get</button>
      </nav>
      <div class="tab activity-log" data-tab="activity"></div>
      <div class="tab" data-tab="resources" hidden></div>
    </aside>
  </main>
  <div class="boot-overlay" data-boot>Booting a small Kubernetes cluster in your browser …</div>`;

const policies = new Policies();
const latency = newLatencyProvider({
  clusterNetworkRequestLatency: () => NETWORK_LATENCY_MS,
  clusterNetworkResponseLatency: () => NETWORK_LATENCY_MS,
});
const cluster = await bootCluster(latency, policies);
const bootedAt = cluster.clock.nowMs();
const simTime = () => {
  const seconds = Math.floor((cluster.clock.nowMs() - bootedAt) / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
};

const state = new ClusterState(cluster);
const terminal = new Console(requireElement(app, "[data-console]"));
const activity = new ActivityLog(requireElement(app, '[data-tab="activity"]'), simTime);
const kubectl = new Kubectl(cluster, policies, (line: ConsoleLine) => {
  terminal.write(line);
  if (line.kind === "command") activity.addCommand(line.text.replace(/\s+#.*$/, ""));
});
const popover = new Popover();
const diagram = new Diagram(requireElement(app, "[data-diagram]"), state, { onComponent: showComponentInfo, onPod: openPodMenu, onNode: openNodeMenu });
const budget = new BudgetPanel(requireElement(app, "[data-budget]"), state, policies);

const readyWorkers = () =>
  WORKER_NODES.map((n) => n.name).filter((name) => {
    const node = state.node(name);
    return node !== undefined && isNodeReady(node);
  });
const traffic = new TrafficGenerator(cluster, readyWorkers);
const trafficPanel = new TrafficPanel(
  requireElement(app, "[data-traffic]"),
  traffic,
  () => Boolean(state.deployment("frontend")),
  () => new Set(state.appPods().map((p) => p.metadata?.name ?? "")),
);
const resources = new ResourcesPanel(requireElement(app, '[data-tab="resources"]'), state, policies);

const lesson: LessonContext = {
  kubectl,
  state,
  policies,
  toggleTraffic: (on) => {
    if (on !== traffic.running) trafficPanel.toggle();
  },
  showTab,
  showResources: (kind) => {
    showTab("resources");
    resources.show(kind);
  },
};
const guide = new Guide(requireElement(app, "[data-guide]"), STEPS, lesson);

// ---- wiring ----------------------------------------------------------------

const redraw = throttleToFrame(() => {
  diagram.update();
  budget.render();
  resources.refresh();
  guide.refresh();
  trafficPanel.updateAvailability();
});
state.onNewEvent((event) => activity.addEvent(event));
state.onChange(redraw);
policies.onChange(redraw);
usage.onChange(redraw);
state.start();

window.setInterval(() => {
  redraw();
  requireElement(app, "[data-time]").textContent = `cluster time ${simTime()}${cluster.isPaused() ? " (paused)" : ""}`;
}, 500);

requireElement(app, "[data-pause]").addEventListener("click", (event) => {
  if (cluster.isPaused()) cluster.resume();
  else cluster.pause();
  (event.currentTarget as HTMLElement).textContent = cluster.isPaused() ? "▶ Resume" : "❚❚ Pause";
});
requireElement(app, "[data-reset]").addEventListener("click", () => window.location.reload());
requireElement(app, ".tabs").addEventListener("click", (event) => {
  const tab = (event.target as HTMLElement).closest<HTMLElement>("[data-tab-button]")?.dataset.tabButton as Tab | undefined;
  if (tab) showTab(tab);
});

requireElement(app, "[data-boot]").remove();
diagram.update();
budget.render();

if (new URLSearchParams(window.location.search).has("autoplay")) {
  void autoplay(STEPS, lesson, (index) => guide.goTo(index), (ms) => cluster.clock.wait(ms));
}

// ---- helpers ---------------------------------------------------------------

function showTab(tab: Tab): void {
  for (const element of app.querySelectorAll<HTMLElement>("[data-tab]")) element.hidden = element.dataset.tab !== tab;
  for (const button of app.querySelectorAll<HTMLElement>("[data-tab-button]")) button.classList.toggle("active", button.dataset.tabButton === tab);
}

function showComponentInfo(kind: string): void {
  const info = COMPONENT_INFO[kind];
  if (!info) return;
  requireElement(app, "[data-info]").innerHTML = `
    <h3>${escapeHtml(info.title)}</h3>
    <p class="info-role">${escapeHtml(info.role)}</p>
    <ul>${info.details.map((d) => `<li>${escapeHtml(d)}</li>`).join("")}</ul>
    ${info.simulator ? `<p class="simulator">In this simulator: ${escapeHtml(info.simulator)}</p>` : ""}`;
}

function openPodMenu(pod: V1Pod, anchor: HTMLElement): void {
  const name = pod.metadata?.name ?? "";
  const appName = pod.metadata?.labels?.app as AppName | undefined;
  const items: MenuItem[] = [
    { label: podResourceText(pod) },
    { label: "kubectl describe pod", hint: "requests, limits, QoS, last state", run: () => void kubectl.describePod(pod) },
    { label: "kubectl top pods", hint: "what it really uses", run: () => void kubectl.topPods() },
    { label: "Delete pod", hint: "the ReplicaSet replaces it", run: () => void kubectl.deletePod(pod), danger: true },
  ];
  const replicas = appName && APPS[appName] ? state.deployment(appName)?.spec?.replicas : undefined;
  if (appName && replicas !== undefined) {
    items.push({ label: `Scale ${appName} to ${replicas + 1}`, hint: "kubectl scale", run: () => void kubectl.scale(appName, replicas + 1) });
    if (replicas > 1) items.push({ label: `Scale ${appName} to ${replicas - 1}`, hint: "kubectl scale", run: () => void kubectl.scale(appName, replicas - 1) });
  }
  popover.open(anchor, name, items);
}

function openNodeMenu(node: NodeInfo, anchor: HTMLElement): void {
  popover.open(anchor, node.label, [
    { label: "kubectl describe node", hint: "allocated resources, overcommitment", run: () => void kubectl.describeNode(node.name) },
    { label: "kubectl top nodes", run: () => void kubectl.topNodes() },
    { label: "kubectl get nodes", run: () => lesson.showResources("nodes") },
  ]);
}
