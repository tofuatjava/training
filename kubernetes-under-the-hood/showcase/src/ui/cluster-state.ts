/**
 * A live copy of the cluster objects the UI shows, kept up to date by
 * informers (list + watch), exactly like controllers keep their caches.
 */

import type {
  Cluster,
  CoreV1Event,
  KubernetesObject,
  V1Deployment,
  V1EndpointSlice,
  V1Node,
  V1Pod,
  V1ReplicaSet,
  V1Service,
} from "@ngrok/webernetes";
import { APP_NAMESPACE } from "../config";
import { SYSTEM_NAMESPACE } from "../cluster/k8s";

type Listener = () => void;
/** Anything an informer can feed. */
interface Feedable {
  apply(type: "add" | "update" | "delete", object: never): void;
}
type Stoppable = { stop: () => unknown };

const MAX_EVENTS = 400;

class ObjectMap<T extends KubernetesObject> {
  private readonly items = new Map<string, T>();

  apply(type: "add" | "update" | "delete", object: T): void {
    const key = `${object.metadata?.namespace ?? ""}/${object.metadata?.name ?? ""}`;
    if (type === "delete") this.items.delete(key);
    else this.items.set(key, object);
  }

  list(): T[] {
    return [...this.items.values()].sort((a, b) => (a.metadata?.name ?? "").localeCompare(b.metadata?.name ?? ""));
  }
}

export class ClusterState {
  readonly nodes = new ObjectMap<V1Node>();
  readonly pods = new ObjectMap<V1Pod>();
  readonly deployments = new ObjectMap<V1Deployment>();
  readonly replicaSets = new ObjectMap<V1ReplicaSet>();
  readonly services = new ObjectMap<V1Service>();
  readonly endpointSlices = new ObjectMap<V1EndpointSlice>();
  /** Events of the application namespace and of the nodes, oldest first. */
  events: CoreV1Event[] = [];

  private readonly listeners: Listener[] = [];
  private readonly eventListeners: ((event: CoreV1Event) => void)[] = [];
  private readonly informers: Stoppable[] = [];

  constructor(private readonly cluster: Cluster) {}

  start(): void {
    const changed = () => this.notify();
    this.watch("nodes", this.nodes, changed);
    this.watch("pods", this.pods, changed);
    this.watch("deployments", this.deployments, changed, APP_NAMESPACE);
    this.watch("replicasets", this.replicaSets, changed, APP_NAMESPACE);
    this.watch("services", this.services, changed, APP_NAMESPACE);
    this.watch("endpointslices", this.endpointSlices, changed, APP_NAMESPACE);
    this.informers.push(this.cluster.informer("events", (type, event) => this.onEvent(type, event)));
  }

  stop(): void {
    for (const informer of this.informers) void informer.stop();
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

  podsOn(nodeName: string): V1Pod[] {
    return this.pods.list().filter((pod) => pod.spec?.nodeName === nodeName);
  }

  appPods(): V1Pod[] {
    return this.pods.list().filter((pod) => pod.metadata?.namespace === APP_NAMESPACE);
  }

  systemPods(): V1Pod[] {
    return this.pods.list().filter((pod) => pod.metadata?.namespace === SYSTEM_NAMESPACE);
  }

  deployment(name: string): V1Deployment | undefined {
    return this.deployments.list().find((d) => d.metadata?.name === name);
  }

  private watch<R extends "nodes" | "pods" | "deployments" | "replicasets" | "services" | "endpointslices">(
    resource: R,
    target: Feedable,
    changed: Listener,
    namespace?: string,
  ): void {
    this.informers.push(
      this.cluster.informer(
        resource,
        (type, object) => {
          target.apply(type, object as never);
          changed();
        },
        { namespace },
      ),
    );
  }

  private onEvent(type: "add" | "update" | "delete", event: CoreV1Event): void {
    if (type !== "add" || event.metadata?.namespace === SYSTEM_NAMESPACE) return;
    this.events.push(event);
    if (this.events.length > MAX_EVENTS) this.events.shift();
    for (const listener of this.eventListeners) listener(event);
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}
