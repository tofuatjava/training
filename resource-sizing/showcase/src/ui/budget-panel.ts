/**
 * Who may use how much: the ResourceQuota of the shop namespace, the whole
 * cluster, and every Deployment with the reason why pods are missing. A pod
 * rejected by the quota never exists, so it is not in the diagram: only its
 * ReplicaSet knows (event FailedCreate).
 */

import type { V1Deployment } from "@ngrok/webernetes";
import { SHOP, WORKER_ALLOCATABLE } from "../config";
import { QUOTA_RESOURCES, formatQuota, parseQuota, quotaUsed, type Policies } from "../cluster/admission";
import { podRequests, shortCpu, shortMemory } from "../cluster/quantity";
import { WORKER_NODES, withNodeLabels } from "../cluster/topology";
import { usage } from "../images/usage";
import type { ClusterState } from "./cluster-state";
import { escapeHtml, setHtml } from "./dom";

export class BudgetPanel {
  constructor(
    private readonly root: HTMLElement,
    private readonly state: ClusterState,
    private readonly policies: Policies,
  ) {
    root.innerHTML = `
      <div class="budget-grid">
        <div><h4>ResourceQuota <small>namespace ${SHOP}</small></h4><div data-quota></div></div>
        <div><h4>Cluster <small>${WORKER_NODES.length} workers · allocatable</small></h4><div data-cluster></div></div>
      </div>
      <h4>Deployments <small>why pods are missing</small></h4>
      <div class="table-wrap" data-deployments></div>`;
  }

  render(): void {
    setHtml(this.root, "[data-quota]", this.quota());
    setHtml(this.root, "[data-cluster]", this.cluster());
    setHtml(this.root, "[data-deployments]", this.deployments());
  }

  private quota(): string {
    const quota = this.policies.quota(SHOP);
    if (!quota) return `<p class="empty">No ResourceQuota: the team may use the whole cluster.</p>`;
    const used = quotaUsed(this.state.appPods().filter((p) => p.metadata?.namespace === SHOP));
    return QUOTA_RESOURCES.filter((r) => quota.spec.hard[r] !== undefined)
      .map((r) => {
        const hard = parseQuota(r, quota.spec.hard[r]) ?? 1;
        return budgetRow(r, used[r], hard, `${formatQuota(r, used[r])} / ${quota.spec.hard[r]}`);
      })
      .join("");
  }

  private cluster(): string {
    const pods = this.state.appPods().filter((p) => p.spec?.nodeName);
    const requested = pods.reduce(
      (sum, p) => ({ cpu: sum.cpu + (podRequests(p).cpu ?? 0), memory: sum.memory + (podRequests(p).memory ?? 0) }),
      { cpu: 0, memory: 0 },
    );
    const used = WORKER_NODES.reduce((sum, n) => {
      const u = usage.nodeUsage(n.name);
      return { cpu: sum.cpu + u.cpu, memory: sum.memory + u.memory };
    }, { cpu: 0, memory: 0 });
    const total = { cpu: WORKER_ALLOCATABLE.cpu * WORKER_NODES.length, memory: WORKER_ALLOCATABLE.memory * WORKER_NODES.length };
    const quota = this.policies.quota(SHOP);
    const quotaCpu = parseQuota("requests.cpu", quota?.spec.hard["requests.cpu"]);
    return [
      budgetRow("requests cpu", requested.cpu, total.cpu, `${shortCpu(requested.cpu)} / ${shortCpu(total.cpu)} CPU`),
      budgetRow("used cpu", used.cpu, total.cpu, `${shortCpu(used.cpu)} CPU`, "used"),
      budgetRow("requests mem", requested.memory, total.memory, `${shortMemory(requested.memory)} / ${shortMemory(total.memory)}`),
      budgetRow("used mem", used.memory, total.memory, shortMemory(used.memory), "used"),
      quotaCpu && quotaCpu > total.cpu
        ? `<p class="hint">The quota allows ${shortCpu(quotaCpu)} CPU, the cluster has ${shortCpu(total.cpu)}: the quota no longer protects anything.</p>`
        : "",
    ].join("");
  }

