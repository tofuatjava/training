/** `kubectl get` for the objects of the showcase, with the full YAML on click. */

import type { KubernetesObject, V1Deployment, V1EndpointSlice, V1Node, V1Pod, V1ReplicaSet, V1Service } from "@ngrok/webernetes";
import { stringify } from "yaml";
import { isPodReady, isTerminating, lastHeartbeatMs, nodeReadyStatus, restartCount, taintsOf } from "../cluster/k8s";
import { nodeInfo, nodeLabel, withNodeLabels } from "../cluster/topology";
import type { ClusterState } from "./cluster-state";
import { escapeHtml, setHtml, throttleToFrame } from "./dom";

type Kind = "pods" | "deployments" | "replicasets" | "services" | "endpointslices" | "nodes" | "system";

interface Table {
  command: string;
  headers: string[];
  rows: { object: KubernetesObject; cells: string[] }[];
}

const KINDS: { kind: Kind; label: string }[] = [
  { kind: "pods", label: "pods" },
  { kind: "deployments", label: "deploy" },
  { kind: "replicasets", label: "rs" },
  { kind: "services", label: "svc" },
  { kind: "endpointslices", label: "endpointslices" },
  { kind: "nodes", label: "nodes" },
  { kind: "system", label: "kube-system" },
];

export class ResourcesPanel {
  private kind: Kind = "pods";
  private selected: KubernetesObject | undefined;
  readonly refresh = throttleToFrame(() => this.render());

