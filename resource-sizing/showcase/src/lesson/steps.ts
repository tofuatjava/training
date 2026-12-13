/** The guided lesson: what to click, and what to watch while it happens. */

import type { V1Pod } from "@ngrok/webernetes";
import type { Kubectl } from "../app/kubectl";
import { LARGE_QUOTA, SMALL_QUOTA } from "../app/manifests";
import type { Policies } from "../cluster/admission";
import { isPodReady, isTerminating } from "../cluster/k8s";
import { podRequests, shortCpu, shortMemory } from "../cluster/quantity";
import { WORKER_NODES } from "../cluster/topology";
import {
  APPS,
  EVICTION_HARD_MEMORY_MI,
  REPORT_USAGE,
  SHOP,
  USAGE,
  WORKER_ALLOCATABLE,
  WORKER_CAPACITY,
  type AppName,
} from "../config";
import type { ClusterState } from "../ui/cluster-state";
import type { Kind } from "../ui/resources-panel";

export type Tab = "activity" | "resources";

export interface LessonContext {
  kubectl: Kubectl;
  state: ClusterState;
  policies: Policies;
  toggleTraffic: (on: boolean) => void;
  showTab: (tab: Tab) => void;
  showResources: (kind: Kind) => void;
}

export interface Action {
  label: string;
  run: (ctx: LessonContext) => Promise<void> | void;
  /** Returns why the action cannot run now, or undefined if it can. */
  blockedBy?: (ctx: LessonContext) => string | undefined;
}

export interface Step {
  title: string;
  /** Part 1, 2 or 3 of the lesson. */
  part: string;
  body: string;
  actions: Action[];
}

const PART_1 = "Part 1 · Requests, quota and the size of the cluster";
const PART_2 = "Part 2 · Not enough room on the workers";
const PART_3 = "Part 3 · The noisy neighbour";

const cpu = (value: number) => `${shortCpu(value)} CPU`;
const workers = WORKER_NODES.length;
const req = (app: AppName) => `${APPS[app].requests?.cpu ?? "–"} CPU / ${APPS[app].requests?.memory ?? "–"}`;

// ---- conditions for the buttons ----------------------------------------------

function podsOf(ctx: LessonContext, app: AppName): V1Pod[] {
  return ctx.state.appPods().filter((p) => p.metadata?.labels?.app === app && !isTerminating(p));
}

function needs(app: AppName, step: string) {
  return (ctx: LessonContext) => (ctx.state.deployment(app) ? undefined : `Deploy ${app} first (${step}).`);
}

function needsRunning(app: AppName, step: string) {
  return (ctx: LessonContext) => needs(app, step)(ctx) ?? (podsOf(ctx, app).some(isPodReady) ? undefined : `Wait until a ${app} pod runs.`);
}

const needsQuota = (ctx: LessonContext) => (ctx.policies.quota(SHOP) ? undefined : "Apply the quota first.");
const needsFrontend = needs("frontend", "step 2");
const needsSearch = needs("search", "step 3");
const needsReport = needs("report-builder", "step 7");

/** The worker with the most requested CPU: the fullest one. */
function fullestWorker(ctx: LessonContext): string {
  const requested = (node: string) => ctx.state.appPodsOn(node).reduce((sum, p) => sum + (podRequests(p).cpu ?? 0), 0);
  return [...WORKER_NODES].sort((a, b) => requested(b.name) - requested(a.name))[0].name;
}

/** The worker the report-builder runs on, if any. */
function reportNode(ctx: LessonContext): string | undefined {
  return podsOf(ctx, "report-builder").find((p) => p.spec?.nodeName)?.spec?.nodeName;
}

// ---- the steps --------------------------------------------------------------

