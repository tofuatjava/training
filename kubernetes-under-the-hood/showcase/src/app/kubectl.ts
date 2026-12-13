/**
 * Everything a student would do with kubectl (and two things only a power
 * cable can do). Each action logs the equivalent command, then calls the API
 * server exactly like kubectl would.
 */

import type { Cluster, V1Pod } from "@ngrok/webernetes";
import { APP_NAMESPACE, type Tier } from "../config";
import { MERGE_PATCH, errorText, isSystemPod, isTerminating } from "../cluster/k8s";
import { nodeLabel } from "../cluster/topology";
import { HEALTH_FILE } from "../images/app-image";
import { FRONTEND_IMAGE_V1, FRONTEND_IMAGE_V2, namespace, tierManifests } from "./manifests";

export type ConsoleLine = { kind: "command" | "output" | "error" | "comment"; text: string };
export type ConsoleWriter = (line: ConsoleLine) => void;

/** API writes that arrive this soon after a command still count as caused by it. */
const COMMAND_ECHO_MS = 400;

export class Kubectl {
  private readonly failedNodes = new Set<string>();
  private runningCommands = 0;
  private lastCommandEnd = 0;

  constructor(
    private readonly cluster: Cluster,
    private readonly write: ConsoleWriter,
  ) {}

  isNodeFailed(nodeName: string): boolean {
    return this.failedNodes.has(nodeName);
  }

  /** True while a command runs (and shortly after), so the UI can credit API writes to kubectl. */
  get isActing(): boolean {
    return this.runningCommands > 0 || performance.now() - this.lastCommandEnd < COMMAND_ECHO_MS;
  }

  /** kubectl apply -f <tier>.yaml: the Deployment and Service of one tier (and the namespace, the first time). */
  async deploy(tier: Tier): Promise<void> {
    await this.run(`kubectl apply -f ${tier}.yaml`, async () => {
      const namespaceExists = (await this.cluster.api.corev1.listNamespace()).items.some(
        (n) => n.metadata?.name === APP_NAMESPACE,
      );
      await this.cluster.apply([namespace, ...tierManifests(tier)]);
      return [
        ...(namespaceExists ? [] : [`namespace/${APP_NAMESPACE} created`]),
        `deployment.apps/${tier} created`,
        `service/${tier} created`,
      ];
    });
  }

  async scale(deployment: string, replicas: number): Promise<void> {
    await this.run(`kubectl scale deployment ${deployment} --replicas=${replicas} -n ${APP_NAMESPACE}`, async () => {
      await this.cluster.api.appsv1.patchNamespacedDeployment(
        { name: deployment, namespace: APP_NAMESPACE, body: { spec: { replicas } } },
        MERGE_PATCH,
      );
      return [`deployment.apps/${deployment} scaled`];
    });
  }

  async deletePod(name: string): Promise<void> {
    await this.run(`kubectl delete pod ${name} -n ${APP_NAMESPACE} --wait=false`, async () => {
      await this.cluster.api.corev1.deleteNamespacedPod({ name, namespace: APP_NAMESPACE });
      return [`pod "${name}" deleted`];
    });
  }

  /** Deletes all pods of a tier at once, as with a label selector. */
  async deleteAllPods(tier: Tier): Promise<void> {
    await this.run(`kubectl delete pods -l app=${tier} -n ${APP_NAMESPACE} --wait=false`, async () => {
      const pods = (await this.cluster.api.corev1.listNamespacedPod({ namespace: APP_NAMESPACE })).items;
      const output: string[] = [];
      for (const pod of pods.filter((p) => p.metadata?.labels?.app === tier && !isTerminating(p))) {
        await this.cluster.api.corev1.deleteNamespacedPod({ name: pod.metadata?.name ?? "", namespace: APP_NAMESPACE });
        output.push(`pod "${pod.metadata?.name}" deleted`);
      }
      return output;
    });
  }

  /** Removes the file the liveness probe checks: the container is still running, but "hangs". */
  async breakContainer(name: string): Promise<void> {
    await this.run(`kubectl exec ${name} -n ${APP_NAMESPACE} -- rm ${HEALTH_FILE}`, async () => {
      const result = await this.cluster.exec(APP_NAMESPACE, name, undefined, ["rm", HEALTH_FILE]);
      return result.exitCode === 0 ? [] : [result.stderr || `exit code ${result.exitCode}`];
    });
  }

