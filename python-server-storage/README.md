# 5. python-server-storage

A small web application where you can upload files. It writes every upload to the directory
`/data` in the container. You use it to see what happens to data written in a container:

1. **Without a volume**, the files are written into the container itself. They are lost as soon
   as the container is replaced: after a restart, a deleted pod or an update.
2. **With a PersistentVolumeClaim (PVC)** mounted at `/data`, the files are stored outside the
   container. They survive restarts, deleted pods and even a deleted Deployment.

The image is the same in both cases. Only the Deployment changes.

## Files

| File | Purpose |
|------|---------|
| `src/` | The application: a web page to upload, list, download and delete files (see [Code structure](#code-structure)) |
| `Containerfile` | Builds the image and prepares a writable `/data` directory |
| `deployment/deployment-ephemeral.yaml` | Stage 1: Deployment **without** a volume |
| `deployment/pvc.yaml` | Stage 2: the PersistentVolumeClaim, a request for 1 GiB of storage |
| `deployment/deployment-persistent.yaml` | Stage 2: the same Deployment, with the PVC mounted at `/data` |
| `deployment/service.yaml` / `deployment/ingress.yaml` | Service and Ingress for the host `upload-server.root.local` |

## The application

The application uses only the Python standard library, like the servers in steps 3 and 4. Open it
in a browser and you see:

- a coloured box that tells you where `/data` is stored:
  - **orange, "Ephemeral"**: in the container's own filesystem
  - **green, "Persistent"**: on a mounted volume, with its filesystem type and source
- the host name (on Kubernetes: the **pod name**) and the time the server **started**. If either
  one changes, you are talking to a new container.
- an upload form and the list of uploaded files (images get a thumbnail)
- a button **"Stop this server process"**. The process exits with code 1, as if the
  application crashed, and Kubernetes restarts the container.

| Variable | Default | Meaning |
|----------|---------|---------|
| `UPLOAD_DIR` | `/data` | Where uploaded files are stored |
| `PORT` | `8000` | The port the server listens on |
| `MAX_UPLOAD_MB` | `10` | Larger uploads are rejected with `413` |

| Request | What it does |
|---------|--------------|
| `GET /` | The web page |
| `POST /upload` | Upload a file (form field `file`), for example `curl -F file=@photo.jpg .../upload` |
| `GET /files/<name>` | Download a file |
| `POST /delete/<name>` | Delete a file |
| `POST /crash` | Stop the server process (exit code 1) |

The server writes a log line for every saved file.

To try it without a container (needs Python 3.10 or later):

```bash
UPLOAD_DIR=./uploads PORT=8080 python3 src/server.py
```

### Code structure

The application is split into small modules with one job each. HTML and CSS are separate
files, not strings in the Python code.

```
src/
├── server.py          # entry point: reads the config, wires the parts together, starts the server
├── config.py          # Config: UPLOAD_DIR, PORT, MAX_UPLOAD_MB from the environment
├── http_server.py     # UploadServer: listens on IPv4 and IPv6, passes requests to the handler
├── http_handler.py    # UploadRequestHandler: routes requests, turns results into HTTP responses
├── uploads.py         # UploadApp: what the application does (list, save, download, delete), no HTTP
├── storage.py         # UploadStorage: the files in the upload directory and where it is stored
├── mounts.py          # find_mount(): which mount a path is on (/proc/self/mountinfo)
├── multipart.py       # parse_uploaded_files(): reads files from a multipart/form-data body
├── pages.py           # PageRenderer: fills the HTML templates
├── templates/         # index.html, file_table.html, file_row.html, no_files.html
└── static/style.css   # the stylesheet, served at /static/style.css
```

The dependencies point in one direction: `http_handler` → `uploads` → `storage` → `mounts`.
Only `http_handler.py` knows about HTTP, and only `storage.py` touches the file system. To find
out where the files are stored, look at `UploadStorage.location()` in `storage.py`.

The templates use Python's `string.Template`: `$name` marks a placeholder. `pages.py` escapes
every value that comes from a user (file names) before it puts it into the HTML.

## The Containerfile

```dockerfile
FROM registry.access.redhat.com/ubi9/ubi-minimal:latest AS prepare
RUN mkdir -p /prepare/data && chmod 775 /prepare/data

FROM registry.access.redhat.com/hi/python:latest
LABEL MAINTAINER=thomas.fuerer@fh-hagenberg.at
COPY --from=prepare --chown=65532:0 /prepare/ /
ENV UPLOAD_DIR=/data PORT=8000 MAX_UPLOAD_MB=10
WORKDIR /app
COPY src/ .
EXPOSE 8000
CMD ["server.py"]
ENTRYPOINT ["python3"]
```

`WORKDIR /app` creates the folder `/app` and makes it the current directory. `COPY src/ .` copies
the whole application into it: the Python modules, templates and stylesheet. These files belong
to `root`, so the application can read them but not change them. Only `/data` is writable.

Two more new things compared with step 4:

- **The image does not run as root.** It runs as user `65532`. That user may not create
  directories in `/`, so `/data` must exist in the image and belong to that user. The runtime
  image has no shell, so `RUN mkdir` is not possible there.
- **A multi-stage build** solves this. The first stage (`prepare`) uses an image that has a shell
  and creates the directory. The second stage copies only that directory into the final image.
  Nothing else from the first stage ends up in the image. `COPY` copies the *contents* of a
  directory, so the build copies the parent folder `/prepare/` to get `data` itself.
  `--chown` sets the owner. Without it, `COPY` gives the files to `root`.

There is no `VOLUME /data` instruction. With it, Podman would attach a new anonymous volume to
every container, and stage 1 of this demo would not show the container's own filesystem.

## 1. Podman: the container's writable layer

Build the image and start a container **without** a volume:

```bash
cd python-server-storage
podman build -t python-server-storage .
podman run -d --name upload -p 8080:8000 python-server-storage
```

Open <http://localhost:8080> and upload a file, or use `curl`:

```bash
curl -F file=@Containerfile http://localhost:8080/upload
```

```
saved Containerfile
```

An image is read-only. Every container gets its own thin **writable layer** on top of it, and
all changes go there. `podman diff` shows them:

```bash
podman diff upload
```

```
C /etc
C /etc/passwd
C /data
A /data/Containerfile
```

`A` means added, `C` changed. (Podman itself changes `/etc/passwd` when it starts the container.)

A restart keeps the same container, and with it the same layer:

```bash
podman restart upload
curl -s http://localhost:8080 | grep -o 'Files ([0-9]*)'    # Files (1)
```

But a **new** container starts from the image again, with an empty layer. That is exactly what
happens when you update to a new image version:

```bash
podman rm -f upload
podman run -d --name upload -p 8080:8000 python-server-storage
curl -s http://localhost:8080 | grep -o 'Files ([0-9]*)'    # Files (0)
```

The file is gone.

### Podman with a volume

A **volume** is storage that Podman manages outside of any container. Create one and mount it at
`/data`:

```bash
podman rm -f upload
podman volume create uploads
podman run -d --name upload -p 8080:8000 -v uploads:/data python-server-storage
curl -F file=@Containerfile http://localhost:8080/upload
```

The box on the page is green now: `volume mounted at /data`. Replace the container:

```bash
podman rm -f upload
podman run -d --name upload -p 8080:8000 -v uploads:/data python-server-storage
curl -s http://localhost:8080 | grep -o 'Files ([0-9]*)'    # Files (1)
```

The file is still there. `podman diff upload` no longer lists it, because it is not in the
container. Look at the volume:

```bash
podman volume inspect uploads        # "Mountpoint" is the folder on your host
podman volume ls
```

When an empty volume is mounted for the first time, Podman copies the content of `/data` from
the image into it, including owner and permissions. That is why the volume is writable for user
`65532`.

Clean up:

```bash
podman rm -f upload
podman volume rm uploads
```

## 2. Kubernetes stage 1: no volume

You need a cluster and `kubectl`. For a local cluster in WSL, see
[Appendix: Minikube on Podman in WSL](../README.md#appendix-minikube-on-podman-in-wsl).
Build and push the image as described in step 3, with the name `python-server-storage`, or load
it into Minikube (appendix, section 7).

```bash
kubectl create namespace demo
kubectl apply -n demo -f deployment/deployment-ephemeral.yaml -f deployment/service.yaml -f deployment/ingress.yaml
kubectl get pods -n demo
kubectl port-forward -n demo svc/upload-server 8000:8000
```

Open <http://localhost:8000> (or <http://upload-server.root.local> through the Ingress) and
upload one or two files. The box is orange: `container filesystem (overlay)`.

### Container restart

Click **"Stop this server process"**, wait a few seconds, then reload the page.

```bash
kubectl get pods -n demo
```

```
NAME                             READY   STATUS    RESTARTS     AGE
upload-server-5c7788794c-j679g   1/1     Running   1 (8s ago)   14s
```

It is the same pod (same name), but `RESTARTS` is `1` and the files are gone. Unlike
`podman restart`, Kubernetes never restarts the old container: it always creates a **new**
container from the image, with an empty writable layer.

### Deleted pod

Upload a file again, then delete the pod:

```bash
kubectl delete pod -n demo -l app=upload-server
kubectl get pods -n demo
```

The Deployment creates a new pod with a new name. The page shows a new host name and start
time, and no files. This happens all the time in a real cluster: on every update
(`kubectl rollout restart`, a new image), when a node is drained for maintenance, when a node
fails, or when a pod is evicted because the node runs out of memory.

The `port-forward` is bound to the old pod and stops working. Start it again after each
pod change.

## 3. Kubernetes stage 2: a PersistentVolumeClaim

Kubernetes separates the **request** for storage from the storage itself:

| Object | Who creates it | What it is |
|--------|----------------|------------|
| **PersistentVolumeClaim (PVC)** | You, in your namespace | "I need 1 GiB that one node can read and write." |
| **StorageClass** | The cluster admin | A kind of storage and how to create it (local disk, NFS, cloud disk, ...) |
| **PersistentVolume (PV)** | Usually the StorageClass, automatically | The real piece of storage, bound to exactly one PVC |

Look at the storage classes of your cluster first:

```bash
kubectl get storageclass
```

```
NAME                 PROVISIONER                RECLAIMPOLICY   VOLUMEBINDINGMODE   ALLOWVOLUMEEXPANSION   AGE
standard (default)   k8s.io/minikube-hostpath   Delete          Immediate           false                  2h
```

On k3s it is `local-path (default)`. The PVC in `pvc.yaml` names no class, so it gets the
default one:

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: upload-data
spec:
  accessModes:
  - ReadWriteOnce
  resources:
    requests:
      storage: 1Gi
```

Create it:

```bash
kubectl apply -n demo -f deployment/pvc.yaml
kubectl get pvc,pv -n demo
```

```
NAME                                STATUS   VOLUME                                     CAPACITY   ACCESS MODES   STORAGECLASS
persistentvolumeclaim/upload-data   Bound    pvc-42609633-5c6e-4796-8141-6eb843abbee7   1Gi        RWO            standard

NAME                                                        CAPACITY   ACCESS MODES   RECLAIM POLICY   STATUS   CLAIM
persistentvolume/pvc-42609633-5c6e-4796-8141-6eb843abbee7   1Gi        RWO            Delete           Bound    demo/upload-data
```

The StorageClass created a PV for the claim and **bound** them together. This is called
*dynamic provisioning*. On k3s the PVC stays `Pending` until a pod uses it
(`VOLUMEBINDINGMODE: WaitForFirstConsumer`). That is normal: the PV is then created on the node
where the pod runs.

A PV has no namespace. It belongs to the cluster. The PVC is in your namespace.

### Mount the claim in the Deployment

Compare the two Deployments:

```bash
diff deployment/deployment-ephemeral.yaml deployment/deployment-persistent.yaml
```

Mounting a volume always takes two parts:

```yaml
    spec:
      securityContext:
        fsGroup: 65532
      containers:
      - name: upload-server
        ...
        volumeMounts:            # 2. where the volume appears in the container
        - name: uploads
          mountPath: /data
      volumes:                   # 1. which volumes the pod uses
      - name: uploads
        persistentVolumeClaim:
          claimName: upload-data
```

- `volumes` is on the **pod** level. It gives the PVC a local name (`uploads`).
- `volumeMounts` is on the **container** level. It mounts that volume at a path. Everything
  that was in `/data` in the image is hidden behind the mount.
- `fsGroup` and `strategy: Recreate` are explained under [Details](#details).

Ask the cluster what would change, then apply. Both files define the same Deployment
`upload-server`, so this updates it:

```bash
kubectl diff -n demo -f deployment/deployment-persistent.yaml
kubectl apply -n demo -f deployment/deployment-persistent.yaml
kubectl rollout status -n demo deployment/upload-server
kubectl port-forward -n demo svc/upload-server 8000:8000
```

The files from stage 1 are gone, because the update replaced the pod. The box is green now,
for example `volume mounted at /data (ext4, source: /dev/sdd)`. Upload a few files, then try
everything that lost them before:

1. **Container restart:** click "Stop this server process". `RESTARTS` goes up by one.
2. **Deleted pod:**

   ```bash
   kubectl delete pod -n demo -l app=upload-server
   ```

3. **Deleted Deployment:**

   ```bash
   kubectl delete -n demo deployment upload-server
   kubectl apply -n demo -f deployment/deployment-persistent.yaml
   ```

After each step, start the port forward again and reload the page: new pod name, new start
time, **same files**. The data belongs to the PVC, not to the pod.

### Look at the storage

```bash
kubectl exec -n demo deploy/upload-server -- python3 -c "import os; print(os.listdir('/data'))"
kubectl describe pvc -n demo upload-data           # "Used By" shows the pod
kubectl get pv -o yaml | grep -A1 -E 'hostPath:|local:'
```

The last command shows the folder on the node where the files really are. On Minikube you can
look inside it:

```bash
minikube ssh -- ls -l <path>
```

## Details

### Access modes

| Mode | Short | Meaning |
|------|-------|---------|
| `ReadWriteOnce` | RWO | Mounted read-write by **one node** (all pods on that node may use it) |
| `ReadOnlyMany` | ROX | Mounted read-only by many nodes |
| `ReadWriteMany` | RWX | Mounted read-write by many nodes. Needs a shared file system such as NFS or CephFS |
| `ReadWriteOncePod` | RWOP | Mounted by exactly one pod |

Local storage (Minikube `standard`, k3s `local-path`) only supports RWO. If you scale to two
replicas, all pods must run on the node that has the volume. On a multi-node cluster, extra pods
then stay `Pending`.

### `strategy: Recreate`

By default a Deployment uses `RollingUpdate`: it starts the new pod first and stops the old one
when the new one is ready. With an RWO volume on a multi-node cluster, the new pod may land on
another node and wait forever for the volume that the old pod still holds. `Recreate` stops the
old pod first. The price is a short downtime during each update.

### `fsGroup`

The container runs as user `65532`, but a fresh volume often belongs to `root` with mode `755`.
Then every upload fails with:

```
cannot write to /data: Permission denied (running as uid 65532, gid 0)
```

`fsGroup: 65532` tells Kubernetes to give the volume to group `65532` and to add that group to
the container's processes. `hostPath` volumes ignore it. Minikube's provisioner creates such
volumes, but with mode `777`, so they work anyway. On k3s (`local-path`) the folder also gets
mode `777`. On cloud disks and most other storage, `fsGroup` is what makes the volume writable.

### Reclaim policy: when is the data really gone?

| You delete ... | The data |
|----------------|----------|
| the container (restart, crash) | stays |
| the pod | stays |
| the Deployment | stays |
| the **PVC** | depends on the PV's reclaim policy. `Delete` (the default of most classes) deletes the PV **and the data**. `Retain` keeps the PV and its data. An admin must clean it up by hand |
| the **namespace** | deletes the PVC in it, see above |

### Ingress and upload size

The NGINX Ingress controller rejects request bodies larger than 1 MB with `413 Request Entity
Too Large`. The error comes from NGINX, so the server never sees the request. `ingress.yaml`
raises the limit:

```yaml
  annotations:
    nginx.ingress.kubernetes.io/proxy-body-size: 10m
```

Traefik (k3s) has no such limit. If you switch `ingressClassName` to `traefik`, the annotation
has no effect.

### Other volume types

| Volume | Lives as long as | Typical use |
|--------|------------------|-------------|
| none (writable layer) | the container | nothing that must be kept |
| `emptyDir` | the **pod**: survives container restarts, not a deleted pod | caches, scratch space, files shared between containers of one pod |
| `configMap` / `secret` | the ConfigMap or Secret | configuration files |
| `persistentVolumeClaim` | the PVC | databases, uploads, anything to keep |

## Clean up

```bash
kubectl delete -n demo -f deployment/deployment-persistent.yaml -f deployment/service.yaml -f deployment/ingress.yaml
kubectl get pv                                  # the PV is still there, bound to the PVC
kubectl delete -n demo -f deployment/pvc.yaml   # now the data is deleted (reclaim policy Delete)
kubectl get pv                                  # gone
kubectl delete namespace demo
```

## Exercises

1. Replace the PVC in `deployment-persistent.yaml` with an `emptyDir: {}` volume. Upload a file,
   click "Stop this server process", then delete the pod. When are the files lost?
2. Scale the persistent Deployment to two replicas. Upload files several times and reload the page.
   Do both pods see the same files? Why does this work on Minikube, and what would happen with
   two nodes?
3. Create a second PVC `upload-data-2` and switch the Deployment to it. Where are your files?
   Switch back.
4. Set `MAX_UPLOAD_MB` to `1` in the Deployment and upload a larger file. Then remove the
   `proxy-body-size` annotation, set `MAX_UPLOAD_MB` back to `10`, and upload a 2 MB file through the
   Ingress. Which component answers with `413` in each case? (Hint: look at the response body.)
5. Change the PV's reclaim policy to `Retain` before you delete the PVC
   (`kubectl patch pv <name> -p '{"spec":{"persistentVolumeReclaimPolicy":"Retain"}}'`).
   What is the PV's status afterwards?

Previous: [4. python-server-env](../python-server-env/README.md) · Next: [6. resource-sizing](../resource-sizing/README.md)
