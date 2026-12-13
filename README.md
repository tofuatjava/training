# Container Training

This folder holds nine small projects that introduce you to containers and Kubernetes step by step.
Step 0 shows how Kubernetes works inside; steps 1 to 5 build on each other, so work through them
in order. Step 6 shows how Kubernetes shares CPU and memory between the pods, step 7 how it
finds out whether a container really works, and step 8 how an application grows with its load:

| # | Project | What you learn |
|---|---------|----------------|
| 0 | [kubernetes-under-the-hood](kubernetes-under-the-hood/README.md) | How the components of a Kubernetes cluster work together: scaling, self-healing and node failures in a simulated cluster with 3 masters and 3 workers |
| 1 | [hello-world](hello-world/README.md) | The smallest possible image: a base image, a label and a single command |
| 2 | [webserver](webserver/README.md) | Installing software in an image, copying files into it and publishing a port |
| 3 | [python-server](python-server/README.md) | Packaging your own application, and a first look at running it on Kubernetes |
| 4 | [python-server-env](python-server-env/README.md) | Configuring a container from outside with environment variables and ConfigMaps |
| 5 | [python-server-storage](python-server-storage/README.md) | Keeping data beyond a container's life with volumes and PersistentVolumeClaims |
| 6 | [resource-sizing](resource-sizing/README.md) | Requests, limits and ResourceQuotas: full budgets, full nodes, right-sizing and the noisy neighbour, in a simulated cluster and on Minikube |
| 7 | [health-probe](health-probe/README.md) | Startup, liveness and readiness probes: slow starts, hanging processes and overloaded pods |
| 8 | [scaling](scaling/README.md) | Vertical and horizontal scaling, the HorizontalPodAutoscaler, load tests with k6, and what a scalable application needs |

