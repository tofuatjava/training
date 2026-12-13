# 3. python-server

A small HTTP server written in Python. It answers every `GET` request with `Hello world`.
This time you package your own application code into an image, and you get a first look at
running that image on Kubernetes.

## Files

| File | Purpose |
|------|---------|
| `server.py` | The application: an HTTP server on port 8000 |
| `Containerfile` | Builds the image (same format as a `Dockerfile`) |
| `deployment.yaml` | Kubernetes Deployment that runs the container |
| `service.yaml` | Kubernetes Service that gives the pods a stable address |
| `ingress.yaml` | Kubernetes Ingress that makes the service reachable from outside the cluster |

## The application

`server.py` uses only the Python standard library. It listens on `::` (all IPv6 and IPv4
addresses) on port 8000. Listening on both address families matters for rootless Podman:
its port forwarding can deliver connections over IPv6, and an IPv4-only server would reset them.

You can try it without a container first (needs Python 3):

```bash
python3 server.py
# in a second terminal:
curl http://localhost:8000
```

## The Containerfile

```dockerfile
FROM registry.access.redhat.com/hi/python:latest

LABEL MAINTAINER=thomas.fuerer@fh-hagenberg.at

ADD server.py .

EXPOSE 8000

CMD ["server.py"]
ENTRYPOINT ["python3"]
```

| Instruction | Meaning |
|-------------|---------|
| `FROM` | A base image that already contains Python, so nothing needs to be installed. |
| `ADD` | Copies `server.py` into the working directory of the image. (`COPY` would do the same here; `ADD` can also unpack archives and fetch URLs.) |
| `EXPOSE` | Documents that the server listens on port 8000. |
| `ENTRYPOINT` | The executable that always runs: `python3`. |
| `CMD` | The default arguments passed to the entrypoint: `server.py`. |

Together, `ENTRYPOINT` and `CMD` start `python3 server.py`. Arguments you add to `podman run`
replace only `CMD`, not `ENTRYPOINT`.

## Build the image

```bash
cd python-server
podman build -t python-server .
```

The file is named `Containerfile`, and Podman finds it automatically. To use a different file name,
pass it with `-f`, for example `podman build -f Containerfile -t python-server .`.

```bash
podman images python-server
```

## Run the container

```bash
podman run -d --name python-server -p 8000:8000 python-server
```

## Test it

```bash
curl http://localhost:8000
```

Output:

```
Hello world
```

Check the logs. Python's HTTP server logs every request:

```bash
podman logs python-server
```

## ENTRYPOINT vs. CMD in practice

Because `python3` is the entrypoint, anything after the image name is passed to Python:

```bash
podman run --rm python-server --version              # runs: python3 --version
podman run --rm python-server -c "print('hi')"       # runs: python3 -c "print('hi')"
```

To replace the entrypoint itself:

```bash
podman run --rm -it --entrypoint /bin/sh python-server
```

## Stop and remove

```bash
podman rm -f python-server
podman rmi python-server
```

## Push the image to a registry

The Kubernetes manifests use the image `quay.io/fhhagenberg/training/python-server`. To publish
your own build, tag it with the registry path and push it (this needs write access to that
repository; use your own Quay.io account and repository otherwise):

```bash
podman login quay.io
podman tag python-server quay.io/<your-org>/<your-repo>/python-server:latest
podman push quay.io/<your-org>/<your-repo>/python-server:latest
```

If you push to your own repository, update the `image:` field in `deployment.yaml` to match.

## Bonus: run on Kubernetes

You need access to a Kubernetes cluster (for example k3s, which ships with the Traefik ingress
controller used in `ingress.yaml`) and `kubectl`. To run a local cluster in WSL, see
[Appendix: Minikube on Podman in WSL](../README.md#appendix-minikube-on-podman-in-wsl).

The Ingress is in the namespace `demo`. The Deployment and Service have no namespace set,
so apply them to `demo` as well:

```bash
kubectl create namespace demo
kubectl apply -n demo -f deployment.yaml -f service.yaml -f ingress.yaml
kubectl get pods,svc,ingress -n demo
```

- **Deployment** starts one pod from the image, with small CPU and memory limits.
- **Service** gives the pod a stable name (`hello-python`) on port 8000 inside the cluster.
- **Ingress** routes requests for the host `hello-python.root.local` to that Service.

Test without DNS through a port forward:

```bash
kubectl port-forward -n demo svc/hello-python 8000:8000
curl http://localhost:8000
```

Or through the Ingress, after pointing `hello-python.root.local` to your cluster's IP
in `/etc/hosts`:

```bash
curl http://hello-python.root.local
```

Podman can also run the Deployment locally, without a cluster:

```bash
podman kube play deployment.yaml
podman pod ps
podman kube down deployment.yaml
```

The manifest sets no `hostPort`, so this pod is not reachable from your host. Use it to see
how Podman turns a Kubernetes manifest into pods and containers.

Clean up the cluster:

```bash
kubectl delete -n demo -f deployment.yaml -f service.yaml -f ingress.yaml
kubectl delete namespace demo
```

## Exercises

1. Change the response text in `server.py`, rebuild, and run the new version alongside the old one on port 8001.
2. Make the server return the container's hostname (`socket.gethostname()`). Run two containers and compare.
3. Scale the Kubernetes Deployment to three replicas (`kubectl scale -n demo deployment/hello-python --replicas=3`).

Previous: [2. webserver](../webserver/README.md) · Next: [4. python-server-env](../python-server-env/README.md)
