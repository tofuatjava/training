# 0. Kubernetes under the hood

Before you build your first image, get a picture of where your containers will run. From the
outside, Kubernetes looks simple: you apply a manifest and a pod appears. This step opens the box.
You watch a cluster with **3 master nodes and 3 worker nodes** run a small web shop with a
frontend, a backend and a database, and you see which component does what when you scale the app,
kill a pod or switch off a whole worker. The following steps then show how to build such
containers yourself and run them on a real cluster.

The cluster runs completely in your browser. It is built on
[Webernetes](https://github.com/ngrok/webernetes), a Kubernetes simulator by ngrok that runs a
real Kubernetes API, etcd-like storage, controllers and kubelets in JavaScript. Nothing is
installed on a real cluster, so every student can break things without risk.

## Start the showcase

There are two ways: in a container (nothing to install but Podman), or with Node.js (for changing
the showcase).

### In a container

```bash
cd training/kubernetes-under-the-hood
podman build -t kubernetes-under-the-hood .
podman run -d --name showcase -p 8080:8080 kubernetes-under-the-hood
```

Open <http://localhost:8080> or <http://localhost:8080/?autoplay>. Stop it with
`podman rm -f showcase`.

The [Containerfile](Containerfile) has two stages:

1. **build** (`ubi9/nodejs-22`): installs the dependencies with `npm ci` and builds the page with
   `npm run build`. It copies `package.json` and `package-lock.json` first, so the slow
   `npm ci` layer is reused as long as the dependencies do not change.
2. **runtime** (`hi/nginx`): a minimal, hardened NGINX with no shell and no package manager. It
   runs as user 65532 and listens on port 8080. Only the built files from `dist/` and the
   NGINX configuration are copied into it. The image is about 53 MB; the build stage with Node.js
   (about 650 MB) is not part of it.

The whole cluster runs in the browser, so the container only serves static files. Every student
who opens the page gets their own cluster.

[nginx/default.conf](nginx/default.conf) replaces the image's default server block for two reasons:

- The default listens on IPv4 only. `localhost` often resolves to the IPv6 address `::1` first
  (browsers, WSL); the connection is then reset. The file adds `listen [::]:8080`.
- The files in `assets/` have a hash in their name, so the browser may cache them for long.
  `index.html` is never cached, so a new image is picked up at once.

[.containerignore](.containerignore) keeps `node_modules` and `dist` of your machine out of the
build: they are created inside the image.

### With Node.js

You need [Node.js](https://nodejs.org/) 20 or newer.

```bash
cd showcase
npm install
npm run dev
```

Open <http://localhost:5174>. The cluster boots in a few seconds.

| URL | What happens |
|-----|--------------|
| `http://localhost:5174` | You go through the lesson yourself, step by step |
| `http://localhost:5174/?autoplay` | The lesson plays by itself, about 9 seconds per action. Good for a projector |

**Reset** in the top bar reloads the page and starts a fresh cluster. **Pause** stops the cluster
clock, so you can explain a moment without anything changing.

To build static files for a web server, run `npm run build`. The result is in `showcase/dist/`.

## The screen

![The showcase while the shop is running](showcase-overview.png)

| Area | What it shows |
|------|---------------|
| **Left: lesson** | The steps with a short explanation and buttons. Each button runs a `kubectl` command |
| **Left: terminal** | The `kubectl` command that a button ran, and its output |
| **Centre: diagram** | The six nodes with their components and pods. Dots fly between the components for every API call |
| **Centre: user traffic** | Sends requests to the shop. Shows the requests per pod of each tier, the path of the last responses (frontend → backend → db pod) and how many failed |
| **Centre: info box** | Click any component in the diagram to read what it does |
| **Right: Activity** | The Kubernetes events: who did what, newest on top |
| **Right: etcd** | Every key in the cluster database, the latest writes and who made them |
| **Right: kubectl get** | Tables like `kubectl get pods`; click a row to see its YAML |

Click a **pod** to delete it, to break its container or to scale its Deployment up or down by one.
Click a **worker's name** to power it off, drain, cordon or delete it.

The check boxes in the top bar choose which flights are drawn:

- **API calls** (on): every write to the API server, the replication to the other etcd members,
  and the watch notifications to the components that are interested.
- **heartbeat calls** (off): the kubelets reporting every 2 seconds that their node is alive.
- **probes** (off): the kubelets checking the containers' health endpoints.

## The application

A small shop with three tiers in the namespace `shop`. Each tier is a Deployment with a Service
of the same name, and each one can be scaled on its own:

```
users ──► Service frontend ──► frontend pods ──► Service backend ──► backend pods ──► Service db ──► db pods
          NodePort 30080       3 replicas         ClusterIP          2 replicas        ClusterIP       1 replica
```

| Tier | Image | What it does |
|------|-------|--------------|
| **frontend** | `shop/frontend:1.0` and `2.0` | Answers the users. Asks the backend for each order and returns which pod of each tier handled it. Version 2.0 is for the rolling update |
| **backend** | `shop/backend:1.0` | The business logic. Stateless: any replica can handle any request. Stores each order in the db |
| **db** | `shop/database:1.0` | A simulated database. It keeps the orders **in memory**, without a volume on purpose (see step 11) |

The frontend and the backend are **stateless**: a new pod is ready at once. The **db** keeps state, so
scaling it works differently:

- Every write is copied to all running replicas.
- A new replica first copies the data of a running one. Until then its readiness probe fails, so
  it gets no traffic.
- A replica leaves the group as soon as it gets `SIGTERM`.
- As long as one replica runs, no order is lost. When all of them are gone, the next one starts
  again at order 1.

Every tier has a readiness probe (`/readyz`) and a liveness probe (`/livez`), and shuts down
gracefully: after `SIGTERM` it keeps answering for 3 s while the pod leaves the EndpointSlice. A
call to the next tier is tried once more if it fails, so the Service can pick another pod.

## The lesson

| # | Step | What you see | Which component does the work |
|---|------|--------------|-------------------------------|
| 1 | The cluster | 3 masters with the control plane, 3 workers. The masters are tainted, so no app pods run there | — |
| 2 | Deploy the database | `kubectl apply` → API server → etcd. The controllers create a ReplicaSet and a pod, the scheduler picks a node, the kubelet starts the container | all of them, one after the other |
| 3 | Deploy backend and frontend | The pods spread over the 3 workers. NodePort versus ClusterIP. The scheduler explains its decision in the Activity tab | kube-scheduler |
| 4 | Send traffic | Each request goes frontend → backend → db; each hop can land on any node | kube-proxy, CoreDNS |
| 5 | Scaling | Scale the frontend to 6, the backend to 4, the db to 3, then back. A new db replica copies the data before it gets traffic | ReplicaSet controller, scheduler, readiness probe |
| 6 | A pod disappears | Delete a frontend pod; a new one is created at once | ReplicaSet controller |
| 7 | A container hangs | Break the health check of a backend pod; the pod gets no traffic and is restarted | kubelet (readiness and liveness probes) |
| 8 | A worker fails | Power off a worker. Its heartbeat stops, the node becomes NotReady, its pods are evicted and recreated elsewhere | kubelet heartbeat, node lifecycle controller, scheduler |
| 9 | Drain a node | `kubectl drain` moves the pods away before maintenance, `uncordon` brings the node back | kubectl, scheduler |
| 10 | Rolling update | Update the frontend to `2.0` and back without failed requests; the other tiers are not touched | Deployment controller |
| 11 | The database forgets | Scale the db to 3 and delete one pod: the orders go on. Delete all db pods: the order counter starts at 1 again | Nobody. Replicas protect against losing a pod, not all of them |

Step 11 is the bridge to [step 5, python-server-storage](../python-server-storage/README.md),
where the data is kept in a PersistentVolumeClaim.

### Who heals what

| Problem | Noticed by | Fixed by | Time in the showcase | Time in a real cluster |
|---------|------------|----------|----------------------|------------------------|
| Pod deleted | ReplicaSet controller (watch) | ReplicaSet controller creates a new pod | under 1 s | under 1 s |
| Container hangs | kubelet (probes) | kubelet restarts the container | about 5 s | depends on the probe settings |
| Worker fails | node lifecycle controller (no heartbeat) | eviction, then the ReplicaSet controller and the scheduler | about 16 s | about 5 minutes |
| One db replica lost | readiness probe of the new replica | the new replica copies the data from a running one | about 2 s | depends on the database |
| All data lost | — | — | — | — |

## How the simulation maps to a real cluster

The showcase shows the cluster as it would look in production. Under the hood the simulator
takes a few shortcuts. Tell the students about them if they ask, or use them as an exercise
("what would be different in a real cluster?").

| In the diagram | In the simulator |
|----------------|------------------|
| An API server and an etcd member on every master, etcd elects a leader | There is one API server and one store. The diagram draws the calls the way they would travel in a real cluster |
| A scheduler and a controller-manager on every master, one is the leader | They run once, on master-1. The others are drawn as standby |
| The scheduler filters nodes (taints, NotReady, cordoned) and scores them | The showcase brings its own scheduler, because the built-in one of Webernetes ignores taints. It uses one score: the node with the fewest app pods wins |
| The kubelet reports a heartbeat, the node lifecycle controller marks nodes NotReady and evicts pods | Webernetes has neither. The showcase adds both as small pods in `kube-system` |
| Database replicas copy their data over the network (e.g. PostgreSQL streaming replication), usually with a StatefulSet and a volume per replica | All replicas run in the same browser tab and share one object. Webernetes has no StatefulSets and no volumes, so the db is a Deployment |
| A powered-off worker can be switched on again | Switching off is one-way. Use **Reset** to get the worker back |
| Masters can fail too | The masters cannot be powered off, because the whole simulated control plane runs on master-1 |

All timings are shorter than in a real cluster, so the lesson does not wait for minutes. They
are set in [showcase/src/config.ts](showcase/src/config.ts):

| Setting | Showcase | Real default |
|---------|----------|--------------|
| Kubelet heartbeat | 2 s | 10 s (node Lease) |
| Node marked NotReady after no heartbeat for | 8 s | 40 s |
| Pods evicted from a NotReady node after | 6 s | 300 s |
| Readiness and liveness probes | every 2 s | every 10 s |
| A new db replica copies its data in | 1.5 s | depends on the amount of data |

## Exercises

1. Deploy the shop and find, in the etcd tab, the key of one frontend pod. Which component wrote
   `spec.nodeName`?
2. Scale the frontend to 7. Where does the seventh pod go, and why? Read the scheduler's event.
3. Cordon all three workers, then delete a frontend pod. What happens to the new pod, and what does
   the scheduler say? What do you have to do to fix it?
4. Power off a worker while traffic is running. Why do some requests fail before the node is
   marked NotReady?
5. Scale the backend to 0 while traffic is running. Which tier answers the users, and what does it
   say? Why can the users still reach the frontend?
6. Scale the db to 1 and power off its worker. What happens to the order numbers? Then scale the db
   to 3 and repeat. What changed?
7. Delete all db pods. Write the changes you would need so that the order counter survives
   (hint: [step 5](../python-server-storage/README.md)).

## Project layout

```
Containerfile         Builds the page and serves it with NGINX
.containerignore      Keeps node_modules and dist out of the build
nginx/default.conf    The NGINX server block
showcase/
├── index.html, package.json, vite.config.ts, tsconfig.json
└── src/
    ├── main.ts           Builds the page and connects all parts
    ├── config.ts         Names, ports and timings
    ├── cluster/          Boots the 6-node cluster and sets roles, labels and taints
    ├── images/           The programs that run in the pods: frontend, backend, database
    │                     (app-image.ts has what they share), and the scheduler, heartbeat
    │                     and node lifecycle controller the showcase adds
    ├── app/              The manifests, the kubectl commands and the traffic generator
    ├── lesson/           The lesson steps and the autoplay script
    └── ui/               Diagram, animations and the panels
```

To change the lesson, edit [showcase/src/lesson/steps.ts](showcase/src/lesson/steps.ts).
To change the app, edit [showcase/src/app/manifests.ts](showcase/src/app/manifests.ts) and the
programs in [showcase/src/images/](showcase/src/images/).

Next: [1. hello-world](../hello-world/README.md)
