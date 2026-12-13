/** Entry point: boots the cluster in the browser and connects it to the UI. */

import "./styles.css";
import { newLatencyProvider, type V1Pod } from "@ngrok/webernetes";
import { Kubectl, type ConsoleLine } from "./app/kubectl";
import { TrafficGenerator } from "./app/traffic";
import { bootCluster } from "./cluster/boot";
import { isNodeReady } from "./cluster/k8s";
import { TIER_NAMES } from "./config";
import { WORKER_NODES, type NodeInfo } from "./cluster/topology";
import { autoplay } from "./lesson/autoplay";
import { STEPS, type LessonContext, type Tab } from "./lesson/steps";
import { ActivityLog } from "./ui/activity-log";
import { Animations } from "./ui/animations";
import { describeWrite } from "./ui/api-calls";
import { ClusterState } from "./ui/cluster-state";
import { COMPONENT_INFO } from "./ui/component-info";
import { Console } from "./ui/console";
import { Diagram } from "./ui/diagram";
import { escapeHtml, requireElement, throttleToFrame } from "./ui/dom";
import { EtcdObserver } from "./ui/etcd-observer";
import { EtcdPanel } from "./ui/etcd-panel";
import { FlightLayer } from "./ui/flights";
import { Guide } from "./ui/guide";
import { Popover, type MenuItem } from "./ui/popover";
import { ResourcesPanel } from "./ui/resources-panel";
import { TrafficPanel } from "./ui/traffic-panel";

const app = requireElement(document, "#app");
app.innerHTML = `
  <header class="topbar">
    <h1>Kubernetes <span>under the hood</span></h1>
    <span class="sim-time" data-time>booting…</span>
    <div class="toggles">
      <label><input type="checkbox" data-setting="apiCalls" checked> API calls</label>
      <label><input type="checkbox" data-setting="heartbeats"> heartbeat calls</label>
      <label><input type="checkbox" data-setting="probes"> probes</label>
    </div>
    <button data-pause>❚❚ Pause</button>
    <button data-reset class="ghost">↺ Reset</button>
  </header>
  <main class="layout">
    <aside class="left">
      <section class="guide" data-guide></section>
      <section class="terminal"><h3>Terminal</h3><div class="console" data-console></div></section>
    </aside>
    <section class="center">
      <div data-diagram></div>
      <section class="traffic" data-traffic></section>
      <aside class="info" data-info><p class="empty">Click a component in the diagram to see what it does.</p></aside>
    </section>
    <aside class="right">
      <nav class="tabs">
        <button data-tab-button="activity" class="active">Activity</button>
        <button data-tab-button="etcd">etcd</button>
        <button data-tab-button="resources">kubectl get</button>
      </nav>
      <div class="tab activity-log" data-tab="activity"></div>
      <div class="tab" data-tab="etcd" hidden></div>
      <div class="tab" data-tab="resources" hidden></div>
    </aside>
  </main>
  <div class="boot-overlay" data-boot>Booting a 6-node Kubernetes cluster in your browser …</div>`;

const holder: { animations?: Animations } = {};
const latency = newLatencyProvider({
  clusterNetworkRequestLatency: (_ctx, event) => holder.animations?.latencyMs(event) ?? 50,
  clusterNetworkResponseLatency: (_ctx, event) => holder.animations?.latencyMs(event) ?? 50,
});

