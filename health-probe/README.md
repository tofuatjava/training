# 7. health-probe

A small web application that calculates pi. Its only job is to produce CPU load, and to be
**unhealthy on purpose**. You use it to see how Kubernetes finds out whether a container really
works, not only whether its process is running. The kubelet answers three questions about every
container, each with its own **probe**:

| Probe | Question | When it fails |
|-------|----------|---------------|
| **startupProbe** | Has the application finished starting? | After `failureThreshold` failures: restart the container. Until it succeeds once, the other two probes do not run |
| **livenessProbe** | Is the process still working, or is it stuck? | Restart the container |
| **readinessProbe** | May this pod get requests right now? | Remove the pod from the Service. Nothing is restarted |

Without probes, Kubernetes only knows that the process exists. A process that hangs, or that is
still loading, looks exactly like a healthy one.

## Files

| File | Purpose |
|------|---------|
| `picalc.py` | The application: calculates pi, reports its health, and can be broken on purpose |
| `requirements.txt` | The Python packages the application needs: Flask |
| `Containerfile` | Builds the image and installs the packages with `pip` |
| `.containerignore` | Keeps everything except the two files above out of the build |
| `deployment/deployment-no-probes.yaml` | Stage 1: Deployment **without** probes |
| `deployment/deployment-liveness-readiness.yaml` | Stage 2: the same Deployment with a readiness and a liveness probe |
| `deployment/deployment-all-probes.yaml` | Stage 3: all three probes |
| `deployment/service.yaml` / `deployment/ingress.yaml` | Service and Ingress for the host `picalc.root.local` |

## The application

