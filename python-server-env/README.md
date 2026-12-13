# 4. python-server-env

The Python server from step 3, now configured from outside through **environment variables**.
You build the image once. The same image then prints a different greeting depending on where
and how you start it: locally, with `podman run -e`, from an env file, or on Kubernetes from a
ConfigMap.

This follows the [Twelve-Factor App](https://12factor.net/config) rule: keep configuration out of
your code and out of your image, and put it in the environment.

## Files

| File | Purpose |
|------|---------|
| `server.py` | The application. It reads `GREETING`, `APP_ENV` and `PORT` from the environment |
| `Containerfile` | Builds the image and sets default values with `ENV` |
| `demo.env` | An env file for `podman run --env-file` |
| `configmap.yaml` | Kubernetes ConfigMap that holds the configuration |
| `deployment.yaml` | Kubernetes Deployment that passes the ConfigMap to the container as environment variables |
| `service.yaml` / `ingress.yaml` | Same as in step 3, renamed to `hello-python-env` |
| `kustomize/` | The same three configurations as with Podman, as Kustomize overlays |

## The configuration

| Variable | Default | Meaning |
|----------|---------|---------|
| `GREETING` | `Hello world` | The text the server answers with |
| `APP_ENV` | `development` | A label for the environment, shown in the response |
| `PORT` | `8000` | The port the server listens on inside the container |

In `server.py`, each value is read with a default:

```python
GREETING = os.environ.get('GREETING', 'Hello world')
PORT = int(os.environ.get('PORT', '8000'))
APP_ENV = os.environ.get('APP_ENV', 'development')
```

Environment variables are always strings, so `PORT` has to be converted with `int()`.
At startup the server prints its configuration, so you can check it in the logs.

## 1. Without a container

```bash
python3 server.py                                   # uses the defaults
GREETING="Hi class" APP_ENV=test PORT=8123 python3 server.py
# in a second terminal:
curl http://localhost:8123
```

Output:

```
Hi class (environment: test, host: <your hostname>)
```

## 2. Defaults in the image: `ENV`

```dockerfile
ENV GREETING="Hello world" \
    APP_ENV="development" \
    PORT=8000
```

`ENV` stores default values in the image. Every container started from this image gets them,
unless you override them. Build the image:

```bash
cd python-server-env
podman build -t python-server-env .
podman image inspect python-server-env --format '{{range .Config.Env}}{{println .}}{{end}}'
```

## 3. Override at run time: `-e`

Start three containers from the **same image** with different configuration:

```bash
# defaults from the image
podman run -d --name env-default -p 8001:8000 python-server-env

# single variables with -e
podman run -d --name env-cli -p 8002:8000 \
  -e GREETING="Hallo Hagenberg" -e APP_ENV=production python-server-env

# many variables from a file
podman run -d --name env-file -p 8003:8000 --env-file demo.env python-server-env
```

```bash
curl http://localhost:8001
curl http://localhost:8002
curl http://localhost:8003
```

Output:

```
Hello world (environment: development, host: 4d49ce5083de)
Hallo Hagenberg (environment: production, host: 3c257a30b71c)
Servus from an env file (environment: staging, host: 8dd08d7b12be)
```

`demo.env` has one `NAME=value` per line. Lines starting with `#` are comments. Do not put quotes
around the values: Podman would include them in the value.

You can also pass a variable from your own shell without writing its value on the command line,
by giving only its name:

```bash
export GREETING="From my shell"
podman run --rm -p 8004:8000 -e GREETING python-server-env
```

### Look at the environment of a running container

```bash
podman logs env-cli                       # the server logs its configuration at startup
podman inspect env-cli --format '{{range .Config.Env}}{{println .}}{{end}}'
podman exec env-cli python3 -c "import os; print(os.environ['GREETING'])"
```

The base image is a minimal hardened image without a shell or `printenv`. That is why the last
command uses Python to read the variable.

### Changing the port

`PORT` changes where the server listens *inside* the container, so the port mapping has to match:

```bash
podman run -d --name env-port -e PORT=9000 -p 8005:9000 python-server-env
curl http://localhost:8005
```

`EXPOSE 8000` in the Containerfile is only documentation. It does not stop the server from using
another port.

### Clean up

```bash
podman rm -f env-default env-cli env-file env-port
```

## 4. Kubernetes: ConfigMap and `env`

You need a cluster and `kubectl`. For a local cluster in WSL, see
[Appendix: Minikube on Podman in WSL](../README.md#appendix-minikube-on-podman-in-wsl).

On Kubernetes, configuration usually lives in a **ConfigMap**, separate from the Deployment:

```yaml
# configmap.yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: hello-python-env
data:
  GREETING: "Hello from a Kubernetes ConfigMap"
  APP_ENV: "production"
```

The Deployment turns it into environment variables:

```yaml
        envFrom:                 # every key of the ConfigMap becomes a variable
        - configMapRef:
            name: hello-python-env
        env:                     # single variables, set directly
        - name: PORT
          value: "8000"
```

If the same name appears in both, the value from `env` wins over the one from `envFrom`.
To take a single key from a ConfigMap, use `valueFrom.configMapKeyRef` instead.

Deploy it (build and push the image first as described in step 3, using the name
`python-server-env`):

```bash
kubectl create namespace demo
kubectl apply -n demo -f configmap.yaml -f deployment.yaml -f service.yaml -f ingress.yaml
kubectl port-forward -n demo svc/hello-python-env 8000:8000
curl http://localhost:8000
```

Output:

```
Hello from a Kubernetes ConfigMap (environment: production, host: hello-python-env-...)
```

### Change the configuration without rebuilding

```bash
kubectl edit -n demo configmap hello-python-env        # change GREETING
kubectl rollout restart -n demo deployment/hello-python-env
```

A container reads its environment variables only once, when it starts. A changed ConfigMap
therefore has no effect until the pods are restarted. This is why you need `rollout restart`.

Check the environment inside the pod:

```bash
kubectl exec -n demo deploy/hello-python-env -- python3 -c "import os; print(os.environ['GREETING'])"
```

Clean up:

```bash
kubectl delete -n demo -f configmap.yaml -f deployment.yaml -f service.yaml -f ingress.yaml
kubectl delete namespace demo
```

## 5. Kustomize: one base, three configurations

In section 3 you started one image three times with different configuration. [Kustomize](https://kustomize.io/)
does the same for Kubernetes manifests. A **base** holds what all variants share. Each **overlay**
adds only what is different. Kustomize is built into `kubectl` (`kubectl kustomize`, `kubectl apply -k`).

```
kustomize/
├── base/                    # Namespace, Deployment (no env!), Service, Ingress
│   └── kustomization.yaml
└── overlays/
    ├── defaults/            # like: podman run python-server-env
    ├── literals/            # like: podman run -e GREETING=... -e APP_ENV=...
    └── env-file/            # like: podman run --env-file demo.env
        └── demo.env
```

| Podman | Kustomize overlay | Where the values come from |
|--------|-------------------|----------------------------|
| `podman run python-server-env` | `defaults` | `ENV` in the Containerfile. The overlay adds no configuration |
| `-e GREETING=... -e APP_ENV=...` | `literals` | `configMapGenerator` with `literals:` |
| `--env-file demo.env` | `env-file` | `configMapGenerator` with `envs: [demo.env]`, the same file format |

The `literals` overlay:

```yaml
namespace: demo-literals

resources:
- ../../base

configMapGenerator:
- name: hello-python-env
  literals:
  - GREETING=Hallo Hagenberg
  - APP_ENV=production

patches:
- target:
    kind: Deployment
    name: hello-python-env
  patch: |-
    - op: add
      path: /spec/template/spec/containers/0/envFrom
      value:
      - configMapRef:
          name: hello-python-env
```

- `namespace:` puts each overlay in its own namespace (`demo-defaults`, `demo-literals`,
  `demo-env-file`), so all three can run at the same time, like the three Podman containers.
  Each overlay also patches the Ingress host to its own name, for example
  `hello-python-env-literals.root.local`.
- `configMapGenerator` creates the ConfigMap for you.
- The patch adds `envFrom` to the Deployment from the base. The base itself has no `env`.

The `env-file` overlay is the same, except for the generator:

```yaml
configMapGenerator:
- name: hello-python-env
  envs:
  - demo.env
```

Kustomize only reads files inside the overlay folder, so `overlays/env-file/demo.env` is a copy of
`demo.env` from this folder.

### Render before you apply

Use `kubectl kustomize` to see the YAML that Kustomize generates, without changing the cluster:

```bash
cd python-server-env
kubectl kustomize kustomize/overlays/literals
```

Look at the generated ConfigMap:

```yaml
apiVersion: v1
data:
  APP_ENV: production
  GREETING: Hallo Hagenberg
kind: ConfigMap
metadata:
  name: hello-python-env-9fbfhgh49c
  namespace: demo-literals
```

The name has a **hash suffix**, and Kustomize updates the reference in the Deployment to use it.
The hash is calculated from the content. If you change a value, the ConfigMap gets a new name, the
Deployment changes, and Kubernetes restarts the pods automatically. Compare this with section 4,
where you needed `kubectl rollout restart` after editing the ConfigMap.

Compare two overlays:

```bash
diff <(kubectl kustomize kustomize/overlays/literals) <(kubectl kustomize kustomize/overlays/env-file)
```

### Deploy all three

```bash
kubectl apply -k kustomize/overlays/defaults
kubectl apply -k kustomize/overlays/literals
kubectl apply -k kustomize/overlays/env-file
kubectl get pods -A -l app=hello-python-env
```

Test each one through a port forward (or through its Ingress host in `/etc/hosts`):

```bash
kubectl port-forward -n demo-defaults svc/hello-python-env 8001:8000 &
kubectl port-forward -n demo-literals svc/hello-python-env 8002:8000 &
kubectl port-forward -n demo-env-file svc/hello-python-env 8003:8000 &
curl http://localhost:8001    # Hello world (environment: development, ...)
curl http://localhost:8002    # Hallo Hagenberg (environment: production, ...)
curl http://localhost:8003    # Servus from an env file (environment: staging, ...)
kill %1 %2 %3
```

### Change a value

Edit `GREETING` in `kustomize/overlays/literals/kustomization.yaml` and apply again:

```bash
kubectl apply -k kustomize/overlays/literals
kubectl get configmap,pods -n demo-literals
```

You see a new ConfigMap with a new hash, and a new pod replacing the old one. The old ConfigMap
stays until you delete it.

### Clean up

```bash
kubectl delete -k kustomize/overlays/defaults
kubectl delete -k kustomize/overlays/literals
kubectl delete -k kustomize/overlays/env-file
```

This also deletes the namespaces, because each overlay contains its own Namespace.

## What not to put in environment variables

Passwords and tokens belong in a Kubernetes **Secret** (`secretRef` / `secretKeyRef`), not in a
ConfigMap, a Containerfile or an env file in Git. Anyone who can run `podman inspect`, or
`kubectl get configmap`, can read these values in plain text.

## Exercises

1. Add a new variable `COLOR` and have the server return it. Give it a default in the Containerfile.
2. Run the container with `--env-file demo.env -e APP_ENV=override`. Which value wins?
3. Move `GREETING` from the ConfigMap into a Secret and load it with `secretKeyRef`.
4. Add a fourth Kustomize overlay `prod` that combines the env file with one extra literal
   (`literals:` and `envs:` in the same generator), and sets `replicas: 3`.

Previous: [3. python-server](../python-server/README.md) · Next: [5. python-server-storage](../python-server-storage/README.md)
