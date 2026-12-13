/**
 * The manifests as `kubectl apply` would send them: a Deployment (and for
 * frontend and catalog a Service) per app, the namespaces, a ResourceQuota
 * and a LimitRange.
 */

import type { ClusterApplyResource } from "@ngrok/webernetes";
import { APPS, FRONTEND_NODE_PORT, type AppName, type ResourceText } from "../config";
import type { LimitRange, QuotaResource, ResourceQuota } from "../cluster/admission";
import { SHOP } from "../config";

const NODE_NAME_ENV = {
  name: "NODE_NAME",
  valueFrom: { fieldRef: { apiVersion: "v1", fieldPath: "spec.nodeName" } },
};

export function namespace(name: string): ClusterApplyResource {
  return { apiVersion: "v1", kind: "Namespace", metadata: { name } };
}

/** What `kubectl apply -f <app>.yaml` sends. */
export function appManifests(app: AppName): ClusterApplyResource[] {
  return APPS[app].service ? [deployment(app), service(app)] : [deployment(app)];
}

export function resourcesSection(requests?: ResourceText, limits?: ResourceText): Record<string, ResourceText> | undefined {
  if (!requests && !limits) return undefined;
  return { ...(requests ? { requests } : {}), ...(limits ? { limits } : {}) };
}

function deployment(app: AppName): ClusterApplyResource {
  const spec = APPS[app];
  const resources = resourcesSection(spec.requests, spec.limits);
  const env = [NODE_NAME_ENV, ...Object.entries(spec.env ?? {}).map(([name, value]) => ({ name, value }))];
  return {
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: { name: app, namespace: spec.namespace, labels: { app } },
    spec: {
      replicas: spec.replicas,
      strategy:
        spec.strategy === "Recreate" ? { type: "Recreate" } : { type: "RollingUpdate", rollingUpdate: { maxSurge: 1, maxUnavailable: 0 } },
      selector: { matchLabels: { app } },
      template: {
        metadata: { labels: { app } },
        spec: {
          containers: [
            {
              name: app,
              image: spec.image,
              env,
              ports: [{ containerPort: spec.port }],
              ...(resources ? { resources } : {}),
            },
          ],
        },
      },
    },
  };
}

function service(app: AppName): ClusterApplyResource {
  const spec = APPS[app];
  const external = spec.service === "NodePort";
  return {
    apiVersion: "v1",
    kind: "Service",
    metadata: { name: app, namespace: spec.namespace },
    spec: {
      type: external ? "NodePort" : "ClusterIP",
      selector: { app },
      ports: [
        external
          ? { port: 80, targetPort: spec.port, nodePort: FRONTEND_NODE_PORT, protocol: "TCP" }
          : { port: spec.port, targetPort: spec.port, protocol: "TCP" },
      ],
    },
  };
}

/** The quota the shop team got: 3 CPUs. Too small, as it will turn out. */
export const SMALL_QUOTA: Record<QuotaResource, string> = {
  "requests.cpu": "3",
  "requests.memory": "6Gi",
  "limits.cpu": "6",
  "limits.memory": "12Gi",
  pods: "20",
};

/** Raised "to be safe": more than the whole cluster has (5.4 CPUs, 10.5Gi). */
export const LARGE_QUOTA: Record<QuotaResource, string> = {
  "requests.cpu": "10",
  "requests.memory": "20Gi",
  "limits.cpu": "20",
  "limits.memory": "40Gi",
  pods: "50",
};

export function resourceQuota(hard: Record<QuotaResource, string>): ResourceQuota {
  return { apiVersion: "v1", kind: "ResourceQuota", metadata: { name: "compute-quota", namespace: SHOP }, spec: { hard: { ...hard } } };
}

export const limitRange: LimitRange = {
  apiVersion: "v1",
  kind: "LimitRange",
  metadata: { name: "container-defaults", namespace: SHOP },
  spec: {
    limits: [
      {
        type: "Container",
        defaultRequest: { cpu: "100m", memory: "128Mi" },
        default: { cpu: "500m", memory: "512Mi" },
      },
    ],
  },
};
