/**
 * Watches etcd directly. Every object the API server stores ends up here
 * under /registry/<resource>/<namespace>/<name>, so this shows the real state
 * of the cluster, and every single write.
 */

import type { Cluster } from "@ngrok/webernetes";

export const REGISTRY_PREFIX = "/registry/";

export interface EtcdEntry {
  key: string;
  value: string;
  modRevision: number;
  version: number;
}

export interface EtcdWrite {
  op: "put" | "delete";
  key: string;
  revision: number;
  previous: Record<string, unknown> | undefined;
  current: Record<string, unknown> | undefined;
}

type Listener = (write: EtcdWrite) => void;

interface RawKeyValue {
  key: { toString(): string };
  value: { toString(): string };
  mod_revision: string;
  version: string;
}

export class EtcdObserver {
  readonly entries = new Map<string, EtcdEntry>();
  revision = 0;
  private readonly listeners: Listener[] = [];

  constructor(private readonly cluster: Cluster) {}

  async start(): Promise<void> {
    const initial = await this.cluster.etcd.getAll().prefix(REGISTRY_PREFIX).exec();
    for (const kv of initial.kvs as unknown as RawKeyValue[]) this.store(kv);
    const watcher = await this.cluster.etcd.watch().prefix(REGISTRY_PREFIX).create();
    watcher.on("put", (kv: unknown) => this.onPut(kv as RawKeyValue));
    watcher.on("delete", (kv: unknown) => this.onDelete(kv as RawKeyValue));
  }

  onWrite(listener: Listener): void {
    this.listeners.push(listener);
  }

  private onPut(kv: RawKeyValue): void {
    const key = kv.key.toString();
    const previous = parse(this.entries.get(key)?.value);
    const entry = this.store(kv);
    this.emit({ op: "put", key, revision: entry.modRevision, previous, current: parse(entry.value) });
  }

  private onDelete(kv: RawKeyValue): void {
    const key = kv.key.toString();
    const previous = parse(this.entries.get(key)?.value);
    this.entries.delete(key);
    this.revision = Math.max(this.revision, Number(kv.mod_revision) || this.revision + 1);
    this.emit({ op: "delete", key, revision: this.revision, previous, current: undefined });
  }

  private store(kv: RawKeyValue): EtcdEntry {
    const entry: EtcdEntry = {
      key: kv.key.toString(),
      value: kv.value.toString(),
      modRevision: Number(kv.mod_revision),
      version: Number(kv.version),
    };
    this.entries.set(entry.key, entry);
    this.revision = Math.max(this.revision, entry.modRevision);
    return entry;
  }

  private emit(write: EtcdWrite): void {
    for (const listener of this.listeners) listener(write);
  }
}

function parse(value: string | undefined): Record<string, unknown> | undefined {
  if (!value) return undefined;
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/** /registry/pods/shop/web-1 → { resource: "pods", namespace: "shop", name: "web-1" } */
export function parseKey(key: string): { resource: string; namespace?: string; name: string } {
  const parts = key.slice(REGISTRY_PREFIX.length).split("/");
  if (parts[0].includes(".")) parts.shift(); // API group, e.g. discovery.k8s.io
  const [resource, ...rest] = parts;
  return rest.length >= 2 ? { resource, namespace: rest[0], name: rest.slice(1).join("/") } : { resource, name: rest[0] ?? "" };
}