Steps 0 and 6 run in the browser; you start them in a container with Podman, or with
[Node.js](https://nodejs.org/) 20 or newer. All other examples use [Podman](https://podman.io/), a daemonless container engine that works with the
same image format as Docker. Podman reads both `Dockerfile` and `Containerfile`; they are the same
format under two names.

## Prerequisites

- For steps 0 and 6 without a container: Node.js 20 or newer
- Podman installed ([installation guide](https://podman.io/docs/installation))
- Network access to `registry.access.redhat.com`, where the base images come from

Check that Podman works:

```bash
podman --version
podman info
```

## Key concepts

- **Image**: a read-only template that contains a filesystem and metadata (which command to run,
  which ports to expose, and so on). You build it from a `Dockerfile`/`Containerfile`.
- **Container**: a running instance of an image. You can start many containers from one image.
- **Registry**: a server that stores images, for example `registry.access.redhat.com` or `quay.io`.
- **Base image**: the image you start from (`FROM ...`). These projects use Red Hat Universal Base
  Images (UBI), which are free to use and redistribute.

## The basic workflow

Each project follows the same three steps:

```bash
podman build -t <image-name> .      # 1. build an image from the Dockerfile in this folder
podman run <image-name>             # 2. start a container from the image
podman ps -a                        # 3. look at your containers
```

## Projects

### 0. kubernetes-under-the-hood

A Kubernetes cluster with 3 master nodes and 3 worker nodes that runs completely in the browser,
built on the simulator [Webernetes](https://github.com/ngrok/webernetes). A small shop with a
frontend, a backend and a database runs on the workers. A guided lesson scales the tiers, deletes
pods, breaks containers, powers off a worker and rolls out an update, while the diagram shows
which component (API server, etcd, scheduler, controllers, kubelet, kube-proxy) does the work.

### 1. hello-world

A container that prints `Hello-Docker` and exits. It shows the basic structure of a
Dockerfile (`FROM`, `LABEL`, `CMD`) and the difference between an image and a container.
It uses `ubi-micro`, a very small base image with no package manager.

### 2. webserver

An NGINX web server that serves a static `index.html`. You learn how to install packages
during the build (`RUN`), copy files into the image (`COPY`), declare a port (`EXPOSE`) and run
a long-running container in the background with a port mapped to your host.

### 3. python-server

A small HTTP server written in Python that answers every request with `Hello world`. You
package your own code into an image and see how `ENTRYPOINT` and `CMD` work together.
The folder also contains Kubernetes manifests (`deployment.yaml`, `service.yaml`,
`ingress.yaml`) for running the same image on a cluster.

### 4. python-server-env

The same server, now configured through environment variables (`GREETING`, `APP_ENV`, `PORT`).
You set defaults with `ENV` in the Containerfile, override them with `podman run -e` and
`--env-file`, and on Kubernetes pass them in from a ConfigMap. One image, many configurations.

### 5. python-server-storage

A web page for uploading files, which the server stores in `/data`. Without a volume, the uploads
are lost whenever the container is replaced. With a Podman volume, or on Kubernetes with a
PersistentVolumeClaim mounted at `/data`, they survive restarts, deleted pods and updates.

### 6. resource-sizing

A small cluster with 3 workers of 2 CPU each, again in the browser. A shop fills a namespace
until its ResourceQuota rejects new pods; a larger quota lets the scheduler run out of room
instead. Right-sizing an oversized Deployment makes room for a new service. Then a report job
without limits takes the CPU and memory of its node and slows down or evicts its neighbours,
until CPU and memory limits contain it. The `k8s/` folder repeats the experiments on Minikube.

### 7. health-probe

A Flask application that calculates pi to produce CPU load, and that can be broken on purpose: it
warms up slowly, hangs, crashes or reports itself as busy. Without probes, Kubernetes sends
requests to pods that are still starting and keeps hanging pods forever. A readiness probe takes
busy pods out of the Service, a liveness probe restarts hanging ones, and a startup probe gives a
slow start the time it needs. Podman's own health checks are shown for comparison.

### 8. scaling

The pi calculator from step 7 under load from [k6](https://grafana.com/docs/k6/latest/). One pod
is overloaded and fails. A bigger pod helps, until the Python interpreter cannot use more than one
CPU, and changing the Deployment replaces the pod, with an outage if it may only run once. More
pods help without any restart. A HorizontalPodAutoscaler adds and removes them during a rush, and
not a single request fails. Finally, the upload server from step 5 shows why the application must
keep no state in the pod, and why sticky sessions only hide the problem.

## Cleaning up

```bash
podman ps -a                 # list all containers
podman rm -f <container>     # remove a container
podman images                # list images
podman rmi <image>           # remove an image
podman system prune          # remove all stopped containers and unused images
```

## Appendix: Minikube on Podman in WSL

Steps 3 to 8 have Kubernetes parts. If you don't have a cluster, you can run
[Minikube](https://minikube.sigs.k8s.io/) inside WSL with rootless Podman as its driver. Minikube then
runs the whole single-node cluster in one Podman container. You need no Docker and no VM.

Written for WSL 2 with Ubuntu, Podman 4.9 and Minikube 1.38. Plan for about 2 CPUs and 4 GB RAM
for the cluster.

### 1. Enable systemd in WSL

Rootless Podman needs systemd to manage cgroups. In WSL, open `/etc/wsl.conf` and make sure it
contains:

```ini
[boot]
systemd=true
```

Then restart WSL from a Windows terminal (PowerShell or cmd):

```powershell
wsl --shutdown
```

### 2. Install Podman and check cgroups v2

```bash
sudo apt update && sudo apt install -y podman
podman info --format '{{.Host.CgroupsVersion}} rootless={{.Host.Security.Rootless}}'
```

You should see `v2 rootless=true`.

### 3. Let your user control CPU and memory limits

Kubernetes sets CPU and memory limits on its containers. As a normal user, it can only do this if
systemd passes those cgroup controllers on to your user session:

```bash
sudo mkdir -p /etc/systemd/system/user@.service.d
cat <<'CONF' | sudo tee /etc/systemd/system/user@.service.d/delegate.conf
[Service]
Delegate=cpu cpuset io memory pids
CONF
```

Restart WSL again (`wsl --shutdown` in Windows), then check:

```bash
cat /sys/fs/cgroup/user.slice/user-$(id -u).slice/user@$(id -u).service/cgroup.controllers
# expected: cpuset cpu io memory pids
```

### 4. Install Minikube and kubectl

```bash
curl -LO https://storage.googleapis.com/minikube/releases/latest/minikube-linux-amd64
sudo install minikube-linux-amd64 /usr/local/bin/minikube && rm minikube-linux-amd64

curl -LO "https://dl.k8s.io/release/$(curl -Ls https://dl.k8s.io/release/stable.txt)/bin/linux/amd64/kubectl"
sudo install -m 0755 kubectl /usr/local/bin/kubectl && rm kubectl
```

If you don't want to install `kubectl` separately, use `minikube kubectl -- <args>` instead.

### 5. Start the cluster

```bash
minikube config set driver podman
minikube config set rootless true
minikube start --container-runtime=containerd --cpus=2 --memory=4096
```

Rootless Podman does not support Minikube's default Docker runtime, so use `containerd`.
Minikube writes the cluster's address and credentials to `~/.kube/config`, so `kubectl` works at once:

```bash
kubectl get nodes
podman ps          # the whole cluster is one container named "minikube"
```

**Required after every `minikube start`: allow traffic between pods.**

```bash
minikube ssh -- sudo iptables -P FORWARD ACCEPT
```

The Minikube node image also starts Docker when it boots. Docker sets the iptables `FORWARD`
policy to `DROP`. With the `containerd` runtime, Minikube stops Docker again, but the policy stays,
and the network plugin (kindnet) adds no rule that lets pod traffic through. As a result, every
connection from one pod to another pod or to a Service is dropped. The Ingress controller can't
reach your app (you see timeouts and `504` errors), and pods can't reach the API server.
`kubectl port-forward` still works, because it does not go through the pod network. That makes
this problem easy to miss.

Check it:

```bash
minikube ssh -- sudo iptables -L FORWARD -n | head -1    # must say: policy ACCEPT
```

The setting is lost when the node restarts, so run it again after each `minikube start`.

### 6. Reach your services

The cluster runs in Podman's rootless network, so the node IP (`minikube ip`) is usually not
reachable from WSL. Use a port forward instead. It always works:

```bash
kubectl port-forward -n demo svc/hello-python 8000:8000
curl http://localhost:8000
```

**Ingress:** Minikube ships the NGINX ingress controller, not Traefik:

```bash
minikube addons enable ingress
```

The manifests in this training use `ingressClassName: traefik`. Change it to `nginx`, or test
through the controller with a port forward and a `Host` header:

```bash
kubectl port-forward -n ingress-nginx svc/ingress-nginx-controller 8080:80
curl -H "Host: hello-python.root.local" http://localhost:8080
```

**Ingress with a real host name:** `minikube tunnel` forwards ports 80 and 443 on `127.0.0.1` to the
Ingress controller. It asks for your `sudo` password, because ports below 1024 need root. Keep the
terminal open while you use it:

```bash
minikube tunnel
```

Then point the Ingress host to `127.0.0.1`:

- **In WSL:** add `127.0.0.1 hello-python.root.local` to `/etc/hosts`.
- **In Windows** (browser, PowerShell): add the same line to
  `C:\Windows\System32\drivers\etc\hosts` (edit as administrator). This works when WSL uses
  mirrored networking (`networkingMode=mirrored` in `%UserProfile%\.wslconfig`): Windows and WSL
  then share `127.0.0.1`.

WSL does not read the Windows hosts file, and Windows does not read `/etc/hosts`. Add the entry
on every side where you run `curl` or a browser.

```bash
curl http://hello-python.root.local
```

If this times out while `kubectl port-forward` to the Service works, check the `FORWARD` policy
from step 5.

### 7. Use an image you built locally

The Deployments pull their images from `quay.io`. To test an image that you built with Podman and
did not push, copy it into the cluster. Give it a tag other than `latest`. For other tags,
Kubernetes uses `imagePullPolicy: IfNotPresent` and does not try to pull the image from the registry:

```bash
podman tag python-server-env quay.io/fhhagenberg/training/python-server-env:dev
podman save -o python-server-env.tar quay.io/fhhagenberg/training/python-server-env:dev
minikube image load python-server-env.tar
minikube image ls | grep python-server-env

kubectl set image -n demo deployment/hello-python-env \
  hello-python-env=quay.io/fhhagenberg/training/python-server-env:dev
```

With Kustomize, put the tag in the overlay instead:

```yaml
images:
- name: quay.io/fhhagenberg/training/python-server-env
  newTag: dev
```

### 8. Stop, delete, troubleshoot

```bash
minikube stop                    # keep the cluster, free CPU and RAM
minikube start                   # continue later
minikube delete                  # remove the cluster
minikube delete --all --purge    # start over completely
```

- **`unknown state "minikube"` / `no such container "minikube"`:** the profile still exists, but its
  Podman container is gone (for example after deleting containers with `podman rm`). Run
  `minikube delete`, then `minikube start` again.
- **Ingress times out or returns `504`, but `kubectl port-forward` works:** the `FORWARD` policy in
  the node is `DROP` again (for example after `minikube start`). Run
  `minikube ssh -- sudo iptables -P FORWARD ACCEPT` (step 5). In the controller log
  (`kubectl logs -n ingress-nginx deploy/ingress-nginx-controller`) you see
  `upstream timed out ... while connecting to upstream`.
- **Errors about cgroups or `cpu` controller missing:** step 3 is missing, or WSL was not restarted.
- **WSL runs out of memory:** Windows limits WSL's RAM. Raise the limit in `%UserProfile%\.wslconfig`
  (`[wsl2]` / `memory=8GB`) and run `wsl --shutdown`.
