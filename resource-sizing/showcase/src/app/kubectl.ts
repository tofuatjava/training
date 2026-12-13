/**
 * Everything a student would do with kubectl in this lesson. Each action
 * logs the equivalent command, then calls the API server like kubectl would,
 * and prints what kubectl would print.
 */

import type { Cluster, V1Container, V1Pod } from "@ngrok/webernetes";
import { APPS, SHOP, SYSTEM_MEMORY_MI, WORKER_ALLOCATABLE, type AppName, type ResourceText } from "../config";
import { QUOTA_RESOURCES, formatQuota, quotaUsed, type Policies, type QuotaResource } from "../cluster/admission";
import { MERGE_PATCH, allocatable, errorText, isSystemPod, isTerminal, taintsOf } from "../cluster/k8s";
import { formatCpu, formatMemory, podLimits, podRequests, qosClass } from "../cluster/quantity";
import { WORKER_NODES, nodeLabel } from "../cluster/topology";
import { usage } from "../images/usage";
import { appManifests, limitRange, namespace, resourceQuota } from "./manifests";

export type ConsoleLine = { kind: "command" | "output" | "error" | "comment"; text: string };
export type ConsoleWriter = (line: ConsoleLine) => void;

export class Kubectl {
  constructor(
    private readonly cluster: Cluster,
    private readonly policies: Policies,
    private readonly write: ConsoleWriter,
  ) {}

  // ---- apply ---------------------------------------------------------------

  async applyQuota(hard: Record<QuotaResource, string>): Promise<void> {
    const values = QUOTA_RESOURCES.map((r) => `${r}=${hard[r]}`).join(", ");
    await this.run(`kubectl apply -f quota.yaml        # ${values}`, async () => {
      await this.ensureNamespace(SHOP);
      const result = this.policies.apply(resourceQuota(hard));
      await this.retryBlockedReplicaSets(SHOP);
      return [`resourcequota/compute-quota ${result}`];
    });
  }

  async applyLimitRange(): Promise<void> {
    await this.run("kubectl apply -f limitrange.yaml", async () => {
      await this.ensureNamespace(SHOP);
      const result = this.policies.apply(limitRange);
      await this.retryBlockedReplicaSets(SHOP);
      return [`limitrange/container-defaults ${result}`];
    });
  }

  async deploy(app: AppName): Promise<void> {
    const spec = APPS[app];
    await this.run(`kubectl apply -f ${app}.yaml`, async () => {
      const output = await this.ensureNamespace(spec.namespace);
      await this.cluster.apply(appManifests(app));
      output.push(`deployment.apps/${app} created`);
      if (spec.service) output.push(`service/${app} created`);
      return output;
    });
  }

  async scale(app: AppName, replicas: number): Promise<void> {
    const ns = APPS[app].namespace;
    await this.run(`kubectl scale deployment ${app} --replicas=${replicas} -n ${ns}`, async () => {
      await this.cluster.api.appsv1.patchNamespacedDeployment({ name: app, namespace: ns, body: { spec: { replicas } } }, MERGE_PATCH);
      await this.retryBlockedReplicaSets(ns);
      return [`deployment.apps/${app} scaled`];
    });
  }

  /** kubectl set resources: changes only the given values; the Deployment then rolls out new pods. */
  async setResources(app: AppName, requests?: ResourceText, limits?: ResourceText): Promise<void> {
    const ns = APPS[app].namespace;
    const flags = [requests && `--requests=${flagValue(requests)}`, limits && `--limits=${flagValue(limits)}`].filter(Boolean).join(" ");
    await this.run(`kubectl set resources deployment ${app} -n ${ns} ${flags}`, async () => {
      await this.patchContainer(app, (container) => {
        const resources = container.resources ?? {};
        return {
          ...container,
          resources: {
            requests: merge(resources.requests as ResourceText | undefined, requests),
            limits: merge(resources.limits as ResourceText | undefined, limits),
          },
        };
      });
      await this.retryBlockedReplicaSets(ns);
      return [`deployment.apps/${app} resource requirements updated`];
    });
  }

  async setEnv(app: AppName, name: string, value: string): Promise<void> {
    const ns = APPS[app].namespace;
    await this.run(`kubectl set env deployment ${app} -n ${ns} ${name}=${value}`, async () => {
      await this.patchContainer(app, (container) => ({
        ...container,
        env: [...(container.env ?? []).filter((e) => e.name !== name), { name, value }],
      }));
      return [`deployment.apps/${app} env updated`];
    });
  }

  async deletePod(pod: V1Pod): Promise<void> {
    const ns = pod.metadata?.namespace ?? SHOP;
    const name = pod.metadata?.name ?? "";
    await this.run(`kubectl delete pod ${name} -n ${ns} --wait=false`, async () => {
      await this.cluster.api.corev1.deleteNamespacedPod({ name, namespace: ns });
      return [`pod "${name}" deleted`];
    });
  }

  // ---- read ----------------------------------------------------------------