export const STEPS: Step[] = [
  {
    part: PART_1,
    title: "1 · A small cluster",
    body: `
      <p>${workers} workers with <b>${cpu(WORKER_CAPACITY.cpu)} and ${shortMemory(WORKER_CAPACITY.memory)}</b> each. The OS and the kubelet keep a part for
      themselves, so <b>allocatable</b> is ${cpu(WORKER_ALLOCATABLE.cpu)} and ${shortMemory(WORKER_ALLOCATABLE.memory)} per worker:
      ${cpu(WORKER_ALLOCATABLE.cpu * workers)} and ${shortMemory(WORKER_ALLOCATABLE.memory * workers)} for all pods together.</p>
      <p>Every container can state two numbers per resource:</p>
      <table class="summary">
        <tr><td><b>requests</b></td><td>What the container is <i>guaranteed</i>. The scheduler reserves it on a node; the sum of the requests on a node never exceeds allocatable.</td></tr>
        <tr><td><b>limits</b></td><td>The <i>maximum</i>. Above its CPU limit a container is slowed down (throttled); above its memory limit it is killed (OOMKilled).</td></tr>
      </table>
      <p>CPU is counted in millicores: <code>250m</code> = a quarter CPU, <code>1</code> = one CPU. Memory in bytes: <code>256Mi</code>, <code>1Gi</code>.</p>
      <p>The <b>QoS class</b> follows from these numbers: <b>Guaranteed</b> (requests = limits), <b>Burstable</b> (requests &lt; limits, or only some set),
      <b>BestEffort</b> (nothing set). It decides who has to go first when a node runs out of memory.</p>
      <p>In the diagram each worker shows two bars: the coloured <b>requested</b> part (what the scheduler sees) and a black line for what is <b>really used</b>.</p>`,
    actions: [
      { label: "kubectl describe node worker-1", run: (ctx) => ctx.kubectl.describeNode(WORKER_NODES[0].name) },
      { label: "kubectl get nodes", run: (ctx) => ctx.showResources("nodes") },
    ],
  },
  {
    part: PART_1,
    title: "2 · A budget for the team: ResourceQuota",
    body: `
      <p>Several teams share the cluster. Each team gets a namespace with a <b>ResourceQuota</b>: the most it may request in total.
      The shop team asked for ${cpu(Number(SMALL_QUOTA["requests.cpu"]) * 1000)}:</p>
      <p class="path">requests.cpu ${SMALL_QUOTA["requests.cpu"]} · requests.memory ${SMALL_QUOTA["requests.memory"]} · limits.cpu ${SMALL_QUOTA["limits.cpu"]} · limits.memory ${SMALL_QUOTA["limits.memory"]} · pods ${SMALL_QUOTA.pods}</p>
      <p>Then deploy the frontend. Its manifest has <b>no resources section</b>. Watch the Deployment table under the diagram:
      the ReplicaSet cannot create a single pod. A quota on <code>requests.cpu</code> means: every container must state one
      (<i>must specify requests.cpu</i>).</p>
      <p>The fix is a <b>LimitRange</b>: it gives every container without its own values the defaults
      <code>requests 100m / 128Mi</code>, <code>limits 500m / 512Mi</code>. The pods appear, Burstable, with the annotation
      <code>kubernetes.io/limit-ranger</code>.</p>
      <p>Note: the <i>Deployment</i> still has no resources. Only the <i>pods</i> got them, at admission.</p>`,
    actions: [
      { label: "kubectl apply -f quota.yaml (3 CPU)", run: (ctx) => ctx.kubectl.applyQuota(SMALL_QUOTA) },
      {
        label: "kubectl apply -f frontend.yaml",
        run: async (ctx) => {
          ctx.showTab("activity");
          await ctx.kubectl.deploy("frontend");
        },
        blockedBy: (ctx) => needsQuota(ctx) ?? (ctx.state.deployment("frontend") ? "Already deployed." : undefined),
      },
      { label: "kubectl apply -f limitrange.yaml", run: (ctx) => ctx.kubectl.applyLimitRange(), blockedBy: needsFrontend },
      {
        label: "kubectl describe pod frontend-…",
        run: async (ctx) => {
          const pod = podsOf(ctx, "frontend")[0];
          if (pod) await ctx.kubectl.describePod(pod);
        },
        blockedBy: needsRunning("frontend", "step 2"),
      },
    ],
  },
  {
    part: PART_1,
    title: "3 · Fill the budget",
    body: `
      <p>Now the other services, each with requests in its manifest:</p>
      <table class="summary">
        <tr><td><b>catalog</b> × ${APPS.catalog.replicas}</td><td>requests ${req("catalog")}</td></tr>
        <tr><td><b>search</b> × ${APPS.search.replicas}</td><td>requests ${req("search")}: sized "to be on the safe side"</td></tr>
        <tr><td><b>cart</b> × ${APPS.cart.replicas}</td><td>requests ${req("cart")}</td></tr>
      </table>
      <p>Watch the <b>quota bars</b> under the diagram. After search, <code>requests.cpu</code> is at 2.8 of 3. The cart's first pod
      would need 0.25 more: the API server <b>rejects</b> it (<i>exceeded quota</i>). The pod is never created, so it is not
      Pending either: the cart Deployment just stays at <b>0/2</b>. Only the ReplicaSet's events tell you why.</p>
      <p>And the cluster? Look at the cluster bars: it has room for much more. The <b>quota is too small</b> for what the team wants to run.</p>`,
    actions: [
      { label: "kubectl apply -f catalog.yaml", run: (ctx) => ctx.kubectl.deploy("catalog"), blockedBy: (ctx) => needsFrontend(ctx) ?? (ctx.state.deployment("catalog") ? "Already deployed." : undefined) },
      { label: "kubectl apply -f search.yaml", run: (ctx) => ctx.kubectl.deploy("search"), blockedBy: (ctx) => needs("catalog", "above")(ctx) ?? (ctx.state.deployment("search") ? "Already deployed." : undefined) },
      {
        label: "kubectl apply -f cart.yaml",
        run: async (ctx) => {
          ctx.showTab("activity");
          await ctx.kubectl.deploy("cart");
        },
        blockedBy: (ctx) => needsSearch(ctx) ?? (ctx.state.deployment("cart") ? "Already deployed." : undefined),
      },
      { label: "kubectl describe resourcequota", run: (ctx) => ctx.kubectl.describeQuota(), blockedBy: needsQuota },
    ],
  },
  {
    part: PART_1,
    title: "4 · Quota too small, quota too large",
    body: `
      <p>The team complains and gets a much bigger quota: <b>${cpu(Number(LARGE_QUOTA["requests.cpu"]) * 1000)}</b> and ${LARGE_QUOTA["requests.memory"]}.
      The cart pods are created at once.</p>
      <p>But the whole cluster only has ${cpu(WORKER_ALLOCATABLE.cpu * workers)}. A quota larger than the cluster protects nothing:
      now the <b>cluster</b> is the limit. Scale search to 4: the API server accepts the pods (the quota has room), but the scheduler
      finds no node with 1 free CPU: <b>Pending</b>, <i>3 Insufficient cpu</i>.</p>
      <p>Look closely: all workers together still have more than 1 CPU free, just not on <i>one</i> node. A pod cannot be split.</p>
      <table class="summary">
        <tr><td>quota too small</td><td>pods are rejected although the cluster has room</td></tr>
        <tr><td>quota too large</td><td>pods are accepted but stay Pending; if all teams' quotas together exceed the cluster, one team can take the room the others count on</td></tr>
      </table>
      <p>Scale search back to 2 before you go on.</p>`,
    actions: [
      { label: "kubectl apply -f quota.yaml (10 CPU)", run: (ctx) => ctx.kubectl.applyQuota(LARGE_QUOTA), blockedBy: needsQuota },
      {
        label: "kubectl scale deployment search --replicas=4",
        run: async (ctx) => {
          ctx.showTab("activity");
          await ctx.kubectl.scale("search", 4);
        },
        blockedBy: needsSearch,
      },
      { label: "kubectl describe node <fullest worker>", run: (ctx) => ctx.kubectl.describeNode(fullestWorker(ctx)), blockedBy: needsSearch },
      { label: "kubectl scale deployment search --replicas=2", run: (ctx) => ctx.kubectl.scale("search", 2), blockedBy: needsSearch },
    ],
  },
  {
    part: PART_2,
    title: "5 · A new service does not fit",
    body: `
      <p>A new service, <b>recommendation</b>, needs <b>${req("recommendation")}</b>. It is accepted by the quota, but no worker
      has ${APPS.recommendation.requests?.cpu} CPU free: <b>Pending</b>.</p>
      <p>Is the cluster really full? Ask what the pods <i>use</i>: <code>kubectl top pods</code>. The search pods request
      <b>1 CPU and 1.5Gi each</b>, but use about <b>${USAGE.search.cpuIdle}m and ${USAGE.search.memory}Mi</b>. The cluster is full of
      <i>reservations</i>, not of work.</p>
      <p>The scheduler never looks at real usage: only requests count. An oversized request blocks the room as if it were used.</p>`,
    actions: [
      {
        label: "kubectl apply -f recommendation.yaml",
        run: async (ctx) => {
          ctx.showTab("activity");
          await ctx.kubectl.deploy("recommendation");
        },
        blockedBy: (ctx) => needsSearch(ctx) ?? (ctx.state.deployment("recommendation") ? "Already deployed." : undefined),
      },
      { label: "kubectl top pods -A", run: (ctx) => ctx.kubectl.topPods(), blockedBy: needsFrontend },
      { label: "kubectl top nodes", run: (ctx) => ctx.kubectl.topNodes() },
    ],
  },
  {
    part: PART_2,
    title: "6 · Right-size the requests",
    body: `
      <p>Set the requests of search to what it uses, with some headroom: <code>requests 250m / 768Mi</code>,
      <code>limits 500m / 1Gi</code>. <code>kubectl set resources</code> changes the pod template, so the Deployment
      <b>rolls out new pods</b> (one at a time) and deletes the old ones.</p>
      <p>Each old search pod that goes away frees 0.75 CPU on its node. As soon as one worker has 1.2 CPU free, the scheduler
      places the waiting <b>recommendation</b> pod there: no new hardware needed.</p>
      <p>The cart is oversized too (requests 250m, uses ${USAGE.cart.cpuIdle}m). Right-size it as well and compare the cluster bars.</p>
      <h4>How to size requests</h4>
      <ul>
        <li>Measure first: <code>kubectl top</code>, or better the usage over days in your monitoring (e.g. the 90th percentile).</li>
        <li>Requests ≈ normal usage plus headroom. Too high wastes the cluster; too low makes the pod a victim (part 3).</li>
        <li>The VerticalPodAutoscaler can suggest (or set) requests from the measured usage.</li>
      </ul>`,
    actions: [
      {
        label: "kubectl set resources deployment search --requests=cpu=250m,memory=768Mi --limits=cpu=500m,memory=1Gi",
        run: async (ctx) => {
          ctx.showResources("pods");
          await ctx.kubectl.setResources("search", { cpu: "250m", memory: "768Mi" }, { cpu: "500m", memory: "1Gi" });
        },
        blockedBy: needsSearch,
      },
      {
        label: "kubectl set resources deployment cart --requests=cpu=100m,memory=192Mi",
        run: (ctx) => ctx.kubectl.setResources("cart", { cpu: "100m", memory: "192Mi" }),
        blockedBy: needs("cart", "step 3"),
      },
      { label: "kubectl top pods -A", run: (ctx) => ctx.kubectl.topPods(), blockedBy: needsFrontend },
    ],
  },
  {
    part: PART_3,
    title: "7 · Noisy neighbour: CPU",
    body: `
      <p>Start the user traffic: frontend and catalog now need more CPU. The frontend needs about <b>${USAGE.frontend.cpuLoad}m</b> under load,
      but its request is the LimitRange default, <b>100m</b>. That works, as long as nobody else on the node needs the spare CPU.</p>
      <p>Then another team deploys the <b>report-builder</b> in the namespace <code>analytics</code> (no quota, no LimitRange):
      requests ${req("report-builder")}, <b>no limits</b>. While idle it is harmless. Start a report (<code>REPORT_MODE=busy</code>):
      it wants <b>${cpu(REPORT_USAGE.busy.cpu)}</b> and takes every free CPU cycle of its node.</p>
      <p>Watch the frontend pod <b>on the same worker</b>: its response time goes up, the pod is marked <span class="flag bad">CPU starved</span>.
      The other frontend pods are fine. Under contention the kernel shares the CPU in proportion to the <b>requests</b>:
      the report-builder requests 10 times as much as the frontend, so it gets 10 times as much.</p>
      <p>Nobody did anything wrong by the rules, and yet the shop is slower: the <b>noisy neighbour</b>.</p>`,
    actions: [
      { label: "▶ Start traffic", run: (ctx) => ctx.toggleTraffic(true), blockedBy: needsFrontend },
      {
        label: "kubectl apply -f report-builder.yaml",
        run: (ctx) => ctx.kubectl.deploy("report-builder"),
        blockedBy: (ctx) => needsFrontend(ctx) ?? (ctx.state.deployment("report-builder") ? "Already deployed." : undefined),
      },
      {
        label: "kubectl set env deployment report-builder REPORT_MODE=busy",
        run: async (ctx) => {
          ctx.toggleTraffic(true);
          await ctx.kubectl.setEnv("report-builder", "REPORT_MODE", "busy");
        },
        blockedBy: needsReport,
      },
      {
        label: "kubectl describe node <report-builder's node>",
        run: async (ctx) => {
          const node = reportNode(ctx);
          if (node) await ctx.kubectl.describeNode(node);
        },
        blockedBy: (ctx) => needsReport(ctx) ?? (reportNode(ctx) ? undefined : "The report-builder is not running yet."),
      },
    ],
  },
  {
    part: PART_3,
    title: "8 · Limits against the noisy neighbour",
    body: `
      <p>Give the report-builder a CPU limit. First a <b>too high</b> one, as often seen: <code>limits.cpu: 4</code>.
      The node only has ${cpu(WORKER_ALLOCATABLE.cpu)} to give: a limit above that is no limit at all. Nothing changes.</p>
      <p>Then a limit that fits: <code>limits.cpu: 1</code> (= its request). Now the report-builder is <span class="flag warn">throttled</span>
      at 1 CPU; the frontend gets its CPU back and is fast again. The report takes longer: that is the price, paid by the one who causes the load.</p>
      <p>The other way to protect a pod: <b>request what you need</b>. Remove the limit again and give the frontend <code>requests.cpu: 400m</code>.
      Under contention it now gets its share, whatever the neighbour does.</p>
      <table class="summary">
        <tr><td>CPU request</td><td>your share when the node is busy. Too low: you lose against neighbours.</td></tr>
        <tr><td>CPU limit</td><td>caps one container. Not set or too high: it can take all spare CPU. Too low: it is throttled although the node is idle.</td></tr>
      </table>`,
    actions: [
      {
        label: "kubectl set resources deployment report-builder --limits=cpu=4",
        run: (ctx) => ctx.kubectl.setResources("report-builder", undefined, { cpu: "4" }),
        blockedBy: needsReport,
      },
      {
        label: "kubectl set resources deployment report-builder --limits=cpu=1",
        run: (ctx) => ctx.kubectl.setResources("report-builder", undefined, { cpu: "1" }),
        blockedBy: needsReport,
      },
      {
        label: "Remove the limit, give the frontend requests.cpu=400m",
        run: async (ctx) => {
          await ctx.kubectl.setResources("report-builder", undefined, { cpu: "0" });
          await ctx.kubectl.setResources("frontend", { cpu: "400m" });
        },
        blockedBy: needsReport,
      },
    ],
  },
  {
    part: PART_3,
    title: "9 · Noisy neighbour: memory",
    body: `
      <p>Memory is different: it cannot be taken back from a process. Start a report with a <b>memory leak</b>
      (<code>REPORT_MODE=leak</code>): the report-builder grows by ${REPORT_USAGE.leak.leakMiPerSecond}Mi per second, and it has <b>no memory limit</b>.</p>
      <ol>
        <li>Its node's RAM line runs towards the red mark: the kubelet's eviction threshold (<i>memory.available &lt; ${EVICTION_HARD_MEMORY_MI}Mi</i>).</li>
        <li>The node reports <b>MemoryPressure</b> and gets a taint: no new pods may go there.</li>
        <li>The kubelet <b>evicts</b> the pod that uses the most above its request: here the report-builder.
            Pods that use more than they request are next in line, so right-sized requests protect you here too.
            Its replacement waits until the node is calm again, comes back … and starts leaking again.</li>
      </ol>
      <p>Now set a <b>memory limit</b> of 1Gi. The leak hits the limit, the kernel kills <i>only this container</i>:
      <b>OOMKilled</b>, exit code 137. The kubelet restarts it with growing delays: <b>CrashLoopBackOff</b>. Its neighbours never notice.</p>
      <p>Finally stop the report.</p>`,
    actions: [
      {
        label: "kubectl set env deployment report-builder REPORT_MODE=leak",
        run: async (ctx) => {
          ctx.showTab("activity");
          await ctx.kubectl.setEnv("report-builder", "REPORT_MODE", "leak");
        },
        blockedBy: needsReport,
      },
      {
        label: "kubectl set resources deployment report-builder --limits=memory=1Gi",
        run: (ctx) => ctx.kubectl.setResources("report-builder", undefined, { memory: "1Gi" }),
        blockedBy: needsReport,
      },
      {
        label: "kubectl describe pod report-builder-…",
        run: async (ctx) => {
          const pod = podsOf(ctx, "report-builder")[0];
          if (pod) await ctx.kubectl.describePod(pod);
        },
        blockedBy: (ctx) => needsReport(ctx) ?? (podsOf(ctx, "report-builder").length ? undefined : "No report-builder pod."),
      },
      { label: "kubectl set env deployment report-builder REPORT_MODE=idle", run: (ctx) => ctx.kubectl.setEnv("report-builder", "REPORT_MODE", "idle"), blockedBy: needsReport },
    ],
  },
  {
    part: "Summary",
    title: "10 · Sizing rules",
    body: `
      <table class="summary">
        <tr><td><b>requests</b></td><td>Set them always, from measured usage plus headroom. They decide where pods go, how much the quota counts, and your share under contention.</td></tr>
        <tr><td><b>memory limit</b></td><td>Set it always, close to the request (often equal). It contains leaks to one container.</td></tr>
        <tr><td><b>CPU limit</b></td><td>Set it where one workload could starve others (batch jobs, other teams). For latency-critical services many teams set no CPU limit but a correct request.</td></tr>
        <tr><td><b>LimitRange</b></td><td>Defaults per namespace, so no container runs without requests and limits.</td></tr>
        <tr><td><b>ResourceQuota</b></td><td>A budget per team. All quotas together should fit the cluster; check the usage regularly.</td></tr>
        <tr><td><b>QoS</b></td><td>Guaranteed &gt; Burstable &gt; BestEffort when memory gets short. Critical pods: Guaranteed.</td></tr>
      </table>
      <h4>Who stops what?</h4>
      <table class="summary">
        <tr><td>quota exceeded</td><td><b>API server</b> (admission) rejects the pod</td></tr>
        <tr><td>no node has room for the requests</td><td><b>scheduler</b> leaves the pod Pending</td></tr>
        <tr><td>container above its CPU limit</td><td><b>kernel</b> throttles it</td></tr>
        <tr><td>container above its memory limit</td><td><b>kernel</b> kills it (OOMKilled), the <b>kubelet</b> restarts it</td></tr>
        <tr><td>node out of memory</td><td><b>kubelet</b> evicts pods</td></tr>
      </table>`,
    actions: [
      { label: "kubectl describe resourcequota", run: (ctx) => ctx.kubectl.describeQuota(), blockedBy: needsQuota },
      { label: "kubectl top pods -A", run: (ctx) => ctx.kubectl.topPods(), blockedBy: needsFrontend },
    ],
  },
];
