/** `kubectl get` for the objects of the lesson, with the full YAML on click. */

import type { V1Deployment, V1Node, V1Pod, V1ReplicaSet } from "@ngrok/webernetes";
import { stringify } from "yaml";
import { quotaUsed, QUOTA_RESOURCES, formatQuota, type Policies } from "../cluster/admission";
import { allocatable, containerProblem, condition, isPodReady, isTerminating, restartCount, taintsOf } from "../cluster/k8s";
import { formatCpu, formatMemory, podLimits, podRequests, qosClass } from "../cluster/quantity";
import { nodeInfo, nodeLabel, withNodeLabels } from "../cluster/topology";
import type { ClusterState } from "./cluster-state";
import { escapeHtml, setHtml, throttleToFrame } from "./dom";

export type Kind = "pods" | "deployments" | "replicasets" | "nodes" | "quota" | "limits";

interface Table {
  command: string;
  headers: string[];
  rows: { object: object; name: string; cells: string[] }[];
}

const KINDS: { kind: Kind; label: string }[] = [
  { kind: "pods", label: "pods" },
  { kind: "deployments", label: "deploy" },
  { kind: "replicasets", label: "rs" },
  { kind: "nodes", label: "nodes" },
  { kind: "quota", label: "quota" },
  { kind: "limits", label: "limits" },
];

export class ResourcesPanel {
  private kind: Kind = "pods";
  private selected: string | undefined;
  readonly refresh = throttleToFrame(() => this.render());

  constructor(
    private readonly root: HTMLElement,
    private readonly state: ClusterState,
    private readonly policies: Policies,
  ) {
    root.innerHTML = `
      <div class="segmented" data-kinds>${KINDS.map((k) => `<button data-kind="${k.kind}">${k.label}</button>`).join("")}</div>
      <div class="command" data-command></div>
      <div class="table-wrap" data-table></div>
      <pre class="yaml" data-yaml hidden></pre>`;
    root.querySelector("[data-kinds]")?.addEventListener("click", (event) => {
      const kind = (event.target as HTMLElement).closest<HTMLElement>("[data-kind]")?.dataset.kind as Kind | undefined;
      if (kind) this.show(kind);
    });
    root.querySelector("[data-table]")?.addEventListener("click", (event) => {
      const row = (event.target as HTMLElement).closest<HTMLElement>("[data-row]")?.dataset.row;
      if (row !== undefined) {
        this.selected = row;
        this.render();
      }
    });
    this.render();
  }

  show(kind: Kind): void {
    this.kind = kind;
    this.selected = undefined;
    this.render();
  }

  private render(): void {
    const table = this.table();
    for (const button of this.root.querySelectorAll<HTMLElement>("[data-kind]")) button.classList.toggle("active", button.dataset.kind === this.kind);
    setHtml(this.root, "[data-command]", `$ ${escapeHtml(table.command)}`);
    setHtml(
      this.root,
      "[data-table]",
      `<table><thead><tr>${table.headers.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>
        ${table.rows
          .map((row) => `<tr data-row="${escapeHtml(row.name)}" class="${row.name === this.selected ? "selected" : ""}">${row.cells.map((c) => `<td>${escapeHtml(c)}</td>`).join("")}</tr>`)
          .join("")}</tbody></table>` + (table.rows.length ? "" : `<p class="empty">No resources found.</p>`),
    );
    const yaml = this.root.querySelector<HTMLElement>("[data-yaml]");
    if (!yaml) return;
    const current = table.rows.find((r) => r.name === this.selected);
    yaml.hidden = !current;
    const text = current ? `# kubectl get ${this.kind} ${current.name.split("/").pop()} -o yaml\n${stringify(current.object)}` : "";
    if (yaml.textContent !== text) yaml.textContent = text;
  }