  async describeQuota(): Promise<void> {
    await this.run(`kubectl describe resourcequota compute-quota -n ${SHOP}`, async () => {
      const quota = this.policies.quota(SHOP);
      if (!quota) return [`Error from server (NotFound): resourcequotas "compute-quota" not found`];
      const used = quotaUsed(await this.pods(SHOP));
      const rows = QUOTA_RESOURCES.filter((r) => quota.spec.hard[r] !== undefined).map((r) => [r, formatQuota(r, used[r]), quota.spec.hard[r] ?? ""]);
      return ["Name:       compute-quota", `Namespace:  ${SHOP}`, ...columns([["Resource", "Used", "Hard"], ["--------", "----", "----"], ...rows])];
    });
  }

  async describeNode(nodeName: string): Promise<void> {
    await this.run(`kubectl describe node ${nodeLabel(nodeName)}`, async () => {
      const node = await this.cluster.api.corev1.readNode({ name: nodeName });
      const free = allocatable(node);
      const pods = (await this.pods()).filter((p) => p.spec?.nodeName === nodeName && !isSystemPod(p));
      const percent = (value: number, of: number) => `${Math.round((100 * value) / of)}%`;
      const cpu = (value: number) => `${formatCpu(value)} (${percent(value, free.cpu)})`;
      const memory = (value: number) => `${formatMemory(value)} (${percent(value, free.memory)})`;
      const totals = { rc: 0, lc: 0, rm: 0, lm: 0 };
      const podRows = pods.map((pod) => {
        const r = podRequests(pod);
        const l = podLimits(pod);
        totals.rc += r.cpu ?? 0;
        totals.lc += l.cpu ?? 0;
        totals.rm += r.memory ?? 0;
        totals.lm += l.memory ?? 0;
        return [pod.metadata?.namespace ?? "", pod.metadata?.name ?? "", cpu(r.cpu ?? 0), cpu(l.cpu ?? 0), memory(r.memory ?? 0), memory(l.memory ?? 0)];
      });
      const conditions = (node.status?.conditions ?? []).map((c) => `  ${c.type.padEnd(16)} ${c.status.padEnd(6)} ${c.reason ?? ""}`);
      const taints = taintsOf(node).map((t) => `${t.key}:${t.effect}`).join(", ") || "<none>";
      const capacity = node.status?.capacity as Record<string, string> | undefined;
      return [
        `Name:         ${nodeLabel(nodeName)}`,
        `Taints:       ${taints}`,
        "Conditions:",
        ...conditions,
        `Capacity:     cpu: ${capacity?.cpu}   memory: ${capacity?.memory}`,
        `Allocatable:  cpu: ${formatCpu(free.cpu)}   memory: ${formatMemory(free.memory)}`,
        `Non-terminated Pods:  (${pods.length} in total)`,
        ...columns([["  Namespace", "Name", "CPU Requests", "CPU Limits", "Memory Requests", "Memory Limits"], ...podRows.map((row) => [`  ${row[0]}`, ...row.slice(1)])]),
        "Allocated resources:",
        "  (Total limits may be over 100 percent, i.e., overcommitted.)",
        ...columns([
          ["  Resource", "Requests", "Limits"],
          ["  cpu", cpu(totals.rc), cpu(totals.lc)],
          ["  memory", memory(totals.rm), memory(totals.lm)],
        ]),
      ];
    });
  }

  /** kubectl top pods: what the containers really use (from the metrics-server). */
  async topPods(): Promise<void> {
    await this.run("kubectl top pods -A", async () => {
      const pods = (await this.pods()).filter((p) => !isSystemPod(p) && p.spec?.nodeName);
      const rows = pods.flatMap((pod) => {
        const w = usage.pod(pod.metadata?.namespace, pod.metadata?.name);
        if (!w) return [];
        const r = podRequests(pod);
        return [[pod.metadata?.namespace ?? "", pod.metadata?.name ?? "", `${Math.round(w.cpuGranted)}m`, formatMemory(Math.round(w.memory)), `${formatCpu(r.cpu ?? 0)} / ${formatMemory(r.memory ?? 0)}`]];
      });
      return [
        ...columns([["NAMESPACE", "NAME", "CPU(cores)", "MEMORY(bytes)", "# requests (from the pod spec)"], ...rows]),
        "# The scheduler and the quota only count the requests. kubectl top shows what is really used.",
      ];
    });
  }

  async topNodes(): Promise<void> {
    await this.run("kubectl top nodes", async () => {
      const rows = WORKER_NODES.map((info) => {
        const used = usage.nodeUsage(info.name);
        const memory = used.memory + SYSTEM_MEMORY_MI;
        return [info.label, `${Math.round(used.cpu)}m`, `${Math.round((100 * used.cpu) / WORKER_ALLOCATABLE.cpu)}%`, formatMemory(Math.round(memory)), `${Math.round((100 * memory) / WORKER_ALLOCATABLE.memory)}%`];
      });
      return columns([["NAME", "CPU(cores)", "CPU%", "MEMORY(bytes)", "MEMORY%"], ...rows]);
    });
  }

