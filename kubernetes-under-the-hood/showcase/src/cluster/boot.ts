/**
 * Creates the showcase cluster: 6 Webernetes nodes, turned into 3 control-plane
 * nodes and 3 workers, with the showcase's own scheduler, node lifecycle
 * controller and kubelet heartbeats.
 */

import { Cluster, type LatencyProvider, type V1Pod } from "@ngrok/webernetes";
import { LABELS, TAINTS } from "../config";
import { BackendImage } from "../images/backend";
import { DatabaseImage } from "../images/database";
import { FrontendImage, FrontendImageV2 } from "../images/frontend";
import { KubeSchedulerImage } from "../images/kube-scheduler";
import { KubeletHeartbeatImage } from "../images/kubelet-heartbeat";
import { NodeLifecycleControllerImage } from "../images/node-lifecycle-controller";
import { MERGE_PATCH, SYSTEM_NAMESPACE, type Taint } from "./k8s";
import { LEADER_NODE, NODES } from "./topology";

const SEED = 7;

export async function bootCluster(latencyProvider: LatencyProvider): Promise<Cluster> {
  const cluster = new Cluster({ nodes: NODES.length, seed: SEED, latencyProvider });
  for (const image of [FrontendImage, FrontendImageV2, BackendImage, DatabaseImage, KubeSchedulerImage, NodeLifecycleControllerImage, KubeletHeartbeatImage]) {
    cluster.registerImage(image);
  }
  await cluster.init();
  await removeBuiltInScheduler(cluster);
  await assignNodeRoles(cluster);
  await startControlPlaneAddOns(cluster);
  return cluster;
}

/** The Webernetes scheduler ignores taints and node readiness; the showcase brings its own. */
async function removeBuiltInScheduler(cluster: Cluster): Promise<void> {
  await cluster.api.corev1.deleteNamespacedPod({ name: "kube-scheduler", namespace: SYSTEM_NAMESPACE, gracePeriodSeconds: 0 });
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const pods = (await cluster.api.corev1.listNamespacedPod({ namespace: SYSTEM_NAMESPACE })).items;
    if (!pods.some((pod) => pod.metadata?.name === "kube-scheduler")) return;
    await cluster.clock.wait(100);
  }
}

/** Labels like kubeadm sets them, and the taint that keeps applications off the control plane. */
async function assignNodeRoles(cluster: Cluster): Promise<void> {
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
              [isMaster ? LABELS.controlPlaneRole : LABELS.workerRole]: "",
            },
          },
          spec: { taints },
        },
      },
      MERGE_PATCH,
    );
  }
}

async function startControlPlaneAddOns(cluster: Cluster): Promise<void> {
  const pods: V1Pod[] = [
    systemPod("kube-scheduler", "showcase/kube-scheduler:1.0", LEADER_NODE.name),
    systemPod("node-lifecycle-controller", "showcase/node-lifecycle-controller:1.0", LEADER_NODE.name),
    ...NODES.map((node) => systemPod(`kubelet-heartbeat-${node.name}`, "showcase/kubelet-heartbeat:1.0", node.name)),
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
