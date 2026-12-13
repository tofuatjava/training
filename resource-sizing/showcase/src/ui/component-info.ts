/** What each box in the diagram does with resources. Shown when you click it. */

export interface ComponentInfo {
  title: string;
  role: string;
  details: string[];
  /** How the showcase simulates it, where that differs from a real cluster. */
  simulator?: string;
}

export const COMPONENT_INFO: Record<string, ComponentInfo> = {
  apiserver: {
    title: "kube-apiserver with admission",
    role: "Every new pod passes the admission plugins before it is stored. Resources are checked here, at creation time.",
    details: [
      "LimitRanger (mutating): a container without requests or limits gets the defaults of the namespace's LimitRange. The pod gets the annotation kubernetes.io/limit-ranger.",
      "ResourceQuota (validating): adds the pod's requests and limits to what the namespace already uses. Over the quota: the pod is rejected with 403 Forbidden and never stored.",
      "A rejected pod does not exist: it is not Pending, the scheduler never sees it. Only the ReplicaSet notices (event FailedCreate) and retries.",
      "With a quota on requests.cpu, every container must state a CPU request, or it is rejected (must specify requests.cpu).",
    ],
    simulator: "Webernetes has no admission plugins and no ResourceQuota or LimitRange objects. The showcase adds both and hooks them into the API server's pod creation.",
  },
  etcd: {
    title: "etcd",
    role: "Stores every object, including the requests and limits of each container and the quota.",
    details: ["etcd does not know what a pod really uses: usage is measured on the nodes and is never stored in etcd."],
  },
  scheduler: {
    title: "kube-scheduler",
    role: "Places pods on nodes, based on the requests only. It does not know what the pods really use.",
    details: [
      "Filter NodeResourcesFit: the requests of all pods on the node plus this pod's requests must fit into the node's allocatable. Otherwise: Insufficient cpu / Insufficient memory.",
      "Limits play no role in scheduling. The sum of the limits on a node may be far over 100 % (overcommitment).",
      "Score LeastAllocated: of the nodes that fit, the one with the most free CPU and memory wins, so the load spreads.",
      "If no node fits, the pod stays Pending (event FailedScheduling), even if all workers together still have enough room: each pod must fit onto one node.",
    ],
    simulator: "A teaching scheduler written for this showcase. Its events show the filter result and the scores. Preemption (evicting lower-priority pods) is not simulated.",
  },
  "controller-manager": {
    title: "kube-controller-manager",
    role: "The ReplicaSet controller creates the pods of a Deployment, and gets the quota's 'no'.",
    details: [
      "If the API server rejects a pod (quota), the ReplicaSet records FailedCreate and retries with growing back-off (up to about 16 minutes).",
      "kubectl set resources changes the pod template: the Deployment rolls out new pods, the old ones are deleted.",
    ],
    simulator: "So that the lesson does not wait, the showcase asks blocked ReplicaSets to retry at once whenever quota or room is freed.",
  },
  "metrics-server": {
    title: "metrics-server",
    role: "Collects the real CPU and memory use of every container from the kubelets (cAdvisor). kubectl top and the HorizontalPodAutoscaler use it.",
    details: [
      "Compare kubectl top with the requests: the difference is reserved but unused capacity.",
      "Size requests from measured usage (for example the 90th percentile over a week), not from guesses.",
    ],
    simulator: "The usage comes from the showcase's usage model: each app has a profile with idle and load values.",
  },
  kubelet: {
    title: "kubelet",
    role: "Starts the containers with their requests and limits, and protects the node when memory runs out.",
    details: [
      "Translates requests and limits into cgroup settings: CPU weight from the request, CPU quota from the limit, memory.max from the memory limit.",
      "Eviction: when the node's free memory drops below the eviction threshold, it sets MemoryPressure (and the taint node.kubernetes.io/memory-pressure) and evicts pods, first those that use the most above their memory request.",
      "Restarts containers that were killed (OOMKilled) with growing back-off: CrashLoopBackOff.",
    ],
    simulator: "The eviction manager runs in the showcase's node agent, every 0.5 s. Evicted pods are deleted; a real kubelet leaves them as Failed with reason Evicted.",
  },
  kernel: {
    title: "Linux kernel: cgroups",
    role: "Enforces the limits while the containers run.",
    details: [
      "CPU is compressible. If the containers want more CPU than the node has, each gets a share in proportion to its CPU request. A CPU limit caps a container (throttling): it gets slower, but is never killed.",
      "Memory is not compressible. A container that reaches its memory limit is killed by the OOM killer: OOMKilled, exit code 137. Only that container, its neighbours are safe.",
      "A container without memory limit can grow until the whole node runs out of memory. Then the kubelet (or, if it is too slow, the kernel's OOM killer) has to choose victims on the node.",
    ],
    simulator: "Simulated by the showcase's usage model: CPU is shared by weight and capped by the limit; memory grows and is checked against the limit every 0.5 s.",
  },
};
