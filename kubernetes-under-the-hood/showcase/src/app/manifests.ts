/**
 * The manifests of the shop, as `kubectl apply` would send them:
 * frontend → backend → db, each a Deployment with a Service of the same name.
 */

import type { ClusterApplyResource } from "@ngrok/webernetes";
import { APP_NAMESPACE, FRONTEND_NODE_PORT, TIERS, type Tier } from "../config";

export const FRONTEND_IMAGE_V1 = "shop/frontend:1.0";
export const FRONTEND_IMAGE_V2 = "shop/frontend:2.0";

const IMAGES: Record<Tier, string> = {
  frontend: FRONTEND_IMAGE_V1,
  backend: "shop/backend:1.0",
  db: "shop/database:1.0",
};

const NODE_NAME_ENV = {
  name: "NODE_NAME",
  valueFrom: { fieldRef: { apiVersion: "v1", fieldPath: "spec.nodeName" } },
};

export const namespace: ClusterApplyResource = {
  apiVersion: "v1",
  kind: "Namespace",
  metadata: { name: APP_NAMESPACE },
};

/** What `kubectl apply -f <tier>.yaml` sends: the Deployment and the Service of one tier. */
export function tierManifests(tier: Tier): ClusterApplyResource[] {
  return [deployment(tier), service(tier)];
}

function deployment(tier: Tier): ClusterApplyResource {
  const port = TIERS[tier].port;
  return {
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: { name: tier, namespace: APP_NAMESPACE, labels: { app: tier } },
    spec: {
      replicas: TIERS[tier].replicas,
      strategy: { type: "RollingUpdate", rollingUpdate: { maxSurge: 1, maxUnavailable: 0 } },
      selector: { matchLabels: { app: tier } },
      template: {
        metadata: { labels: { app: tier } },
        spec: {
          containers: [
            {
              name: tier,
              image: IMAGES[tier],
              env: [NODE_NAME_ENV],
              ports: [{ containerPort: port }],
              readinessProbe: { httpGet: { path: "/readyz", port }, periodSeconds: 2, failureThreshold: 1 },
              livenessProbe: { httpGet: { path: "/livez", port }, periodSeconds: 2, failureThreshold: 2 },
            },
          ],
        },
      },
    },
  };
}

/** The frontend is reachable from outside (NodePort), the other tiers only inside the cluster (ClusterIP). */
function service(tier: Tier): ClusterApplyResource {
  const port = TIERS[tier].port;
  const external = tier === "frontend";
  return {
    apiVersion: "v1",
    kind: "Service",
    metadata: { name: tier, namespace: APP_NAMESPACE },
    spec: {
      type: external ? "NodePort" : "ClusterIP",
      selector: { app: tier },
      ports: [
        external
          ? { port: 80, targetPort: port, nodePort: FRONTEND_NODE_PORT, protocol: "TCP" }
          : { port, targetPort: port, protocol: "TCP" },
      ],
    },
  };
}
