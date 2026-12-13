/** The guided lesson: what to click, and what to watch while it happens. */

import type { V1Pod } from "@ngrok/webernetes";
import type { Kubectl } from "../app/kubectl";
import { TIERS, TIER_NAMES, TIMINGS, type Tier } from "../config";
import { isNodeReady, isPodReady, isTerminating } from "../cluster/k8s";
import { WORKER_NODES } from "../cluster/topology";
import type { ClusterState } from "../ui/cluster-state";

export type Tab = "activity" | "etcd" | "resources";

export interface LessonContext {
  kubectl: Kubectl;
  state: ClusterState;
  toggleTraffic: (on: boolean) => void;
  showTab: (tab: Tab) => void;
  showResources: (kind: "pods" | "deployments" | "replicasets" | "endpointslices" | "nodes" | "system") => void;
}

export interface Action {
  label: string;
  run: (ctx: LessonContext) => Promise<void> | void;
  /** Returns why the action cannot run now, or undefined if it can. */
  blockedBy?: (ctx: LessonContext) => string | undefined;
}

export interface Step {
  title: string;
  body: string;
  actions: Action[];
}

const seconds = (ms: number) => `${ms / 1000} s`;

// ---- targets for the actions ----------------------------------------------

function podsOf(ctx: LessonContext, tier: Tier): V1Pod[] {
  return ctx.state.appPods().filter((p) => p.metadata?.labels?.app === tier && !isTerminating(p));
}

function readyPod(ctx: LessonContext, tier: Tier): V1Pod | undefined {
  return podsOf(ctx, tier).find(isPodReady);
}

function healthyWorkers(ctx: LessonContext): string[] {
  return WORKER_NODES.map((n) => n.name).filter((name) => {
    const node = ctx.state.node(name);
    return node && isNodeReady(node) && !ctx.kubectl.isNodeFailed(name);
  });
}

/** The healthy worker with the most application pods. */
function busiestWorker(ctx: LessonContext): string | undefined {
  const pods = TIER_NAMES.flatMap((tier) => podsOf(ctx, tier));
  const count = (node: string) => pods.filter((p) => p.spec?.nodeName === node).length;
  return healthyWorkers(ctx).sort((a, b) => count(b) - count(a))[0];
}

function failedNodes(ctx: LessonContext): string[] {
  return WORKER_NODES.map((n) => n.name).filter((name) => ctx.kubectl.isNodeFailed(name) && ctx.state.node(name));
}

const DEPLOYED_IN: Record<Tier, string> = { db: "step 2", backend: "step 3", frontend: "step 3" };

function needs(tier: Tier) {
  return (ctx: LessonContext) => (ctx.state.deployment(tier) ? undefined : `Deploy the ${tier} first (${DEPLOYED_IN[tier]}).`);
}

const needsDatabase = needs("db");
const needsBackend = needs("backend");
const needsFrontend = needs("frontend");

function needsReadyPod(tier: Tier) {
  return (ctx: LessonContext) => needs(tier)(ctx) ?? (readyPod(ctx, tier) ? undefined : `No ready ${tier} pod.`);
}

async function scaleAllToDefault(ctx: LessonContext): Promise<void> {
  for (const tier of TIER_NAMES) await ctx.kubectl.scale(tier, TIERS[tier].replicas);
}

// ---- the steps --------------------------------------------------------------