  async describePod(pod: V1Pod): Promise<void> {
    const ns = pod.metadata?.namespace ?? SHOP;
    await this.run(`kubectl describe pod ${pod.metadata?.name} -n ${ns}`, async () => {
      const current = await this.cluster.api.corev1.readNamespacedPod({ name: pod.metadata?.name ?? "", namespace: ns });
      const container = current.spec?.containers[0];
      const status = current.status?.containerStatuses?.[0];
      const state = status?.state?.running ? "Running" : status?.state?.waiting ? `Waiting (${status.state.waiting.reason ?? ""})` : status?.state?.terminated ? `Terminated (${status.state.terminated.reason ?? ""})` : "Pending";
      const last = status?.lastState?.terminated;
      const resources = (map: Record<string, string> | undefined) =>
        map && Object.keys(map).length ? Object.entries(map).map(([k, v]) => `      ${k}: ${v}`) : ["      <none>"];
      return [
        `Name:       ${current.metadata?.name}`,
        `Namespace:  ${ns}`,
        `Node:       ${nodeLabel(current.spec?.nodeName) || "<none>"}`,
        ...(current.metadata?.annotations?.["kubernetes.io/limit-ranger"] ? [`Annotations: kubernetes.io/limit-ranger: ${current.metadata.annotations["kubernetes.io/limit-ranger"]}`] : []),
        `Containers:`,
        `  ${container?.name}:`,
        `    State:          ${state}`,
        ...(last ? [`    Last State:     Terminated (Reason: ${last.reason ?? "Error"}, Exit Code: ${last.exitCode})`] : []),
        `    Restart Count:  ${status?.restartCount ?? 0}`,
        "    Limits:",
        ...resources(container?.resources?.limits as Record<string, string> | undefined),
        "    Requests:",
        ...resources(container?.resources?.requests as Record<string, string> | undefined),
        `QoS Class:  ${qosClass(current)}`,
      ];
    });
  }

  comment(text: string): void {
    this.write({ kind: "comment", text: `# ${text}` });
  }

  // ---- helpers -------------------------------------------------------------

  private async ensureNamespace(name: string): Promise<string[]> {
    const exists = (await this.cluster.api.corev1.listNamespace()).items.some((n) => n.metadata?.name === name);
    if (exists) return [];
    await this.cluster.apply([namespace(name)]);
    return [`namespace/${name} created`];
  }

  private async patchContainer(app: AppName, change: (container: V1Container) => V1Container): Promise<void> {
    const ns = APPS[app].namespace;
    const deployment = await this.cluster.api.appsv1.readNamespacedDeployment({ name: app, namespace: ns });
    const containers = (deployment.spec?.template.spec?.containers ?? []).map((c) => (c.name === app ? change(c) : c));
    await this.cluster.api.appsv1.patchNamespacedDeployment(
      { name: app, namespace: ns, body: { spec: { template: { spec: { containers } } } } },
      MERGE_PATCH,
    );
  }

  private async pods(ns?: string): Promise<V1Pod[]> {
    const list = ns ? await this.cluster.api.corev1.listNamespacedPod({ namespace: ns }) : await this.cluster.api.corev1.listPodForAllNamespaces();
    return list.items.filter((p) => !isTerminal(p));
  }

  /**
   * A ReplicaSet whose pods were rejected retries with an exponential backoff
   * (in a real cluster up to about 16 minutes). So that the lesson does not
   * wait, the showcase pokes the ReplicaSets that are short of pods whenever
   * quota or room was freed: an update of the object makes the controller
   * sync it at once.
   */
  private async retryBlockedReplicaSets(ns: string): Promise<void> {
    const sets = (await this.cluster.api.appsv1.listNamespacedReplicaSet({ namespace: ns })).items;
    for (const rs of sets.filter((s) => (s.status?.replicas ?? 0) < (s.spec?.replicas ?? 0))) {
      await this.cluster.api.appsv1.patchNamespacedReplicaSet(
        { name: rs.metadata?.name ?? "", namespace: ns, body: { metadata: { annotations: { "showcase/retry": String(this.cluster.clock.nowMs()) } } } },
        MERGE_PATCH,
      );
    }
  }

  private async run(command: string, action: () => Promise<string[]>): Promise<void> {
    this.write({ kind: "command", text: command });
    try {
      for (const text of await action()) this.write({ kind: "output", text });
    } catch (error) {
      this.write({ kind: "error", text: `Error from server: ${errorText(error)}` });
    }
  }
}

/** Like kubectl set resources: the given values replace the old ones, "0" removes one. */
function merge(current: ResourceText | undefined, change: ResourceText | undefined): Record<string, string> {
  const result: Record<string, string> = { ...(current ?? {}) } as Record<string, string>;
  for (const [key, value] of Object.entries(change ?? {})) {
    if (value === "0") delete result[key];
    else if (value !== undefined) result[key] = value;
  }
  return result;
}

function flagValue(values: ResourceText): string {
  return Object.entries(values).map(([k, v]) => `${k}=${v}`).join(",");
}

/** Pads the cells so the columns line up, like kubectl's table printer. */
export function columns(rows: string[][]): string[] {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((row) => (row[i] ?? "").length)));
  return rows.map((row) => row.map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i] + 2))).join(""));
}
