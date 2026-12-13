/** What each box in the diagram is. Shown when you click it. */

export interface ComponentInfo {
  title: string;
  role: string;
  details: string[];
  /** How the showcase simulates it, where that differs from a real cluster. */
  simulator?: string;
}

export const COMPONENT_INFO: Record<string, ComponentInfo> = {
  kubectl: {
    title: "kubectl (you)",
    role: "The command line client. It only talks to the API server, never to nodes or containers.",
    details: [
      "Every command becomes an HTTP request to the API server: create, read, update, delete or watch an object.",
      "kubectl apply sends the desired state. It does not start anything itself; controllers do the work afterwards.",
      "In an HA cluster, kubectl connects to a load balancer in front of all API servers.",
    ],
  },
  users: {
    title: "Users",
    role: "Browsers that use the shop. They reach the cluster through an external load balancer.",
    details: [
      "The load balancer sends each request to NodePort 30080 on one of the Ready workers.",
      "From there, kube-proxy's rules forward it to one of the Service's ready pods, on any node.",
    ],
    simulator: "Requests start at the simulator's network origin and are shown as coming from here.",
  },
  apiserver: {
    title: "kube-apiserver",
    role: "The front door of the cluster. The only component that reads and writes etcd.",
    details: [
      "Checks every request: authentication, authorization (RBAC), admission, validation.",
      "Stores objects in etcd and tells everyone who watches about each change (watch).",
      "Stateless: all three API servers run at the same time (active/active) behind a load balancer.",
      "Components never talk to each other directly. They all talk to the API server.",
    ],
    simulator: "Webernetes runs one API server in the browser. The diagram spreads calls over the three API servers like a load balancer would.",
  },
  etcd: {
    title: "etcd",
    role: "The cluster's database: a consistent key-value store for all objects.",
    details: [
      "Every object lives under a key like /registry/pods/shop/frontend-…, see the etcd tab.",
      "Every write increases the revision number. Watches deliver changes in revision order.",
      "Three members use the Raft protocol: the leader writes, the followers copy. A write counts when a majority (2 of 3) has it, so one master may fail.",
      "Back up etcd and you have backed up the cluster's state.",
    ],
    simulator: "The etcd tab shows the simulator's real etcd. Replication to the followers is only drawn.",
  },
  scheduler: {
    title: "kube-scheduler",
    role: "Decides on which node a new pod runs. It does not start the pod.",
    details: [
      "Watches for pods without spec.nodeName.",
      "1. Filter: drops nodes the pod cannot run on: NotReady, cordoned, or with a taint the pod does not tolerate (the masters).",
      "2. Score: ranks the remaining nodes. Here: fewest pods wins (spreads the load).",
      "Writes a Binding (sets spec.nodeName). The kubelet of that node takes over.",
      "Only one scheduler is active (leader election). The others are on standby.",
    ],
    simulator: "A teaching scheduler written for this showcase. Its events explain each decision.",
  },
  "controller-manager": {
    title: "kube-controller-manager",
    role: "Runs the controllers: loops that compare desired with actual state and fix the difference.",
    details: [
      "deployment-controller: Deployment → ReplicaSets (and rolling updates).",
      "replicaset-controller: keeps the number of pods equal to replicas, creates and deletes pods.",
      "endpointslice-controller: keeps the list of ready pods behind each Service up to date.",
      "node-lifecycle-controller: marks nodes without heartbeat NotReady and evicts their pods.",
      "garbage-collector, namespace-controller: clean up objects whose owner is gone.",
      "Only one instance is active (leader election). The others are on standby.",
    ],
    simulator: "Webernetes provides the deployment, replicaset, endpointslice, garbage and namespace controllers; the showcase adds the node lifecycle controller.",
  },
  kubelet: {
    title: "kubelet",
    role: "The node agent. Runs the pods that are assigned to its node.",
    details: [
      "Watches for pods with spec.nodeName = its node, and starts their containers through the container runtime.",
      "Runs the probes: readiness (may the pod get traffic?) and liveness (restart the container?).",
      "Restarts failed containers itself, without asking anyone: the pod keeps its name, RESTARTS goes up.",
      "Reports pod status and sends a heartbeat for its node. No heartbeat: the node becomes NotReady.",
    ],
    simulator: "The heart pulses on each heartbeat (every 2 s here, 10 s by default).",
  },
  "kube-proxy": {
    title: "kube-proxy",
    role: "Makes Services work on every node.",
    details: [
      "Watches Services and EndpointSlices.",
      "Programs rules (iptables/IPVS) that send traffic for a Service's IP or NodePort to one of its ready pods.",
      "Traffic itself does not pass through the kube-proxy process; it passes through the rules it wrote.",
    ],
    simulator: "Webernetes has one kube-proxy for the whole simulated network. The diagram shows it on each node.",
  },
  coredns: {
    title: "CoreDNS",
    role: "The cluster DNS server (an add-on, running as pods).",
    details: [
      "Resolves Service names such as db.shop.svc.cluster.local to the Service's cluster IP.",
      "That is how the frontend finds the backend, and the backend the db, without knowing any pod IP.",
    ],
  },
};