export const STEPS: Step[] = [
  {
    title: "1 · The cluster",
    body: `
      <p>Six machines: three <b>control-plane</b> nodes (masters) and three <b>workers</b>.</p>
      <ul>
        <li><b>kube-apiserver</b> is the front door. Every component talks <i>only</i> to the API server, never to each other.</li>
        <li><b>etcd</b> stores the whole state of the cluster. Three members: a write counts once 2 of 3 have it.</li>
        <li><b>kube-scheduler</b> and <b>kube-controller-manager</b> run on every master, but only one is active (leader), the others wait (standby).</li>
        <li>Each worker runs a <b>kubelet</b> (starts pods, sends a heartbeat ♥), <b>kube-proxy</b> (makes Services work) and a container runtime.</li>
        <li>The masters carry the taint <code>control-plane:NoSchedule</code>: no application pods there.</li>
      </ul>
      <p><b>Click any box</b> in the diagram to see what it does. Watch the hearts: each kubelet reports every ${seconds(TIMINGS.heartbeatIntervalMs)}.</p>`,
    actions: [
      { label: "Show nodes (kubectl get nodes)", run: (ctx) => ctx.showResources("nodes") },
      { label: "Show kube-system pods", run: (ctx) => ctx.showResources("system") },
      { label: "Open etcd", run: (ctx) => ctx.showTab("etcd") },
    ],
  },
  {
    title: "2 · Deploy the database",
    body: `
      <p>The shop has three tiers: <b>frontend</b> → <b>backend</b> → <b>db</b>. We start at the bottom.</p>
      <p><code>kubectl apply</code> sends a <b>Deployment</b> and a <b>Service</b> to the API server. That is all kubectl does.
      Everything after that is done by components that <b>watch</b> the API server:</p>
      <ol>
        <li><b>API server</b> stores the Deployment in <b>etcd</b> (dots: kubectl → API server → etcd → followers).</li>
        <li><b>deployment-controller</b> sees it and creates a <b>ReplicaSet</b>.</li>
        <li><b>replicaset-controller</b> creates a <b>Pod</b>, without a node.</li>
        <li><b>kube-scheduler</b> filters (masters are tainted) and scores the workers, then binds the pod to a node.</li>
        <li>The <b>kubelet</b> of that node starts the container and runs the readiness probe.</li>
        <li><b>endpointslice-controller</b> adds the ready pod to the Service <code>db</code>.</li>
      </ol>
      <p>Follow it in the <b>Activity</b> tab: each line names the component that acted.</p>`,
    actions: [
      {
        label: "kubectl apply -f db.yaml",
        run: async (ctx) => {
          ctx.showTab("activity");
          await ctx.kubectl.deploy("db");
        },
      },
    ],
  },
  {
    title: "3 · Deploy backend and frontend",
    body: `
      <p>The same happens for the other two tiers. Each one finds the next through a <b>Service name</b>, resolved by CoreDNS:</p>
      <table class="summary">
        <tr><td><b>frontend</b> · ${TIERS.frontend.replicas} pods</td><td>Service type <b>NodePort</b>: port 30080 on <i>every</i> worker. Calls <code>backend.shop.svc.cluster.local</code></td></tr>
        <tr><td><b>backend</b> · ${TIERS.backend.replicas} pods</td><td>Service type <b>ClusterIP</b>: only reachable inside the cluster. Calls <code>db.shop.svc.cluster.local</code></td></tr>
        <tr><td><b>db</b> · ${TIERS.db.replicas} pod</td><td>Service type <b>ClusterIP</b></td></tr>
      </table>
      <p>Watch the <b>scheduler</b>: it spreads the pods over the workers, because the node with the fewest pods wins the score.
      Its events in the Activity tab show the filter and the scores.</p>`,
    actions: [
      {
        label: "kubectl apply -f backend.yaml",
        run: async (ctx) => {
          ctx.showTab("activity");
          await ctx.kubectl.deploy("backend");
        },
        blockedBy: needsDatabase,
      },
      {
        label: "kubectl apply -f frontend.yaml",
        run: async (ctx) => {
          ctx.showTab("activity");
          await ctx.kubectl.deploy("frontend");
        },
        blockedBy: needsBackend,
      },
      { label: "Show ReplicaSets", run: (ctx) => ctx.showResources("replicasets"), blockedBy: needsFrontend },
    ],
  },
  {
    title: "4 · Send traffic",
    body: `
      <p>Start the user traffic. Each request travels:</p>
      <p class="path">users → <b>NodePort</b> on a worker → kube-proxy → a <b>frontend pod</b>
      → Service <code>backend</code> → a <b>backend pod</b> → Service <code>db</code> → a <b>db pod</b></p>
      <ul>
        <li>Each hop can go to <i>any</i> node: a Service does not care where its pods run. The red dots show the real path.</li>
        <li>Below the diagram: the requests per pod of each tier, and the path of the last responses.</li>
        <li>The <b>EndpointSlice</b> of each Service is the list of ready pods that kube-proxy uses. Have a look.</li>
      </ul>`,
    actions: [
      { label: "▶ Start traffic", run: (ctx) => ctx.toggleTraffic(true), blockedBy: needsFrontend },
      { label: "Show EndpointSlices", run: (ctx) => ctx.showResources("endpointslices"), blockedBy: needsFrontend },
    ],
  },
  {
    title: "5 · Scaling",
    body: `
      <p>Change one number in a Deployment: <code>replicas</code>. You describe the <b>desired state</b>;
      the controllers make the <b>actual state</b> match it. Every tier scales on its own.</p>
      <ul>
        <li>Scale up: the ReplicaSet creates pods, the scheduler spreads them, kubelets start them,
            the EndpointSlice grows and traffic reaches the new pods (watch the bars).</li>
        <li>Scale down: the ReplicaSet deletes pods. Each pod leaves the EndpointSlice and its container gets <code>SIGTERM</code>.
            The app keeps answering for 3 s before it exits (<b>graceful shutdown</b>), so no request fails.</li>
        <li><b>frontend</b> and <b>backend</b> are <i>stateless</i>: a new pod is ready at once.
            A new <b>db</b> replica first copies the data of a running one (${seconds(TIMINGS.databaseSyncMs)}).
            Until then its <b>readiness probe</b> fails, so it gets no traffic.</li>
      </ul>
      <p>This is the <b>reconciliation loop</b> every controller runs: observe → compare → act → repeat.</p>`,
    actions: [
      { label: "Scale frontend to 6", run: (ctx) => ctx.kubectl.scale("frontend", 6), blockedBy: needsFrontend },
      { label: "Scale backend to 4", run: (ctx) => ctx.kubectl.scale("backend", 4), blockedBy: needsBackend },
      { label: "Scale db to 3", run: (ctx) => ctx.kubectl.scale("db", 3), blockedBy: needsDatabase },
      {
        label: `Back to ${TIER_NAMES.map((tier) => TIERS[tier].replicas).join(" / ")}`,
        run: scaleAllToDefault,
        blockedBy: needsFrontend,
      },
    ],
  },
  {
    title: "6 · Self-healing: a pod disappears",
    body: `
      <p>Delete a frontend pod, as if someone deleted it by mistake.</p>
      <p>The <b>replicaset-controller</b> notices: one pod less than wanted. It creates a <b>new pod</b> with a <b>new name</b>,
      and the scheduler finds a node for it. The old pod is gone for good.</p>
      <p>Who healed? The <b>controller-manager</b>, through the API server. <i>Tip:</i> click any pod in the diagram for more actions.</p>`,
    actions: [
      {
        label: "kubectl delete pod frontend-…",
        run: async (ctx) => {
          const pod = readyPod(ctx, "frontend");
          if (pod) await ctx.kubectl.deletePod(pod.metadata?.name ?? "");
        },
        blockedBy: needsReadyPod("frontend"),
      },
    ],
  },
  {
    title: "7 · Self-healing: a container hangs",
    body: `
      <p>Now the container keeps running, but stops working: we delete the file its probes check
      (<code>/livez</code> and <code>/readyz</code> then answer 500).</p>
      <ol>
        <li>The <b>readiness probe</b> fails (once is enough here, <code>failureThreshold: 1</code>): the pod leaves the EndpointSlice, no more traffic.</li>
        <li>The <b>liveness probe</b> fails twice: the <b>kubelet</b> kills the container and starts a new one.</li>
      </ol>
      <p>Same pod, same name, same node. <b>RESTARTS</b> goes up (↻1). No scheduler, no controller:
      the kubelet heals containers on its own. Switch on <i>probes</i> in the header to see the kubelet's checks.</p>`,
    actions: [
      {
        label: "kubectl exec backend-… -- rm /tmp/healthy",
        run: async (ctx) => {
          const pod = readyPod(ctx, "backend");
          if (pod) await ctx.kubectl.breakContainer(pod.metadata?.name ?? "");
        },
        blockedBy: needsReadyPod("backend"),
      },
    ],
  },
  {
    title: "8 · Self-healing: a worker fails",
    body: `
      <p>Pull the power cable of a worker. Nobody tells Kubernetes; it has to notice by itself:</p>
      <ol>
        <li>The node's <b>heartbeat stops</b> (♥ age grows). Kubernetes still shows it Ready.
            Requests to its pods fail (red dots).</li>
        <li>After ${seconds(TIMINGS.nodeMonitorGracePeriodMs)} without heartbeat (default 40 s), the <b>node-lifecycle-controller</b>
            marks the node <b>NotReady</b>, taints it <code>unreachable</code> and its pods NotReady.
            They leave the EndpointSlices: <b>traffic recovers</b>.</li>
        <li>After ${seconds(TIMINGS.podEvictionTimeoutMs)} more (default 5 min), it <b>evicts</b> the pods.
            The ReplicaSets create replacements, the scheduler puts them on the healthy workers (the dead one is filtered out).</li>
        <li>The old pods stay <b>Terminating</b>: no kubelet is left to confirm they are gone.</li>
      </ol>
      <p>If the only db pod was on that worker, the orders start again at #1: see step 11.</p>
      <p>When the node is gone for good, remove it: <code>kubectl delete node</code>. The pod garbage collector then deletes the stuck pods.</p>
      <p><i>Webernetes cannot restart a powered-off node. Use “Reset” to start over.</i></p>`,
    actions: [
      {
        label: "⚡ Power off the busiest worker",
        run: async (ctx) => {
          const node = busiestWorker(ctx);
          if (!node) return;
          ctx.toggleTraffic(true);
          ctx.showResources("nodes");
          await ctx.kubectl.powerOff(node);
        },
        blockedBy: (ctx) =>
          needsFrontend(ctx) ?? (healthyWorkers(ctx).length > 1 ? undefined : "Keep at least one healthy worker."),
      },
      {
        label: "kubectl delete node <failed node>",
        run: async (ctx) => {
          for (const node of failedNodes(ctx)) await ctx.kubectl.deleteNode(node);
        },
        blockedBy: (ctx) => (failedNodes(ctx).length ? undefined : "No powered-off node to remove."),
      },
    ],
  },
  {
    title: "9 · Maintenance: drain a node",
    body: `
      <p>Planned work on a worker (updates, new hardware). <code>kubectl drain</code>:</p>
      <ol>
        <li><b>cordons</b> the node (<code>spec.unschedulable</code>): the scheduler filters it out from now on,</li>
        <li><b>evicts</b> its pods: their ReplicaSets create replacements on the other workers.</li>
      </ol>
      <p>Unlike a failure, nothing is lost: the pods are moved before the node goes away.
      <code>kubectl uncordon</code> makes the node schedulable again. Existing pods do <i>not</i> move back by themselves.</p>`,
    actions: [
      {
        label: "kubectl drain <busiest worker>",
        run: async (ctx) => {
          const node = busiestWorker(ctx);
          if (node) await ctx.kubectl.drain(node);
        },
        blockedBy: (ctx) => needsFrontend(ctx) ?? (healthyWorkers(ctx).length > 1 ? undefined : "Keep at least one healthy worker."),
      },
      {
        label: "kubectl uncordon (all workers)",
        run: async (ctx) => {
          for (const node of WORKER_NODES) {
            if (ctx.state.node(node.name)?.spec?.unschedulable) await ctx.kubectl.uncordon(node.name);
          }
        },
      },
    ],
  },
  {
    title: "10 · Rolling update",
    body: `
      <p>Change the image of the frontend to <code>shop/frontend:2.0</code>. The <b>deployment-controller</b> creates a
      <b>second ReplicaSet</b> and shifts the pods over, one at a time (<code>maxSurge: 1, maxUnavailable: 0</code>):</p>
      <p class="path">new pod ready → old pod deleted → next …</p>
      <p>Keep the traffic running: responses switch from <span class="version v1">v1</span> to <span class="version v2">v2</span>
      without a single failed request. The backend and the db are not touched: each tier is updated on its own.
      The old ReplicaSet stays (scaled to 0) for a rollback.</p>`,
    actions: [
      {
        label: "kubectl set image … shop/frontend:2.0",
        run: async (ctx) => {
          ctx.toggleTraffic(true);
          ctx.showResources("replicasets");
          await ctx.kubectl.setFrontendImage(2);
        },
        blockedBy: needsFrontend,
      },
      { label: "Back to shop/frontend:1.0", run: (ctx) => ctx.kubectl.setFrontendImage(1), blockedBy: needsFrontend },
    ],
  },
  {
    title: "11 · The database forgets",
    body: `
      <p>Self-healing replaces <i>containers</i>, not <i>data</i>. The db keeps its orders in memory, without a volume.
      Watch the <b>order numbers</b>:</p>
      <ol>
        <li>Scale the db to 3. Every write is copied to all replicas.</li>
        <li>Delete <b>one</b> db pod: the order numbers go on. The new replica copies the data from a running one.</li>
        <li>Delete <b>all</b> db pods at once: nobody is left to copy from. The new pods start again at <b>order #1</b>.</li>
      </ol>
      <p>Replicas protect against losing <i>a pod</i>, not against losing <i>all of them</i>. With a
      <b>PersistentVolumeClaim</b> the data would survive on disk (see training step 5, <i>python-server-storage</i>).</p>
      <h4>Summary: who heals what?</h4>
      <table class="summary">
        <tr><td>container hangs/crashes</td><td><b>kubelet</b> restarts it (probes)</td></tr>
        <tr><td>pod deleted</td><td><b>replicaset-controller</b> creates a new one</td></tr>
        <tr><td>node fails</td><td><b>node-lifecycle-controller</b> evicts, <b>scheduler</b> places elsewhere</td></tr>
        <tr><td>data lost</td><td>nobody: use replicas <i>and</i> a <b>volume</b></td></tr>
      </table>`,
    actions: [
      {
        label: "Scale db to 3",
        run: async (ctx) => {
          ctx.toggleTraffic(true);
          await ctx.kubectl.scale("db", 3);
        },
        blockedBy: needsDatabase,
      },
      {
        label: "kubectl delete pod db-… (one replica)",
        run: async (ctx) => {
          const pod = readyPod(ctx, "db");
          ctx.toggleTraffic(true);
          if (pod) await ctx.kubectl.deletePod(pod.metadata?.name ?? "");
        },
        blockedBy: needsReadyPod("db"),
      },
      {
        label: "kubectl delete pods -l app=db (all replicas)",
        run: async (ctx) => {
          ctx.toggleTraffic(true);
          await ctx.kubectl.deleteAllPods("db");
        },
        blockedBy: needsReadyPod("db"),
      },
    ],
  },
];