  private deployments(): string {
    const rows = this.state.appDeployments().map((d) => {
      const name = d.metadata?.name ?? "";
      const pod = d.spec?.template.spec?.containers[0];
      const requests = pod?.resources?.requests as Record<string, string> | undefined;
      const limits = pod?.resources?.limits as Record<string, string> | undefined;
      const resources = `${requests ? `req ${requests.cpu ?? "–"}/${requests.memory ?? "–"}` : "no requests"} · ${limits ? `lim ${limits.cpu ?? "–"}/${limits.memory ?? "–"}` : "no limits"}`;
      const ready = d.status?.readyReplicas ?? 0;
      const wanted = d.spec?.replicas ?? 0;
      return `<tr class="${ready < wanted ? "short" : ""}"><td>${escapeHtml(d.metadata?.namespace)}/<b>${escapeHtml(name)}</b></td>
        <td>${ready}/${wanted}</td><td>${escapeHtml(resources)}</td><td>${escapeHtml(this.problem(d))}</td></tr>`;
    });
    if (rows.length === 0) return `<p class="empty">No Deployments yet.</p>`;
    return `<table><thead><tr><th>DEPLOYMENT</th><th>READY</th><th>POD TEMPLATE</th><th>PROBLEM</th></tr></thead><tbody>${rows.join("")}</tbody></table>`;
  }

  /** The newest reason why the Deployment has fewer pods than it wants. */
  private problem(deployment: V1Deployment): string {
    const name = deployment.metadata?.name ?? "";
    const ns = deployment.metadata?.namespace;
    if ((deployment.status?.readyReplicas ?? 0) >= (deployment.spec?.replicas ?? 0)) return "";
    const sets = this.state.appReplicaSets().filter((rs) => rs.metadata?.namespace === ns && rs.metadata?.ownerReferences?.some((o) => o.name === name));
    for (const rs of sets.filter((s) => (s.status?.replicas ?? 0) < (s.spec?.replicas ?? 0))) {
      const event = this.state.lastEvent("ReplicaSet", rs.metadata?.name, ["FailedCreate"]);
      if (event) return `ReplicaSet cannot create pods: ${shorten(event.message ?? "")}`;
    }
    const pending = this.state.appPods().filter((p) => p.metadata?.namespace === ns && p.metadata?.labels?.app === name && !p.spec?.nodeName);
    for (const pod of pending) {
      const event = this.state.lastEvent("Pod", pod.metadata?.name, ["FailedScheduling"]);
      if (event) return `Pending: ${withNodeLabels(shorten(event.message ?? ""))}`;
    }
    const crashing = this.state.appPods().find(
      (p) => p.metadata?.namespace === ns && p.metadata?.labels?.app === name && p.status?.containerStatuses?.[0]?.state?.waiting?.reason === "CrashLoopBackOff",
    );
    if (crashing) return `CrashLoopBackOff (last: ${crashing.status?.containerStatuses?.[0]?.lastState?.terminated?.reason ?? "Error"})`;
    return "starting …";
  }
}

function budgetRow(label: string, value: number, total: number, text: string, cls = ""): string {
  const percent = Math.round((100 * value) / Math.max(1, total));
  return `<div class="budget-row ${cls}">
    <span class="budget-label">${escapeHtml(label)}</span>
    <span class="budget-bar"><i class="${percent >= 100 ? "full" : percent >= 85 ? "high" : ""}" style="width:${Math.min(100, percent)}%"></i></span>
    <span class="budget-text">${escapeHtml(text)} <small>${percent}%</small></span>
  </div>`;
}

/** Drops the pod name and the preemption part: the rest is the reason. */
function shorten(message: string): string {
  return message
    .replace(/^Error creating: pods "[^"]+" is forbidden: /, "")
    .replace(/ preemption: .*$/, "")
    .replace(/1 node\(s\) had untolerated taint \{node-role\.kubernetes\.io\/control-plane: \}, /, "");
}
