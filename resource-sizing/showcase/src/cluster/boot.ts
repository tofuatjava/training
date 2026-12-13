/**
 * Creates the showcase cluster: 4 Webernetes nodes, turned into one
 * control-plane node and three small workers with capacity and allocatable
 * resources. Adds what Webernetes does not have: a scheduler that knows
 * resources, the admission plugins ResourceQuota and LimitRange, and a node
 * agent per worker (CPU sharing, OOM killer, eviction).
 */

import { Cluster, getClock, type LatencyProvider, type V1Pod } from "@ngrok/webernetes";
import { TAINTS, TIMINGS, WORKER_ALLOCATABLE, WORKER_CAPACITY } from "../config";
import { APP_IMAGES } from "../images/app-image";
import { KubeSchedulerImage } from "../images/kube-scheduler";
import { NodeAgentImage } from "../images/node-agent";
import { installAdmission, installApiServerFixes, type Policies } from "./admission";
import { MERGE_PATCH, SYSTEM_NAMESPACE, type Taint } from "./k8s";
import { formatCpu, formatMemory } from "./quantity";
import { MASTER_NODE, NODES, WORKER_NODES } from "./topology";

const SEED = 6;

export async function bootCluster(latencyProvider: LatencyProvider, policies: Policies): Promise<Cluster> {
  const cluster = new Cluster({
    nodes: NODES.length,
    seed: SEED,
    latencyProvider,
    kubeletConfiguration: { crashLoopBackOff: { maxContainerRestartPeriodMs: TIMINGS.maxContainerRestartMs } },
  });
  for (const image of [...APP_IMAGES, KubeSchedulerImage, NodeAgentImage]) cluster.registerImage(image);
  await cluster.init();
  await installApiServerFixes(cluster);
  installAdmission(cluster, policies);
  await removeBuiltInScheduler(cluster);
  await configureNodes(cluster);
  await startAddOns(cluster);
  return cluster;
}

/** The Webernetes scheduler knows neither taints nor resources; the showcase brings its own. */
async function removeBuiltInScheduler(cluster: Cluster): Promise<void> {
  await cluster.api.corev1.deleteNamespacedPod({ name: "kube-scheduler", namespace: SYSTEM_NAMESPACE, gracePeriodSeconds: 0 });
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const pods = (await cluster.api.corev1.listNamespacedPod({ namespace: SYSTEM_NAMESPACE })).items;
    if (!pods.some((pod) => pod.metadata?.name === "kube-scheduler")) return;
    await cluster.clock.wait(100);
  }
}

/**
 * Labels and taints like kubeadm sets them, the node's resources like the
 * kubelet reports them, and the node conditions.
 */
async function configureNodes(cluster: Cluster): Promise<void> {
  const now = getClock(cluster.ctx).now();
  const condition = (type: string, status: string, reason: string, message: string) => ({
    type,
    status,
    reason,
    message,
    lastHeartbeatTime: now,
    lastTransitionTime: now,
  });
  const resources = (cpu: number, memory: number) => ({ cpu: formatCpu(cpu), memory: formatMemory(memory), pods: "110" });
  for (const node of NODES) {
    const isMaster = node.role === "control-plane";
    const taints: Taint[] = isMaster ? [{ key: TAINTS.controlPlane, effect: "NoSchedule" }] : [];
    await cluster.api.corev1.patchNode(
      {
        name: node.name,
        body: {
          metadata: {
            labels: {
              "kubernetes.io/hostname": node.name,
              [isMaster ? "node-role.kubernetes.io/control-plane" : "node-role.kubernetes.io/worker"]: "",
            },
          },
          spec: { taints },
          status: {
            capacity: resources(WORKER_CAPACITY.cpu, WORKER_CAPACITY.memory),
            allocatable: resources(WORKER_ALLOCATABLE.cpu, WORKER_ALLOCATABLE.memory),
            conditions: [
              condition("MemoryPressure", "False", "KubeletHasSufficientMemory", "kubelet has sufficient memory available"),
              condition("Ready", "True", "KubeletReady", "kubelet is posting ready status"),
            ],
          },
        },
      },
      MERGE_PATCH,
    );
  }
}

async function startAddOns(cluster: Cluster): Promise<void> {
  const pods: V1Pod[] = [
    systemPod("kube-scheduler", "showcase/kube-scheduler:1.0", MASTER_NODE.name),
    ...WORKER_NODES.map((node) => systemPod(`node-agent-${node.name}`, "showcase/node-agent:1.0", node.name)),
  ];
  for (const pod of pods) {
    await cluster.api.corev1.createNamespacedPod({ namespace: SYSTEM_NAMESPACE, body: pod });
  }
}

function systemPod(name: string, image: string, nodeName: string): V1Pod {
  return {
    metadata: { name, namespace: SYSTEM_NAMESPACE, labels: { component: name, tier: "control-plane" } },
    spec: {
      nodeName,
      containers: [
        {
          name,
          image,
          env: [{ name: "NODE_NAME", valueFrom: { fieldRef: { apiVersion: "v1", fieldPath: "spec.nodeName" } } }],
        },
      ],
    },
  };
}
