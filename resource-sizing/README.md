# 6. Resource sizing

A container gets CPU and memory from the node it runs on, and a node has only so much of both.
This step shows how Kubernetes divides them: with **requests** and **limits** per container, a
**ResourceQuota** per namespace and the **scheduler**, which fills the nodes. You watch a small
cluster with 3 workers fill up, see what happens when a budget or a node is full, make room
by right-sizing, and meet the **noisy neighbour**: a pod with limits that are too high, or not set
at all, which slows down everything next to it.

Like [step 0](../kubernetes-under-the-hood/README.md), the cluster runs completely in your browser
on the simulator [Webernetes](https://github.com/ngrok/webernetes). The showcase adds what
Webernetes lacks for this topic: quota and LimitRange admission, a resource-aware scheduler, CPU
and memory usage, CPU throttling, OOM kills and eviction. The [k8s/](k8s/) folder holds the same
experiments as real manifests for Minikube.

## Start the showcase

### In a container

```bash
cd training/resource-sizing
podman build -t resource-sizing .
podman run -d --name showcase -p 8080:8080 resource-sizing
```

Open <http://localhost:8080> or <http://localhost:8080/?autoplay>. Stop it with
`podman rm -f showcase`. The [Containerfile](Containerfile) works exactly as in
[step 0](../kubernetes-under-the-hood/README.md#in-a-container): Node.js builds the page, a
hardened NGINX serves it.

### With Node.js

You need [Node.js](https://nodejs.org/) 20 or newer.

```bash
cd showcase
npm install
npm run dev
```

Open <http://localhost:5175>.

| URL | What happens |
|-----|--------------|
| `http://localhost:5175` | You go through the lesson yourself, step by step |
| `http://localhost:5175/?autoplay` | The lesson plays by itself in about 6 minutes. Good for a projector |

**Reset** reloads the page and starts a fresh cluster. **Pause** stops the cluster clock.

## The screen

![The showcase in step 8: the report-builder without a CPU limit slows down the frontend next to it](showcase-overview.png)

| Area | What it shows |
|------|---------------|
| **Left: lesson** | The steps with a short explanation and buttons. Each button runs a `kubectl` command |
| **Left: terminal** | The command and its output, e.g. `kubectl describe node`, `kubectl top pods` or a rejection by the quota |
| **Centre: control plane** | The components that decide about resources: API server (admission), scheduler, controller manager, metrics server |
| **Centre: workers** | Per worker a CPU and a RAM bar. The coloured segments are the **requests** of the pods (what the scheduler counts), the black line is what is **really used**, the red line on RAM is the eviction threshold. Below: the limit total, and per pod requests, limits, QoS class and usage |
| **Centre: budget** | The ResourceQuota (used / hard), the cluster (requested and used / allocatable) and every Deployment with the reason why pods are missing |
| **Centre: user traffic** | Requests to the frontend, which calls the catalog. Response time per pod: a slow pod is a sign of a noisy neighbour |
| **Right: Activity** | The events: `FailedCreate`, `FailedScheduling`, `OOMKilling`, `Evicted`, … |
| **Right: kubectl get** | pods, deployments, replicasets, nodes, quota and limits |

Click a **pod** to describe it, delete it or scale its Deployment. Click a **worker's name** for
`kubectl describe node` and `kubectl top nodes`.

## The cluster and the application

3 workers, each with a capacity of 2 CPU and 4 GiB. The OS and the kubelet keep a part for
themselves (`system-reserved`, `kube-reserved`), so the **allocatable** is 1.8 CPU and 3.5 GiB per
worker, **5.4 CPU and 10.5 GiB** in total. A master runs the control plane and is tainted, so no app
pods run there.

A web shop runs in the namespace `shop`, and a report job runs in `analytics`:

| Deployment | Replicas | Requests | Limits | Really uses | Purpose in the lesson |
|------------|----------|----------|--------|-------------|-----------------------|
| `frontend` | 3 | — | — | 20m, under load 400m / 110Mi | Has no resources: rejected by the quota, then gets defaults from the LimitRange |
| `catalog` | 2 | 250m / 256Mi | 500m / 512Mi | 30m–150m / 200Mi | Well sized |
| `search` | 2 | 1 / 1.5Gi | 1.5 / 2Gi | 150m / 700Mi | **Oversized**: reserves far more than it uses |
| `cart` | 2 | 250m / 256Mi | 500m / 512Mi | 50m / 150Mi | Does not fit into the small quota |
| `recommendation` | 1 | 1.2 / 1Gi | 1.5 / 1.5Gi | 600m / 800Mi | The new service that finds no node |
| `report-builder` (`analytics`) | 1 | 1 / 512Mi | none | idle 20m; `busy` 3 CPU; `leak` +150 MiB/s | The noisy neighbour |

## The lesson

The lesson follows the three parts of the topic.

### Part 1: requests, limits and the ResourceQuota

| # | Step | What you see |
|---|------|--------------|
| 1 | A small cluster | Capacity versus allocatable, requests versus limits, the QoS classes Guaranteed, Burstable and BestEffort |
| 2 | A budget for the team | `ResourceQuota` with 3 CPU / 6 GiB requests for `shop`. The frontend has no resources and is **rejected**: `must specify limits.cpu ... requests.memory`. The ReplicaSet reports `FailedCreate`, the Deployment stays at 0/3. A `LimitRange` adds defaults (100m / 128Mi, limits 500m / 512Mi), and the pods are created |
| 3 | Fill the budget | catalog and search fit; the quota is at 2.8 of 3 CPU. cart (2 × 250m) is **rejected**: `exceeded quota: compute-quota, requested: requests.cpu=250m, used: requests.cpu=2800m, limited: requests.cpu=3`. The nodes still have plenty of room. **The quota is too small** |
| 4 | Quota too small, quota too large | Raise the quota to 10 CPU: cart starts. Scale search to 4: the quota says yes, but a new search pod finds no worker with 1 free CPU and stays **Pending**: `0/4 nodes are available: ... 3 Insufficient cpu`. The quota (10 CPU) is larger than the cluster (5.4 CPU): **the quota no longer protects anything**. Back to 2 replicas |

### Part 2: not enough room on the workers

| # | Step | What you see |
|---|------|--------------|
| 5 | A new service does not fit | `recommendation` asks for 1.2 CPU. No worker has that much **unrequested** CPU left, so the pod stays Pending, although `kubectl top` shows that the nodes are almost idle. The scheduler counts requests, not usage |
| 6 | Right-size the requests | search requests 1 CPU and uses 150m. `kubectl set resources` sets it to 250m / 768Mi (limits 500m / 1Gi), cart to 100m / 192Mi. The rolling update frees 1.8 CPU, and the recommendation pod is scheduled at once |

### Part 3: the noisy neighbour

| # | Step | What you see |
|---|------|--------------|
| 7 | Noisy neighbour: CPU | Traffic is on. The report-builder (request 1 CPU, **no limit**) switches to `busy` and takes every free CPU cycle on its worker. The frontend pod on the same worker gets only its small share: its response time rises from 60 ms to over 150 ms. The pods on the other workers stay fast |
| 8 | Limits against the noisy neighbour | A limit of `cpu: 4` is **too high**: the node has only 1.8 CPU, so nothing changes. `cpu: 1` (= its request) throttles the report and the frontend is fast again. The other way: give the frontend a real request (400m), so it gets its share under contention |
| 9 | Noisy neighbour: memory | The report leaks memory without a limit. The node's free memory falls below the eviction threshold: `MemoryPressure`, the node is tainted, and the kubelet **evicts** the pod that uses most above its request. With `limits.memory: 1Gi` only the container itself is killed: `OOMKilled`, exit code 137, `CrashLoopBackOff`. The neighbours are not touched |
| 10 | Sizing rules | A summary: what happens when each number is too low, too high or missing |

### Too small, too large, missing

| Setting | Too small | Too large | Not set |
|---------|-----------|-----------|---------|
| **CPU request** | Pod loses against neighbours under contention (step 8) | Reserves capacity that nobody uses; new pods are Pending (steps 4–6) | BestEffort: gets almost nothing under contention; scheduler counts it as 0 |
| **Memory request** | Evicted first under memory pressure (step 9) | As for CPU: wasted, others stay Pending | BestEffort: evicted first |
| **CPU limit** | Throttled, slow, although the node is idle | No protection: same as no limit (step 8) | Can take every free CPU cycle on the node (step 7) |
| **Memory limit** | `OOMKilled` during normal work, CrashLoopBackOff | No protection: the node runs out of memory, the kubelet evicts pods | Same as too large (step 9) |
| **ResourceQuota** | Deployments are rejected although the nodes have room (step 3) | Larger than the cluster: the scheduler, not the quota, says no (step 4) | One team can take the whole cluster |

Rules of thumb:

- Set the **requests** from measurements (e.g. the 90th percentile of the usage over several days), not
  from guesses. This keeps them from being too high or too low.
- Always set a **memory limit**. Memory cannot be throttled, only killed.
- A **CPU limit** protects the neighbours, but throttles the pod even on an idle node. Many teams
  set CPU requests carefully and either no CPU limit or a generous one. Then decide which risk
  you accept.
- Give every namespace a **LimitRange** with defaults when it has a quota, and make the sum of
  all quotas fit the cluster.

## On a real cluster

The [k8s/](k8s/) folder repeats the experiments with real objects. They need about 2 CPU and a
metrics server (`minikube addons enable metrics-server`). See the
[Minikube appendix](../README.md#appendix-minikube-on-podman-in-wsl).

| File | What it shows |
|------|---------------|
| [namespace.yaml](k8s/namespace.yaml), [quota.yaml](k8s/quota.yaml) | The namespace `sizing` with a small quota: 1 CPU / 1 GiB requests, 2 CPU / 2 GiB limits |
| [unsized.yaml](k8s/unsized.yaml) | A Deployment without resources: `FailedCreate ... must specify limits.cpu ...` |
| [limitrange.yaml](k8s/limitrange.yaml) | Defaults, so pods without resources pass the quota |
| [web.yaml](k8s/web.yaml) | 200m / 128Mi, limits 400m / 256Mi. Scale it to 6: the 6th pod exceeds `limits.cpu` |
| [too-big.yaml](k8s/too-big.yaml) | Requests more CPU than the node has: `Pending`, `Insufficient cpu` |
| [cpu-hog.yaml](k8s/cpu-hog.yaml) | Burns 2 cores without a CPU limit (in `default`, outside the LimitRange). `kubectl top` shows 2000m, after `--limits=cpu=500m` about 500m |
| [memory-leak.yaml](k8s/memory-leak.yaml) | Allocates 20 MiB/s with a limit of 256Mi: `OOMKilled` after about 12 s, exit code 137 |

```bash
cd training/resource-sizing/k8s
kubectl apply -f namespace.yaml -f quota.yaml
kubectl apply -f unsized.yaml
kubectl get events -n sizing --field-selector reason=FailedCreate
kubectl apply -f limitrange.yaml
kubectl rollout restart -n sizing deployment unsized      # the pods now get the defaults
kubectl delete -n sizing deployment unsized

kubectl apply -f web.yaml
kubectl scale -n sizing deployment web --replicas=6
kubectl describe resourcequota -n sizing                  # 5 pods, limits.cpu 2/2
kubectl get events -n sizing --field-selector reason=FailedCreate

kubectl apply -f too-big.yaml
kubectl describe pod -n default -l app=too-big            # FailedScheduling: Insufficient cpu

kubectl apply -f cpu-hog.yaml
kubectl top pods -n default                               # about 2000m
kubectl set resources -n default deployment cpu-hog --limits=cpu=500m,memory=64Mi
kubectl top pods -n default                               # about 500m (after up to a minute)

kubectl apply -f memory-leak.yaml
kubectl get pods -n sizing -w                             # OOMKilled, CrashLoopBackOff
kubectl describe pod -n sizing -l app=memory-leak         # Last State: OOMKilled, Exit Code 137
```

What you will notice on a real cluster:

- **Rootless Minikube reports the host's CPUs** as the node's capacity, not the `--cpus` you
  started it with. Look at `kubectl describe node` and adjust the CPU in `too-big.yaml`.
- After you free quota (scale down, delete a pod), the ReplicaSet does not retry at once: it
  waits with an exponential backoff, up to several minutes. `kubectl scale` or
  `kubectl rollout restart` makes it try again. The showcase retries immediately.
- A pod counts against the quota until it is **completely gone**, also while it is Terminating.
- In the quota above, `limits.cpu` runs out before `requests.cpu`: every limit in the quota
  is a budget of its own.
- The pods that `sleep` or loop run as PID 1 and ignore `SIGTERM`, so the manifests set
  `terminationGracePeriodSeconds: 1`.

Clean up:

```bash
kubectl delete -n default -f too-big.yaml -f cpu-hog.yaml
kubectl delete -f namespace.yaml
```

## How the simulation maps to a real cluster

| In the showcase | In a real cluster |
|-----------------|-------------------|
| The admission plugins `LimitRanger` and `ResourceQuota` run in the API server. The showcase hooks them into Webernetes' pod store | The same checks with the same messages, as admission plugins in kube-apiserver |
| The scheduler filters with `NodeResourcesFit` and the taints, and scores with `LeastAllocated` | The same plugins, among many others (affinity, topology spread, …). A pod without requests is scored as 100m / 200Mi |
| CPU is shared like the Linux CFS scheduler: by the requests as weights, capped by the limits | cgroup `cpu.weight` from the requests, `cpu.max` from the limits. Throttling is measured in periods of 100 ms |
| The usage comes from a model per app (idle, under load, leaking) | cAdvisor measures it; `kubectl top` shows a 15–30 s average from the metrics server |
| An OOM kill happens as soon as the usage exceeds the limit | The kernel kills the process when the cgroup cannot reclaim memory any more |
| An evicted pod is deleted at once and replaced | It stays in the API as `Failed` with reason `Evicted` until it is cleaned up |
| No priority classes, no preemption | A pod with a higher PriorityClass can evict lower ones to get scheduled |
| No Vertical Pod Autoscaler, no Horizontal Pod Autoscaler | The VPA can suggest or set requests; the HPA adds replicas on load |

Timings are shorter than in a real cluster ([showcase/src/config.ts](showcase/src/config.ts)):

| Setting | Showcase | Real default |
|---------|----------|--------------|
| ReplicaSet retry after a quota rejection | at once | exponential backoff, up to several minutes |
| Scheduler retry of a Pending pod | 0.4 s | 1–10 s backoff, or when the cluster changes |
| Usage measured | every 0.5 s | every 15 s (metrics server) |
| MemoryPressure stays on after recovery | 6 s | 5 min (`evictionPressureTransitionPeriod`) |
| Longest CrashLoopBackOff wait | 20 s | 5 min |

## Exercises

1. Before step 2, calculate whether shop fits into a quota of 3 CPU with all five Deployments.
   Which one fails first, and with which message?
2. In step 2, apply the LimitRange first and then the quota. Is the frontend still rejected?
   Why does `kubectl get deployment frontend -o yaml` show no resources, but the pod has them?
3. In step 4, which quota for `requests.cpu` would be "right" for this cluster? What would you do with
   a second team?
4. In step 5, the cluster has more than 1.2 CPU unrequested in total. Why is the recommendation pod
   still Pending? Find the free CPU per worker with `kubectl describe node`.
5. Right-size search with a request that is **too small** (e.g. 50m). What happens when the report
   becomes busy on the same worker?
6. Give the report-builder `requests = limits` (1 CPU / 1Gi). Which QoS class does it get, and who
   is evicted first under memory pressure now?
7. On Minikube: lower the memory limit in `memory-leak.yaml` to 64Mi. Does the container still
   start? Then raise the leak to 100 MiB per second. What does `kubectl describe pod` show?

## Project layout

```
Containerfile         Builds the page and serves it with NGINX
nginx/default.conf    The NGINX server block
k8s/                  The same experiments as real manifests
showcase/
└── src/
    ├── main.ts           Builds the page and connects all parts
    ├── config.ts         Node sizes, apps, usage and timings
    ├── cluster/          Boots the cluster; quantities; quota and LimitRange admission
    ├── images/           The app programs, the usage model, the scheduler and the
    │                     node agent (cgroup throttling, OOM kills, eviction)
    ├── app/              Manifests, kubectl commands and the traffic generator
    ├── lesson/           The lesson steps and the autoplay script
    └── ui/               Diagram, budget, traffic and resource panels
```

To change the sizes, edit [showcase/src/config.ts](showcase/src/config.ts); the lesson is in
[showcase/src/lesson/steps.ts](showcase/src/lesson/steps.ts).

Previous: [5. python-server-storage](../python-server-storage/README.md) · Next: [7. health-probe](../health-probe/README.md)
