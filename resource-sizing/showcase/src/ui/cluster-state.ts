/**
 * A live copy of the cluster objects the UI shows, kept up to date by
 * informers (list + watch), exactly like controllers keep their caches.
 */

import type { Cluster, CoreV1Event, KubernetesObject, V1Deployment, V1Node, V1Pod, V1ReplicaSet } from "@ngrok/webernetes";
import { APP_NAMESPACES } from "../config";
import { isTerminal } from "../cluster/k8s";

type Listener = () => void;
interface Feedable {
  apply(type: "add" | "update" | "delete", object: never): void;
}

const MAX_EVENTS = 400;

class ObjectMap<T extends KubernetesObject> {
  private readonly items = new Map<string, T>();

  apply(type: "add" | "update" | "delete", object: T): void {
    const key = `${object.metadata?.namespace ?? ""}/${object.metadata?.name ?? ""}`;
    if (type === "delete") this.items.delete(key);
    else this.items.set(key, object);
  }

  list(): T[] {
    return [...this.items.values()].sort(
      (a, b) => (a.metadata?.namespace ?? "").localeCompare(b.metadata?.namespace ?? "") || (a.metadata?.name ?? "").localeCompare(b.metadata?.name ?? ""),
    );
  }
}

const isAppObject = (object: KubernetesObject) => (APP_NAMESPACES as readonly string[]).includes(object.metadata?.namespace ?? "");

export class ClusterState {
  readonly nodes = new ObjectMap<V1Node>();
  readonly pods = new ObjectMap<V1Pod>();
  readonly deployments = new ObjectMap<V1Deployment>();
  readonly replicaSets = new ObjectMap<V1ReplicaSet>();
  /** Events of the application namespaces and of the nodes, oldest first. */
  events: CoreV1Event[] = [];

  private readonly listeners: Listener[] = [];
  private readonly eventListeners: ((event: CoreV1Event) => void)[] = [];

  constructor(private readonly cluster: Cluster) {}

  start(): void {
    const changed = () => this.notify();
    this.watch("nodes", this.nodes, changed);
    this.watch("pods", this.pods, changed);
    this.watch("deployments", this.deployments, changed);
    this.watch("replicasets", this.replicaSets, changed);
    this.cluster.informer("events", (type, event) => this.onEvent(type, event));
  }

  onChange(listener: Listener): void {
    this.listeners.push(listener);
  }

  onNewEvent(listener: (event: CoreV1Event) => void): void {
    this.eventListeners.push(listener);
  }

  node(name: string): V1Node | undefined {
    return this.nodes.list().find((node) => node.metadata?.name === name);
  }

  /** Pods of the two app namespaces that are not finished. */
  appPods(): V1Pod[] {
    return this.pods.list().filter((pod) => isAppObject(pod) && !isTerminal(pod));
  }

  appPodsOn(nodeName: string): V1Pod[] {
    return this.appPods().filter((pod) => pod.spec?.nodeName === nodeName);
  }

  appDeployments(): V1Deployment[] {
    return this.deployments.list().filter(isAppObject);
  }

  appReplicaSets(): V1ReplicaSet[] {
    return this.replicaSets.list().filter(isAppObject);
  }

  deployment(name: string): V1Deployment | undefined {
    return this.appDeployments().find((d) => d.metadata?.name === name);
  }

  /** The newest event of this object with one of the given reasons. */
  lastEvent(kind: string, name: string | undefined, reasons: string[]): CoreV1Event | undefined {
    for (let i = this.events.length - 1; i >= 0; i -= 1) {
      const event = this.events[i];
      if (event.involvedObject?.kind === kind && event.involvedObject?.name === name && reasons.includes(event.reason ?? "")) return event;
    }
    return undefined;
  }

  private watch<R extends "nodes" | "pods" | "deployments" | "replicasets">(resource: R, target: Feedable, changed: Listener): void {
    this.cluster.informer(resource, (type, object) => {
      target.apply(type, object as never);
      changed();
    });
  }

  private onEvent(type: "add" | "update" | "delete", event: CoreV1Event): void {
    if (type !== "add" || event.metadata?.namespace === "kube-system") return;
    this.events.push(event);
    if (this.events.length > MAX_EVENTS) this.events.shift();
    for (const listener of this.eventListeners) listener(event);
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}