const cluster = await bootCluster(latency);
const bootedAt = cluster.clock.nowMs();
const simTime = () => {
  const seconds = Math.floor((cluster.clock.nowMs() - bootedAt) / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
};

const state = new ClusterState(cluster);
const etcd = new EtcdObserver(cluster);
const terminal = new Console(requireElement(app, "[data-console]"));
const activity = new ActivityLog(requireElement(app, '[data-tab="activity"]'), simTime);
const kubectl = new Kubectl(cluster, (line: ConsoleLine) => {
  terminal.write(line);
  if (line.kind === "command") activity.addCommand(line.text);
});
const popover = new Popover();
const diagram = new Diagram(
  requireElement(app, "[data-diagram]"),
  state,
  { isPoweredOff: (name) => kubectl.isNodeFailed(name), nowMs: () => cluster.clock.nowMs() },
  { onComponent: showComponentInfo, onPod: openPodMenu, onNode: openNodeMenu },
);
const animations = new Animations(new FlightLayer(diagram.stage, diagram.overlay));
holder.animations = animations;

const readyWorkers = () =>
  WORKER_NODES.map((n) => n.name).filter((name) => {
    const node = state.node(name);
    return node !== undefined && isNodeReady(node);
  });
const traffic = new TrafficGenerator(cluster, readyWorkers);
const trafficPanel = new TrafficPanel(
  requireElement(app, "[data-traffic]"),
  traffic,
  () => state.services.list().some((s) => s.metadata?.name === "frontend"),
  () => new Set(state.appPods().map((p) => p.metadata?.name ?? "")),
);
const resources = new ResourcesPanel(requireElement(app, '[data-tab="resources"]'), state, () => cluster.clock.nowMs());
const etcdPanel = new EtcdPanel(requireElement(app, '[data-tab="etcd"]'), etcd);

const lesson: LessonContext = {
  kubectl,
  state,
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

cluster.on("request", (event) => animations.showNetwork(event, "request"));
cluster.on("response", (event) => animations.showNetwork(event, "response"));
etcd.onWrite((write) => {
  const call = describeWrite(write, { userIsActing: () => kubectl.isActing, isNodeFailed: (n) => kubectl.isNodeFailed(n) });
  etcdPanel.recordWrite(write, call);
  if (call) void animations.showApiCall(call);
});
state.onNewEvent((event) => activity.addEvent(event));
state.onChange(
  throttleToFrame(() => {
    diagram.update();
    resources.refresh();
    guide.refresh();
    trafficPanel.updateAvailability();
  }),
);
state.start();
await etcd.start();

window.setInterval(() => {
  diagram.update();
  resources.refresh();
  requireElement(app, "[data-time]").textContent = `cluster time ${simTime()}${cluster.isPaused() ? " (paused)" : ""}`;
}, 500);

requireElement(app, ".toggles").addEventListener("change", (event) => {
  const input = event.target as HTMLInputElement;
  const key = input.dataset.setting as keyof Animations["settings"] | undefined;
  if (key) animations.settings[key] = input.checked;
});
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

if (new URLSearchParams(window.location.search).has("autoplay")) {
  void autoplay(STEPS, lesson, (index) => guide.goTo(index), (ms) => cluster.clock.wait(ms));
}

// ---- helpers ---------------------------------------------------------------

function showTab(tab: Tab): void {
  for (const element of app.querySelectorAll<HTMLElement>("[data-tab]")) element.hidden = element.dataset.tab !== tab;
  for (const button of app.querySelectorAll<HTMLElement>("[data-tab-button]")) {
    button.classList.toggle("active", button.dataset.tabButton === tab);
  }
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
  const items: MenuItem[] = [
    { label: "Delete pod", hint: "kubectl delete pod: the ReplicaSet replaces it", run: () => void kubectl.deletePod(name), danger: true },
  ];
  items.push({ label: "Break the container", hint: "liveness probe fails: the kubelet restarts it", run: () => void kubectl.breakContainer(name) });
  const tier = TIER_NAMES.find((t) => t === pod.metadata?.labels?.app);
  const replicas = tier ? state.deployment(tier)?.spec?.replicas : undefined;
  if (tier && replicas !== undefined) {
    items.push({ label: `Scale ${tier} to ${replicas + 1}`, hint: "kubectl scale", run: () => void kubectl.scale(tier, replicas + 1) });
    if (replicas > 1) {
      items.push({ label: `Scale ${tier} to ${replicas - 1}`, hint: "kubectl scale", run: () => void kubectl.scale(tier, replicas - 1) });
    }
  }
  items.push({ label: "Show in kubectl get pods", run: () => lesson.showResources("pods") });
  popover.open(anchor, name, items);
}

function openNodeMenu(node: NodeInfo, anchor: HTMLElement): void {
  if (node.role === "control-plane") {
    popover.open(anchor, node.label, [
      { label: "Control-plane nodes cannot be switched off here: Webernetes runs the whole control plane on master-1. In a real cluster, losing one of three masters is fine: etcd still has a majority (2 of 3)." },
      { label: "kubectl get nodes", run: () => lesson.showResources("nodes") },
    ]);
    return;
  }
  const apiNode = state.node(node.name);
  const failed = kubectl.isNodeFailed(node.name);
  const items: MenuItem[] = [];
  if (apiNode && !failed) {
    items.push({ label: "⚡ Power off", hint: "the node fails without warning", run: () => void kubectl.powerOff(node.name), danger: true });
    items.push({ label: "kubectl drain", hint: "cordon + evict pods", run: () => void kubectl.drain(node.name) });
    items.push(
      apiNode.spec?.unschedulable
        ? { label: "kubectl uncordon", run: () => void kubectl.uncordon(node.name) }
        : { label: "kubectl cordon", hint: "no new pods", run: () => void kubectl.cordon(node.name) },
    );
  }
  if (apiNode && failed) {
    items.push({ label: "kubectl delete node", hint: "removes the node; its pods are garbage collected", run: () => void kubectl.deleteNode(node.name), danger: true });
  }
  if (!apiNode) items.push({ label: "This node was removed from the cluster. Use Reset to start over." });
  popover.open(anchor, node.label, items);
}
