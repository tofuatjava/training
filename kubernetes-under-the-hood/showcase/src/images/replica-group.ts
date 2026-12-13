/**
 * Synchronous replication between the database replicas. In a real database
 * this runs over the network (e.g. PostgreSQL streaming replication); here
 * all replicas run in the same browser tab, so they share this object.
 */

export interface Replica {
  /** The pod the replica runs in. A restarted container is a new replica in the same pod. */
  readonly pod: string;
  orders: number;
  /** The pod the data was copied from, or undefined if this replica started empty. */
  readonly copiedFrom?: string;
}

export class ReplicaGroup {
  private readonly members = new Set<Replica>();

  get size(): number {
    return this.members.size;
  }

  join(pod: string): Replica {
    const [source] = this.members;
    const replica: Replica = source ? { pod, orders: source.orders, copiedFrom: source.pod } : { pod, orders: 0 };
    this.members.add(replica);
    return replica;
  }

  leave(replica: Replica): void {
    this.members.delete(replica);
  }

  /** Stores the next order on the given replica and on all the others. Returns its number. */
  write(replica: Replica): number {
    const order = replica.orders + 1;
    for (const member of this.members) member.orders = order;
    return order;
  }
}