`picalc.py` is a [Flask](https://flask.palletsprojects.com/) application. `GET /` calculates pi with
the Gregory-Leibniz series (4/1 − 4/3 + 4/5 − …). The more terms, the more CPU it uses.

| Request | What it does |
|---------|--------------|
| `GET /` | Calculate pi with 100 000 terms. `/?n=5000000` uses more terms and more CPU (at most 50 000 000) |
| `GET /health/live` | **Liveness**: `200` while the worker sends a heartbeat, `503` when it has stopped |
| `GET /health/ready` | **Readiness**: `200` when the pod accepts requests, `503` when it is switched off or busy |
| `POST /admin/hang` | Simulate a deadlock: the worker stops, requests to `/` never finish |
| `POST /admin/crash` | Simulate a crash: the process exits with code 1 |
| `POST /admin/ready/off` | Report "not ready", for example for maintenance. `/admin/ready/on` switches it back |

| Variable | Default | Meaning |
|----------|---------|---------|
| `PORT` | `8080` | The port the server listens on |
| `STARTUP_DELAY` | `10` | Seconds of warm-up at startup. During the warm-up the server does not listen yet |
| `MAX_BUSY` | `2` | With this many calculations running at once, the pod reports "not ready" |
| `HEARTBEAT_TIMEOUT` | `5` | Seconds without a heartbeat before the liveness check fails |

### How the application reports its health

A probe looks at nothing but the HTTP status code: **200 to 399 is success**, anything else is a
failure, and so is no answer within `timeoutSeconds`. The JSON body is for you:

```bash
curl http://localhost:8080/health/ready
```

```json
{"checks":{"accepting":true,"busy":"0 of 2 calculations"},"host":"picalc-54cd7dbf47-45w9q","status":"ok"}
```

The two health endpoints check different things on purpose:

- **Liveness** checks only something that a **restart can fix**. A background thread, the "worker",
  sends a heartbeat every second. `/admin/hang` blocks this thread forever, as a deadlock would.
  The process is still running, but it does no more work. Only a restart helps.
- **Readiness** checks whether the pod **should get traffic right now**: not while it is switched off,
  and not while it is already busy with `MAX_BUSY` calculations. Both states pass by themselves, so
  a restart would only make things worse.

Never let the liveness check depend on another service, such as a database. If the database is
down, the kubelet restarts every pod of your application, and that does not bring the database
back.

The **warm-up** stands for an application that loads data or fills a cache before it can work.
`picalc.py` calculates pi for `STARTUP_DELAY` seconds before it opens its port. Until then, every
probe fails with `connection refused`.

### Try it without a container

You need Python 3 and Flask. Install Flask in a virtual environment, so it does not change your
system's Python:

```bash
cd health-probe
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
STARTUP_DELAY=3 .venv/bin/python picalc.py
# in a second terminal:
curl http://localhost:8080/
curl http://localhost:8080/health/live
```

Output:

```
Approximate value of pi: 3.1415826535897198 (100000 terms, 0.01 s, host: <your hostname>, started: 17:31:02)
{"checks":{"heartbeat":"1.0s ago (limit 5s)"},"host":"<your hostname>","status":"ok"}
```

`picalc.py` uses Flask's built-in server. Flask warns that it is a development server. For
production you would run the application with a WSGI server such as Gunicorn.

## The Containerfile

```dockerfile
FROM registry.access.redhat.com/hi/python:latest
LABEL MAINTAINER=thomas.fuerer@fh-hagenberg.at
USER root
COPY requirements.txt /app/
RUN ["python3", "-m", "pip", "install", "--no-cache-dir", "-r", "/app/requirements.txt"]
USER 65532
ENV PORT=8080 STARTUP_DELAY=10 MAX_BUSY=2 HEARTBEAT_TIMEOUT=5 PYTHONUNBUFFERED=1
WORKDIR /app
COPY picalc.py .
EXPOSE 8080
CMD ["picalc.py"]
ENTRYPOINT ["python3"]
```

New compared with the earlier steps: the application needs a package that is not part of Python.

- **`requirements.txt`** lists the packages with a fixed version (`flask==3.1.3`). Every build then
  installs the same version.
- **`RUN` in exec form.** The hardened base image has no shell. `RUN pip install ...` would need
  `/bin/sh`, so the command is written as a JSON list: `RUN ["program", "argument", ...]`.
- **`USER root` and `USER 65532`.** The image normally runs as user `65532`, who may not write to
  `/usr/local`, where `pip` installs packages. The build switches to `root` for the install and
  back afterwards, so the container still does not run as root.
- **Copy `requirements.txt` before `picalc.py`.** Podman caches every step of the build. When you
  change only `picalc.py`, the `pip install` step is taken from the cache and does not run again.
- **`PYTHONUNBUFFERED=1`** makes Python write its log lines at once, not in blocks. You see them
  in `podman logs` and `kubectl logs` immediately.

There is no `HEALTHCHECK` instruction. It belongs to the Docker image format, and Kubernetes
ignores it. Probes are configured in the Deployment.

Build the image:

```bash
cd health-probe
podman build -t health-probe .
```

## 1. Podman: health checks

Podman has its own health checks. It runs a **command inside the container** at a fixed interval.
The image has no `curl`, so the command uses Python. It is written as a JSON list, because there
is no shell to interpret a string:

```bash
podman run -d --name pi -p 8080:8080 \
  --health-cmd '["python3", "-c", "import urllib.request; urllib.request.urlopen(\"http://localhost:8080/health/live\", timeout=2)"]' \
  --health-interval 5s --health-retries 3 --health-start-period 15s \
  health-probe
```

| Option | Meaning |
|--------|---------|
| `--health-cmd` | The check. Exit code 0 means healthy. `urlopen` raises an error for a `503`, so Python exits with 1 |
| `--health-interval 5s` | Run the check every 5 seconds |
| `--health-retries 3` | 3 failures in a row: the container is `unhealthy` |
| `--health-start-period 15s` | Failures in the first 15 seconds do not count: time for the warm-up |

```bash
podman ps        # STATUS: Up 3 seconds (starting), later: Up 20 seconds (healthy)
curl http://localhost:8080/
```

Now let it hang and watch the status:

```bash
curl -X POST http://localhost:8080/admin/hang
watch -n 2 podman ps
```

After about 20 seconds the status is `(unhealthy)`. **That is all that happens.** The container
keeps running, and every request to `/` hangs:

```bash
curl -m 5 http://localhost:8080/       # curl: (28) Operation timed out
podman inspect pi --format '{{.State.Health.Status}} {{.State.Health.FailingStreak}}'
```

To restart an unhealthy container, Podman needs an extra option:

```bash
podman rm -f pi
podman run -d --name pi -p 8080:8080 \
  --health-cmd '["python3", "-c", "import urllib.request; urllib.request.urlopen(\"http://localhost:8080/health/live\", timeout=2)"]' \
  --health-interval 5s --health-retries 3 --health-start-period 15s \
  --health-on-failure restart \
  health-probe
sleep 15; curl -X POST http://localhost:8080/admin/hang
sleep 30; podman inspect pi --format '{{.RestartCount}} {{.State.Health.Status}}'    # 1 starting
```

Podman has only one kind of check. It has no readiness, because it has no load balancer that
could take a container out of service. Kubernetes separates the three questions.

```bash
podman rm -f pi
```

## 2. Kubernetes stage 1: no probes

You need a cluster and `kubectl`. For a local cluster in WSL, see
[Appendix: Minikube on Podman in WSL](../README.md#appendix-minikube-on-podman-in-wsl).
Build and push the image as described in step 3, with the name `health-probe`, or load it into
Minikube (appendix, section 7).

Start the Deployment with two replicas, and a **client** pod that you use to send requests from
inside the cluster. The client image (`ubi-minimal`) has `curl`:

```bash
kubectl create namespace demo
kubectl apply -n demo -f deployment/deployment-no-probes.yaml -f deployment/service.yaml -f deployment/ingress.yaml
kubectl run -n demo client --image=registry.access.redhat.com/ubi9/ubi-minimal:latest --command -- sleep infinity
```

In a second terminal, watch the pods during all the following steps:

```bash
kubectl get pods -n demo -l app=picalc -w
```

### The warm-up: Ready, but not listening

The Deployment sets `STARTUP_DELAY` to 20 seconds. Delete the pods and send requests at once:

```bash
kubectl delete pod -n demo -l app=picalc --wait=false
kubectl get pods -n demo -l app=picalc
kubectl exec -n demo client -- curl -s -m 3 http://picalc:8080/
```

```
NAME                      READY   STATUS    RESTARTS   AGE
picalc-5b4db657f8-7tmqf   1/1     Running   0          4s
picalc-5b4db657f8-8pgkp   1/1     Running   0          4s
command terminated with exit code 7
```

Both pods are `1/1 Ready` after 4 seconds, and the Service sends requests to them. But the server
is still warming up: `curl` exits with code 7, `connection refused`. Without a readiness probe,
**Ready only means that the container has started.**

### A hanging process: Running and Ready forever

Wait until the warm-up is over (20 seconds). Then pick one pod and let it hang. Use the pod's IP
address, so the request goes to exactly this pod and not through the Service:

```bash
POD=$(kubectl get pod -n demo -l app=picalc -o jsonpath='{.items[0].metadata.name}')
POD_IP=$(kubectl get pod -n demo $POD -o jsonpath='{.status.podIP}')
kubectl exec -n demo client -- curl -s -X POST http://$POD_IP:8080/admin/hang
```

Wait as long as you like. The pod stays `1/1 Running` with `0` restarts. Send a few requests
through the Service:

```bash
for i in 1 2 3 4 5 6; do kubectl exec -n demo client -- curl -s -m 3 -o /dev/null -w '%{http_code}\n' http://picalc:8080/; done
```

About half of them end with `000` and exit code 28 (timeout): those went to the hanging pod. Its
own health check knows that something is wrong, but nobody asks it:

```bash
kubectl exec -n demo client -- curl -s http://$POD_IP:8080/health/live
```

```json
{"checks":{"heartbeat":"43.5s ago (limit 5s)"},"host":"picalc-5b4db657f8-7tmqf","status":"failing"}
```

### A crash: restarted without any probe

```bash
POD=$(kubectl get pod -n demo -l app=picalc -o jsonpath='{.items[1].metadata.name}')
POD_IP=$(kubectl get pod -n demo $POD -o jsonpath='{.status.podIP}')
kubectl exec -n demo client -- curl -s -X POST http://$POD_IP:8080/admin/crash
kubectl get pod -n demo $POD
```

`RESTARTS` is `1`. When the process exits, the kubelet sees it and restarts the container
(`restartPolicy: Always`). **A crash needs no probe. A hang does.**

## 3. Kubernetes stage 2: readiness and liveness

Compare the two Deployments, then apply the new one:

```bash
diff deployment/deployment-no-probes.yaml deployment/deployment-liveness-readiness.yaml
kubectl apply -n demo -f deployment/deployment-liveness-readiness.yaml
```

```yaml
        readinessProbe:               # may this pod get requests right now?
          httpGet:
            path: /health/ready
            port: http
          periodSeconds: 5            # check every 5 s
          timeoutSeconds: 2           # no answer within 2 s counts as a failure
          failureThreshold: 2         # 2 failures in a row: remove from the Service
          successThreshold: 1         # 1 success: add to the Service again
        livenessProbe:                # is the process still working?
          httpGet:
            path: /health/live
            port: http
          initialDelaySeconds: 30     # do not check during the warm-up (20 s)
          periodSeconds: 5
          timeoutSeconds: 2
          failureThreshold: 3         # 3 failures in a row: restart the container
```

`port: http` refers to the name of the container port. If the port number changes, the probes
follow it.

### The rolling update waits for readiness

Look at the pods while the update runs:

```
NAME                      READY   STATUS    RESTARTS   AGE
picalc-5b4db657f8-7tmqf   1/1     Running   0          88s
picalc-5b4db657f8-8pgkp   1/1     Running   0          88s
picalc-d95974cff-2h7xm    0/1     Running   0          11s
```

The new pod is `0/1` for the 20 seconds of its warm-up. The Deployment stops an old pod only
when a new one is Ready. Your users never reach a pod that is still starting.

### Readiness: take a pod out of the Service

Switch one pod to "not ready":

```bash
POD=$(kubectl get pod -n demo -l app=picalc -o jsonpath='{.items[0].metadata.name}')
POD_IP=$(kubectl get pod -n demo $POD -o jsonpath='{.status.podIP}')
kubectl exec -n demo client -- curl -s -X POST http://$POD_IP:8080/admin/ready/off
```

Within 10 seconds (2 failures × 5 s) the pod is `0/1`, but still `Running` with `0` restarts.
The Service no longer sends it requests:

```bash
kubectl get endpointslices -n demo -l kubernetes.io/service-name=picalc \
  -o jsonpath='{range .items[*].endpoints[*]}{.targetRef.name} ready={.conditions.ready}{"\n"}{end}'
for i in 1 2 3 4 5 6; do kubectl exec -n demo client -- curl -s http://picalc:8080/ | grep -o 'host: [^,]*'; done
```

```
picalc-d95974cff-2h7xm ready=false
picalc-d95974cff-xpgct ready=true
```

All six answers come from the other pod. The kubelet records the failures as events:

```bash
kubectl describe pod -n demo $POD | grep Unhealthy
```

```
Warning  Unhealthy  3s (x4 over 13s)  kubelet  Readiness probe failed: HTTP probe failed with statuscode: 503
```

Switch it back on, and the pod is `1/1` again after the next check:

```bash
kubectl exec -n demo client -- curl -s -X POST http://$POD_IP:8080/admin/ready/on
```

The same happens when a pod is **overloaded**. Start two long calculations on the same pod
(`MAX_BUSY` is 2) and look at its readiness while they run:

```bash
kubectl exec -n demo client -- sh -c "
  curl -s 'http://$POD_IP:8080/?n=50000000' >/dev/null &
  curl -s 'http://$POD_IP:8080/?n=50000000' >/dev/null &
  sleep 12; curl -s http://$POD_IP:8080/health/ready"
```

```json
{"checks":{"accepting":true,"busy":"2 of 2 calculations"},"host":"picalc-d95974cff-2h7xm","status":"failing"}
```

The pod is `0/1` until the calculations are done. New requests go to the other pod in the
meantime.

### Liveness: restart a hanging process

Now let a pod hang, as in stage 1:

```bash
kubectl exec -n demo client -- curl -s -X POST http://$POD_IP:8080/admin/hang
```

```
picalc-d95974cff-xpgct   1/1   Running   0             2m9s
picalc-d95974cff-xpgct   1/1   Running   0             2m14s
picalc-d95974cff-xpgct   0/1   Running   1 (3s ago)    2m19s
picalc-d95974cff-xpgct   1/1   Running   1 (23s ago)   2m39s
```

About 20 seconds after the hang, `RESTARTS` goes up: 5 seconds until the heartbeat counts as
stopped, then 3 failed checks, 5 seconds apart. The new container warms up for 20 seconds (`0/1`),
then it is Ready again.

```bash
kubectl get events -n demo --field-selector involvedObject.name=$POD
```

```
Warning   Unhealthy   Liveness probe failed: HTTP probe failed with statuscode: 503
Normal    Killing     Container picalc failed liveness probe, will be restarted
```

Note that the pod stayed `1/1` while it was hanging, because `/health/ready` still answered.
For those 20 seconds it got requests that it never answered. Exercise 2 fixes that.

### The problem with `initialDelaySeconds`

The liveness probe waits 30 seconds before its first check, because the warm-up takes 20. What if
the warm-up takes longer, for example because a cache has grown, or the node is busy?

```bash
kubectl set env -n demo deployment/picalc STARTUP_DELAY=60
```

```
NAME                      READY   STATUS    RESTARTS      AGE
picalc-755c8b6695-pbx6n   0/1     Running   3 (30s ago)   2m31s
picalc-d95974cff-2h7xm    1/1     Running   0             5m47s
picalc-d95974cff-xpgct    1/1     Running   1 (3m9s ago)  5m25s
```

The new pod never becomes Ready. After 30 seconds, the liveness probe starts checking. After
3 more failures it restarts the container, which starts its warm-up from the beginning, and so on.
After a few rounds the pod is in `CrashLoopBackOff`:

```
Warning   Unhealthy   Liveness probe failed: Get "http://10.244.0.37:8080/health/live": dial tcp 10.244.0.37:8080: connect: connection refused
Normal    Killing     Container picalc failed liveness probe, will be restarted
```

The readiness probe protects you here: the old pods keep running, because the new one never
became Ready. The rollout simply hangs.

You could raise `initialDelaySeconds` to 90. Then every hang during normal operation is found
90 seconds later than necessary. That is the dilemma: one number for two jobs.

## 4. Kubernetes stage 3: the startup probe

```bash
diff deployment/deployment-liveness-readiness.yaml deployment/deployment-all-probes.yaml
```

```yaml
        startupProbe:                 # has the application finished starting?
          httpGet:
            path: /health/live        # usually the same check as the liveness probe
            port: http
          periodSeconds: 5
          failureThreshold: 24        # up to 24 x 5 s = 2 minutes to start
        ...
        livenessProbe:
          httpGet:
            path: /health/live
            port: http
          periodSeconds: 5            # no initialDelaySeconds: the startup probe waits
```

The startup probe runs **only until it succeeds once**. While it runs, the kubelet runs neither
the liveness nor the readiness probe. The warm-up may take up to 2 minutes, and as soon as the
application is up, the liveness probe takes over with its short timing.

Apply it with the slow warm-up from above:

```bash
kubectl apply -n demo -f deployment/deployment-all-probes.yaml
kubectl set env -n demo deployment/picalc STARTUP_DELAY=60
kubectl rollout status -n demo deployment/picalc
kubectl get pods -n demo -l app=picalc
```

```
NAME                      READY   STATUS    RESTARTS   AGE
picalc-54cd7dbf47-45w9q   1/1     Running   0          2m11s
picalc-54cd7dbf47-q2m5c   1/1     Running   0          65s
```

60 seconds of warm-up, `0` restarts. The failed startup checks appear only as warnings:

```
Warning   Unhealthy   Startup probe failed: Get "http://10.244.0.38:8080/health/live": dial tcp 10.244.0.38:8080: connect: connection refused
```

`kubectl describe pod` lists all three probes with their settings:

```bash
kubectl describe pod -n demo -l app=picalc | grep -E '^\s+(Startup|Liveness|Readiness):'
```

```
    Liveness:   http-get http://:http/health/live delay=0s timeout=2s period=5s #success=1 #failure=3
    Readiness:  http-get http://:http/health/ready delay=0s timeout=2s period=5s #success=1 #failure=2
    Startup:    http-get http://:http/health/live delay=0s timeout=1s period=5s #success=1 #failure=24
```

Let a pod hang once more: the liveness probe finds it as quickly as in stage 2.

## Details

### Probe types

| Type | Success | Use it for |
|------|---------|------------|
| `httpGet` | HTTP status 200–399 | Web applications. Used in this step |
| `tcpSocket` | The port accepts a connection | Servers that do not speak HTTP, for example a database. Says only that the port is open |
| `exec` | The command exits with 0 | A check program inside the image. Needs that program in the image. The hardened image here has no shell and no `curl` |
| `grpc` | The gRPC health service answers `SERVING` | gRPC servers |

The kubelet runs the probes. `httpGet` and `tcpSocket` connect to the **pod IP** from the node, so
they do not go through the Service and do not depend on the pod's own readiness.

### The settings

| Field | Default | Meaning |
|-------|---------|---------|
| `initialDelaySeconds` | 0 | Wait this long after the container starts before the first check |
| `periodSeconds` | 10 | Time between two checks |
| `timeoutSeconds` | 1 | No answer within this time counts as a failure |
| `failureThreshold` | 3 | Failures in a row until the probe counts as failed |
| `successThreshold` | 1 | Successes in a row until the probe counts as successful again. Must be 1 for liveness and startup |
| `terminationGracePeriodSeconds` | from the pod | Liveness and startup only: how long the container may take to stop after a failed probe |

Rules of thumb:

- **Time to detect a failure** ≈ `failureThreshold × periodSeconds`. For the liveness probe here:
  3 × 5 s = 15 s, plus the 5 s heartbeat timeout of the application.
- **Longest start allowed** = `failureThreshold × periodSeconds` of the startup probe. Give it a
  generous margin: it costs nothing when the application starts quickly.
- Make the liveness probe **more tolerant** than the readiness probe. Under load, a pod should
  first leave the Service and get time to catch up, and not be restarted at once.
- Keep `timeoutSeconds` realistic. A container that is throttled by its CPU limit (step 6) may
  answer slowly under load. With a timeout that is too short, the liveness probe restarts pods
  exactly when they are busiest.

### Shutting down

When a pod is deleted, or a liveness probe fails, the kubelet sends `SIGTERM` and waits
`terminationGracePeriodSeconds` (default 30 s) before it sends `SIGKILL`. A process with PID 1
gets no default handler for `SIGTERM`, so Python would simply ignore it, and every restart
would take 30 seconds. `picalc.py` therefore handles the signal and exits at once:

```python
signal.signal(signal.SIGTERM, stop)
```

A pod that is shutting down is taken out of the Service at once, whatever its readiness probe
says.

### Why the application has no health-check library

A first version of `picalc.py` used the package `healthcheck` (version 1.3.3, the latest). It
imports the module `imp`, which was removed in Python 3.12, so it no longer starts with the Python
in the base image (3.15). A health endpoint is a few lines of Flask, as you can see in `picalc.py`.

## Clean up

```bash
kubectl delete -n demo -f deployment/deployment-all-probes.yaml -f deployment/service.yaml -f deployment/ingress.yaml
kubectl delete -n demo pod client
kubectl delete namespace demo
```

## Exercises

1. In stage 3, set `STARTUP_DELAY` to 150. What happens, and after how many seconds? Change
   the startup probe so that the pod starts.
2. A hanging pod stays Ready until the liveness probe restarts it. Change `/health/ready` in
   `picalc.py` so that it also fails when the heartbeat has stopped. How long does the hanging pod
   get requests now?
3. Change the liveness probe to `tcpSocket` on port `http`. Let a pod hang. Is it restarted? Why not?
4. Set `MAX_BUSY` to 1 and scale the Deployment to 3 replicas. Send 6 long calculations
   (`/?n=50000000`) through the Service at once and watch `kubectl get pods -w`. What happens
   when all pods are busy at the same time?
5. Set the CPU limit to `50m` and the liveness `timeoutSeconds` to 1. Start a long calculation.
   Does the liveness probe still answer in time? Look at the events.
6. Switch the readiness of **both** pods off. What does `curl http://picalc:8080/` return now? What
   would a user see through the Ingress?

Previous: [6. resource-sizing](../resource-sizing/README.md) · Next: [8. scaling](../scaling/README.md)