  private table(): Table {
    switch (this.kind) {
      case "pods":
        return {
          command: "kubectl get pods -A -o wide   # + QoS class",
          headers: ["NAMESPACE", "NAME", "READY", "STATUS", "RESTARTS", "NODE", "QOS"],
          rows: this.state.appPods().map((pod: V1Pod) => ({
            object: pod,
            name: `${pod.metadata?.namespace}/${pod.metadata?.name}`,
            cells: [
              pod.metadata?.namespace ?? "",
              pod.metadata?.name ?? "",
              isPodReady(pod) ? "1/1" : "0/1",
              podStatus(pod),
              String(restartCount(pod)),
              pod.spec?.nodeName ? withNodeLabels(pod.spec.nodeName) : "<none>",
              qosClass(pod),
            ],
          })),
        };
      case "deployments":
        return {
          command: "kubectl get deployments -A",
          headers: ["NAMESPACE", "NAME", "READY", "UP-TO-DATE", "AVAILABLE"],
          rows: this.state.appDeployments().map((d: V1Deployment) => ({
            object: d,
            name: `${d.metadata?.namespace}/${d.metadata?.name}`,
            cells: [d.metadata?.namespace ?? "", d.metadata?.name ?? "", `${d.status?.readyReplicas ?? 0}/${d.spec?.replicas ?? 0}`, String(d.status?.updatedReplicas ?? 0), String(d.status?.availableReplicas ?? 0)],
          })),
        };
      case "replicasets":
        return {
          command: "kubectl get replicasets -A",
          headers: ["NAMESPACE", "NAME", "DESIRED", "CURRENT", "READY"],
          rows: this.state.appReplicaSets().map((rs: V1ReplicaSet) => ({
            object: rs,
            name: `${rs.metadata?.namespace}/${rs.metadata?.name}`,
            cells: [rs.metadata?.namespace ?? "", rs.metadata?.name ?? "", String(rs.spec?.replicas ?? 0), String(rs.status?.replicas ?? 0), String(rs.status?.readyReplicas ?? 0)],
          })),
        };
      case "nodes":
        return {
          command: "kubectl get nodes   # + allocatable, requested, taints",
          headers: ["NAME", "STATUS", "ROLES", "ALLOCATABLE", "REQUESTED", "TAINTS"],
          rows: this.state.nodes.list().map((n: V1Node) => {
            const free = allocatable(n);
            const pods = this.state.appPodsOn(n.metadata?.name ?? "");
            const cpu = pods.reduce((s, p) => s + (podRequests(p).cpu ?? 0), 0);
            const memory = pods.reduce((s, p) => s + (podRequests(p).memory ?? 0), 0);
            const status = [condition(n, "Ready") === "True" ? "Ready" : "NotReady", condition(n, "MemoryPressure") === "True" ? "MemoryPressure" : ""].filter(Boolean).join(",");
            return {
              object: n,
              name: nodeLabel(n.metadata?.name),
              cells: [
                nodeLabel(n.metadata?.name),
                status,
                nodeInfo(n.metadata?.name)?.role ?? "",
                `${formatCpu(free.cpu)} / ${formatMemory(free.memory)}`,
                nodeInfo(n.metadata?.name)?.role === "worker" ? `${formatCpu(cpu)} / ${formatMemory(memory)}` : "–",
                taintsOf(n).map((t) => `${t.key.replace(/^node(-role)?\.kubernetes\.io\//, "")}:${t.effect}`).join(", ") || "–",
              ],
            };
          }),
        };
      case "quota":
        return {
          command: "kubectl get resourcequota -A",
          headers: ["NAMESPACE", "NAME", "REQUEST", "LIMIT"],
          rows: this.policies.allQuotas().map((quota) => {
            const used = quotaUsed(this.state.appPods().filter((p) => p.metadata?.namespace === quota.metadata.namespace));
            const status = { hard: quota.spec.hard, used: Object.fromEntries(QUOTA_RESOURCES.map((r) => [r, formatQuota(r, used[r])])) };
            const cell = (keys: string[]) =>
              keys
                .filter((r) => quota.spec.hard[r as keyof typeof quota.spec.hard] !== undefined)
                .map((r) => `${r}: ${status.used[r]}/${quota.spec.hard[r as keyof typeof quota.spec.hard]}`)
                .join(", ");
            return {
              object: { ...quota, status },
              name: `${quota.metadata.namespace}/${quota.metadata.name}`,
              cells: [quota.metadata.namespace, quota.metadata.name, cell(["pods", "requests.cpu", "requests.memory"]), cell(["limits.cpu", "limits.memory"])],
            };
          }),
        };
      case "limits":
        return {
          command: "kubectl get limitrange -A",
          headers: ["NAMESPACE", "NAME", "DEFAULT REQUEST", "DEFAULT LIMIT"],
          rows: this.policies.allLimitRanges().map((lr) => {
            const item = lr.spec.limits[0];
            return {
              object: lr,
              name: `${lr.metadata.namespace}/${lr.metadata.name}`,
              cells: [lr.metadata.namespace, lr.metadata.name, `cpu ${item.defaultRequest?.cpu}, memory ${item.defaultRequest?.memory}`, `cpu ${item.default?.cpu}, memory ${item.default?.memory}`],
            };
          }),
        };
    }
  }
}

function podStatus(pod: V1Pod): string {
  if (isTerminating(pod)) return "Terminating";
  const problem = containerProblem(pod);
  return problem.now ?? pod.status?.phase ?? "Pending";
}

/** Requests and limits of a pod in one line, for menus. */
export function podResourceText(pod: V1Pod): string {
  const r = podRequests(pod);
  const l = podLimits(pod);
  const text = (cpu?: number, memory?: number) => `${cpu === undefined ? "–" : formatCpu(cpu)} / ${memory === undefined ? "–" : formatMemory(memory)}`;
  return `requests ${text(r.cpu, r.memory)}, limits ${text(l.cpu, l.memory)}, QoS ${qosClass(pod)}`;
}