  constructor(
    private readonly root: HTMLElement,
    private readonly state: ClusterState,
    private readonly nowMs: () => number,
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
      const index = Number((event.target as HTMLElement).closest<HTMLElement>("[data-row]")?.dataset.row);
      if (!Number.isNaN(index)) {
        this.selected = this.table().rows[index]?.object;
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
    for (const button of this.root.querySelectorAll<HTMLElement>("[data-kind]")) {
      button.classList.toggle("active", button.dataset.kind === this.kind);
    }
    setHtml(this.root, "[data-command]", `$ ${escapeHtml(table.command)}`);
    const selectedName = this.selected?.metadata?.name;
    setHtml(
      this.root,
      "[data-table]",
      `<table><thead><tr>${table.headers.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>
        ${table.rows
          .map(
            (row, i) =>
              `<tr data-row="${i}" class="${row.object.metadata?.name === selectedName ? "selected" : ""}">${row.cells
                .map((c) => `<td>${escapeHtml(c)}</td>`)
                .join("")}</tr>`,
          )
          .join("")}</tbody></table>` + (table.rows.length ? "" : `<p class="empty">No resources found.</p>`),
    );
    const yaml = this.root.querySelector<HTMLElement>("[data-yaml]");
    if (yaml) {
      const current = table.rows.find((r) => r.object.metadata?.name === selectedName)?.object;
      yaml.hidden = !current;
      const text = current ? `# kubectl get ${this.kind === "system" ? "pod" : this.kind} ${selectedName} -o yaml\n${stringify(current)}` : "";
      if (yaml.textContent !== text) yaml.textContent = text;
    }
  }

  private table(): Table {
    switch (this.kind) {
      case "pods":
        return podTable("kubectl get pods -n shop -o wide", this.state.appPods());
      case "system":
        return podTable("kubectl get pods -n kube-system -o wide", this.state.systemPods());
      case "deployments":
        return {
          command: "kubectl get deployments -n shop",
          headers: ["NAME", "READY", "UP-TO-DATE", "AVAILABLE", "IMAGE"],
          rows: this.state.deployments.list().map((d: V1Deployment) => ({
            object: d,
            cells: [
              d.metadata?.name ?? "",
              `${d.status?.readyReplicas ?? 0}/${d.spec?.replicas ?? 0}`,
              String(d.status?.updatedReplicas ?? 0),
              String(d.status?.availableReplicas ?? 0),
              d.spec?.template.spec?.containers[0]?.image ?? "",
            ],
          })),
        };
      case "replicasets":
        return {
          command: "kubectl get replicasets -n shop",
          headers: ["NAME", "DESIRED", "CURRENT", "READY", "IMAGE"],
          rows: this.state.replicaSets.list().map((rs: V1ReplicaSet) => ({
            object: rs,
            cells: [
              rs.metadata?.name ?? "",
              String(rs.spec?.replicas ?? 0),
              String(rs.status?.replicas ?? 0),
              String(rs.status?.readyReplicas ?? 0),
              rs.spec?.template?.spec?.containers[0]?.image ?? "",
            ],
          })),
        };
      case "services":
        return {
          command: "kubectl get services -n shop",
          headers: ["NAME", "TYPE", "CLUSTER-IP", "PORT(S)"],
          rows: this.state.services.list().map((s: V1Service) => ({
            object: s,
            cells: [
              s.metadata?.name ?? "",
              s.spec?.type ?? "ClusterIP",
              s.spec?.clusterIP ?? "",
              (s.spec?.ports ?? []).map((p) => `${p.port}${p.nodePort ? `:${p.nodePort}` : ""}/${p.protocol ?? "TCP"}`).join(","),
            ],
          })),
        };
      case "endpointslices":
        return {
          command: "kubectl get endpointslices -n shop",
          headers: ["NAME", "SERVICE", "READY ENDPOINTS", "NOT READY"],
          rows: this.state.endpointSlices.list().map((slice: V1EndpointSlice) => {
            const endpoints = slice.endpoints ?? [];
            const ready = endpoints.filter((e) => e.conditions?.ready !== false);
            const notReady = endpoints.filter((e) => e.conditions?.ready === false);
            const describe = (list: typeof endpoints) => list.map((e) => `${e.addresses[0]} (${e.targetRef?.name ?? "?"})`).join(", ") || "–";
            return {
              object: slice,
              cells: [slice.metadata?.name ?? "", slice.metadata?.labels?.["kubernetes.io/service-name"] ?? "", describe(ready), describe(notReady)],
            };
          }),
        };
      case "nodes":
        return {
          command: "kubectl get nodes -o wide",
          headers: ["NAME", "STATUS", "ROLES", "TAINTS", "HEARTBEAT", "INTERNAL-IP"],
          rows: this.state.nodes.list().map((n: V1Node) => {
            const heartbeat = lastHeartbeatMs(n);
            const status = nodeReadyStatus(n) === "True" ? "Ready" : "NotReady";
            return {
              object: n,
              cells: [
                nodeLabel(n.metadata?.name),
                n.spec?.unschedulable ? `${status},SchedulingDisabled` : status,
                nodeInfo(n.metadata?.name)?.role ?? "",
                taintsOf(n).map((t) => `${t.key.replace("node-role.kubernetes.io/", "").replace("node.kubernetes.io/", "")}:${t.effect}`).join(", ") || "–",
                heartbeat ? `${Math.round((this.nowMs() - heartbeat) / 1000)}s ago` : "–",
                n.status?.addresses?.find((a) => a.type === "InternalIP")?.address ?? "",
              ],
            };
          }),
        };
    }
  }
}

function podTable(command: string, pods: V1Pod[]): Table {
  return {
    command,
    headers: ["NAME", "READY", "STATUS", "RESTARTS", "IP", "NODE"],
    rows: pods.map((pod) => ({
      object: pod,
      cells: [
        pod.metadata?.name ?? "",
        isPodReady(pod) ? "1/1" : "0/1",
        isTerminating(pod) ? "Terminating" : (pod.status?.containerStatuses?.[0]?.state?.waiting?.reason ?? pod.status?.phase ?? "Pending"),
        String(restartCount(pod)),
        pod.status?.podIP ?? "<none>",
        pod.spec?.nodeName ? withNodeLabels(pod.spec.nodeName) : "<none>",
      ],
    })),
  };
}