  async setFrontendImage(version: 1 | 2): Promise<void> {
    const image = version === 2 ? FRONTEND_IMAGE_V2 : FRONTEND_IMAGE_V1;
    await this.run(`kubectl set image deployment/frontend frontend=${image} -n ${APP_NAMESPACE}`, async () => {
      const deployment = await this.cluster.api.appsv1.readNamespacedDeployment({ name: "frontend", namespace: APP_NAMESPACE });
      const containers = (deployment.spec?.template.spec?.containers ?? []).map((c) =>
        c.name === "frontend" ? { ...c, image } : c,
      );
      await this.cluster.api.appsv1.patchNamespacedDeployment(
        { name: "frontend", namespace: APP_NAMESPACE, body: { spec: { template: { spec: { containers } } } } },
        MERGE_PATCH,
      );
      return ["deployment.apps/frontend image updated"];
    });
  }

  async cordon(nodeName: string): Promise<void> {
    await this.run(`kubectl cordon ${nodeLabel(nodeName)}`, async () => {
      await this.setUnschedulable(nodeName, true);
      return [`node/${nodeLabel(nodeName)} cordoned`];
    });
  }

  async uncordon(nodeName: string): Promise<void> {
    await this.run(`kubectl uncordon ${nodeLabel(nodeName)}`, async () => {
      await this.setUnschedulable(nodeName, false);
      return [`node/${nodeLabel(nodeName)} uncordoned`];
    });
  }

  /** Cordon, then evict every application pod on the node. */
  async drain(nodeName: string): Promise<void> {
    await this.run(`kubectl drain ${nodeLabel(nodeName)} --ignore-daemonsets`, async () => {
      await this.setUnschedulable(nodeName, true);
      const output = [`node/${nodeLabel(nodeName)} cordoned`];
      for (const pod of await this.appPodsOn(nodeName)) {
        await this.cluster.api.corev1.deleteNamespacedPod({ name: pod.metadata?.name ?? "", namespace: APP_NAMESPACE });
        output.push(`evicting pod ${APP_NAMESPACE}/${pod.metadata?.name}`);
      }
      output.push(`node/${nodeLabel(nodeName)} drained`);
      return output;
    });
  }

  /** Not a kubectl command: the machine loses power. Its kubelet, heartbeat and containers stop. */
  async powerOff(nodeName: string): Promise<void> {
    const server = this.cluster.servers.find((s) => s.name === nodeName);
    if (!server || this.failedNodes.has(nodeName)) return;
    this.write({ kind: "comment", text: `# ${nodeLabel(nodeName)} loses power (no kubectl command, nobody tells Kubernetes)` });
    this.failedNodes.add(nodeName);
    await server.close();
  }

  async deleteNode(nodeName: string): Promise<void> {
    await this.run(`kubectl delete node ${nodeLabel(nodeName)}`, async () => {
      await this.cluster.api.corev1.deleteNode({ name: nodeName });
      return [`node "${nodeLabel(nodeName)}" deleted`];
    });
  }

  comment(text: string): void {
    this.write({ kind: "comment", text: `# ${text}` });
  }

  private async setUnschedulable(nodeName: string, unschedulable: boolean): Promise<void> {
    await this.cluster.api.corev1.patchNode({ name: nodeName, body: { spec: { unschedulable } } }, MERGE_PATCH);
  }

  private async appPodsOn(nodeName: string): Promise<V1Pod[]> {
    const pods = (await this.cluster.api.corev1.listPodForAllNamespaces()).items;
    return pods.filter((pod) => pod.spec?.nodeName === nodeName && !isSystemPod(pod) && !isTerminating(pod));
  }

  private async run(command: string, action: () => Promise<string[]>): Promise<void> {
    this.write({ kind: "command", text: command });
    this.runningCommands += 1;
    try {
      for (const text of await action()) {
        this.write({ kind: "output", text });
      }
    } catch (error) {
      this.write({ kind: "error", text: `Error from server: ${errorText(error)}` });
    } finally {
      this.runningCommands -= 1;
      this.lastCommandEnd = performance.now();
    }
  }
}
