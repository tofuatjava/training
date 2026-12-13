# 8. scaling

What do you do when your application gets more requests than it can answer? There are two ways:

| | Vertical scaling ("scale up") | Horizontal scaling ("scale out") |
|---|---|---|
| What changes | The **size** of one instance: more CPU, more memory | The **number** of instances |
| In Kubernetes | Change `resources` of the pod | Change `replicas` of the Deployment |
| Automatically with | Vertical Pod Autoscaler (an add-on) | **HorizontalPodAutoscaler (HPA)**, built in |

In this step you put load on the pi calculator from step 7 with the load-testing tool
[k6](https://grafana.com/docs/k6/latest/). You make one pod bigger, then you add more pods, first by
hand and then with a HorizontalPodAutoscaler. You measure each step. At the end you know:

- why vertical scaling has a ceiling, and why it often means a restart
- why horizontal scaling works **without an outage**
- what horizontal scaling demands from the **application**: a fast start, a graceful shutdown, and
  no state inside the pod

## Files

| File | Purpose |
|------|---------|
| `k8s/deployment.yaml` | picalc with one replica, all three probes from step 7, and a small CPU limit |
| `k8s/deployment-graceful.yaml` | The same Deployment with a graceful shutdown (`preStop`) |
| `k8s/service.yaml` | The Service `picalc` |
| `k8s/hpa.yaml` | The HorizontalPodAutoscaler: 1 to 5 pods, 60 % CPU |
| `load/constant.js` | k6: a fixed number of requests per second |
| `load/throughput.js` | k6: as many requests per second as possible |
| `load/ramp.js` | k6: a quiet phase, a rush, and quiet again, in 7 minutes |

The application is the image from step 7, `quay.io/fhhagenberg/training/health-probe`. It is not
changed. For section 5 you also use the upload server from
[step 5](../python-server-storage/README.md).

## Before you start

You need a cluster and `kubectl`. For a local cluster in WSL, see
[Appendix: Minikube on Podman in WSL](../README.md#appendix-minikube-on-podman-in-wsl).

The HPA needs to know how much CPU every pod uses. The **metrics-server** collects these
numbers. On Minikube, switch it on (k3s has it already):

```bash
minikube addons enable metrics-server
kubectl top nodes        # works after about a minute
```

Create the namespace, the Deployment and the Service, and the **client** pod from step 7:

```bash
cd scaling
kubectl create namespace demo
kubectl apply -n demo -f k8s/deployment.yaml -f k8s/service.yaml
kubectl run -n demo client --image=registry.access.redhat.com/ubi9/ubi-minimal:latest --command -- sleep infinity
```

Compared with stage 3 of step 7, the Deployment starts with one replica, warms up faster, lets a
busy pod stay in the Service, and has a smaller CPU limit. The probes are the same, with shorter
intervals, and the liveness probe waits up to 5 seconds for an answer:

```yaml
spec:
  replicas: 1
  ...
        env:
        - name: STARTUP_DELAY         # a short warm-up: new pods help sooner
          value: "5"
        - name: MAX_BUSY              # a pod under load should queue requests,
          value: "100"                # not leave the Service (see step 7)
        resources:
          requests:
            cpu: "200m"               # the HPA measures CPU usage against this value
            memory: "64Mi"
          limits:
            cpu: "250m"               # small on purpose: one pod is overloaded quickly
            memory: "128Mi"
```

## The load generator: k6

k6 runs a JavaScript file that describes the load: how many requests, how fast, and for how long.
At the end it prints a summary. You do not need to install it. It runs as a pod **inside the
cluster**, from the image `grafana/k6`.

Why inside the cluster? The test must go through the **Service**, which spreads the requests across
all pods. `kubectl port-forward svc/picalc` would send every request to **one** pod, so you would
never see the effect of a second pod.

Define a short shell function for it:

```bash
loadtest() {
  kubectl run -n demo k6 --rm -i --quiet --restart=Never --image=grafana/k6:2.4.0 -- run --quiet "$@"
}
```

| Part | Meaning |
|------|---------|
| `kubectl run ... --rm -i` | Start a pod, pass your terminal's input to it, delete it at the end |
| `run --quiet` | The k6 command: run a test, without a progress bar |
| `"$@"` | Your arguments, for example `-e RATE=5 - < load/constant.js` |
| `-e RATE=5` | A setting for the script. The scripts read it as `__ENV.RATE` |
| `- < load/constant.js` | `-` tells k6 to read the script from its input, `<` sends the file there |

The three scripts produce load in two different ways:

- **`constant.js`: a fixed number of requests per second** (`RATE`). New requests arrive whether
  the server is fast or slow, just as on the internet: your users do not wait for each other. This
  shows what happens to an overloaded server.
- **`throughput.js`: as fast as possible.** `VUS` virtual users each send a request, wait for the
  answer and send the next one. The faster the server, the more requests. This measures the
  maximum **throughput** of a server.
- **`ramp.js`** works like `constant.js`, but the rate changes over time: 5 requests per second, a
  rush up to 25 (`PEAK`), and back to 5.

Try it:

```bash
loadtest -e RATE=5 -e DURATION=30s - < load/constant.js
```

```
    http_req_duration..............: avg=24.14ms min=15.19ms med=17.7ms  max=61.74ms p(90)=55.25ms p(95)=56.99ms
    http_req_failed................: 0.00% 0 out of 151
    http_reqs......................: 151   5.029949/s
```

| Line | Meaning |
|------|---------|
| `http_reqs` | Requests sent, and how many per second |
| `http_req_failed` | Requests that failed: an error status, no connection, or no answer within 10 s |
| `http_req_duration` | How long the answers took. **`p(95)`**: 95 % of all requests were faster than this |
| `dropped_iterations` | Requests that k6 could not even send, because all its virtual users were still waiting for answers. A sign that the server is far too slow |

Look at `p(95)`, not at the average. The average hides the slow requests, and those are the
users who complain.

**Alternative: ApacheBench.** `ab` is older and simpler, and it is part of the `httpd` image. It
sends `-n` requests, with `-c` of them at the same time, like `throughput.js`:

```bash
kubectl run -n demo ab --rm -i --quiet --restart=Never --image=docker.io/library/httpd:2.4 --command -- \
  ab -n 500 -c 10 http://picalc:8080/
```

`ab` also counts an answer as "failed" when its **length** differs from the first answer. picalc
answers with the pod name and a time, so the length can change: look at `Non-2xx responses` and
the `Length` count before you trust `Failed requests`.

## 1. One pod under too much load

5 requests per second were easy. One request needs about 20 ms of CPU, so a pod with a limit of
`250m` (a quarter of a CPU) can answer about 10 to 12 requests per second. Send 20:

```bash
loadtest -e RATE=20 -e DURATION=60s - < load/constant.js
kubectl get pods -n demo -l app=picalc
```

```
    http_req_duration..............: avg=4.06s min=0s       med=3.8s  max=10s   p(90)=8.46s p(95)=9.93s
    http_req_failed................: 51.81% 557 out of 1075
    http_reqs......................: 1075   15.601699/s
    dropped_iterations.............: 126    1.828664/s

NAME                      READY   STATUS    RESTARTS      AGE
picalc-768df5dc75-jn5vw   1/1     Running   2 (18s ago)   119s
```

Half of all requests failed. The requests queue up in the pod, the answers take seconds, and after
10 seconds k6 gives up. It gets worse: the pod is so busy that its liveness probe does not get
an answer in time either. The kubelet restarts the container (`RESTARTS 2`), and every request
that was waiting is lost (`connection reset by peer`).

With one instance, too much load is not a slowdown. It is an **outage**.

## 2. Vertical scaling: a bigger pod

### Resize the running pod

Since Kubernetes 1.35, you can change the CPU and memory of a **running** pod (in-place pod
resize). Give the pod twice as much CPU:

```bash
POD=$(kubectl get pod -n demo -l app=picalc -o jsonpath='{.items[0].metadata.name}')
kubectl patch pod -n demo $POD --subresource resize \
  -p '{"spec":{"containers":[{"name":"picalc","resources":{"limits":{"cpu":"500m"}}}]}}'
kubectl get events -n demo --field-selector involvedObject.name=$POD | grep Resize
```

```
# shortened
Normal   ResizeStarted     Pod resize started: {"containers":[{"name":"picalc","resources":{"limits":{"cpu":"500m",...
Normal   ResizeCompleted   Pod resize completed: {"containers":[{"name":"picalc","resources":{"limits":{"cpu":"500m",...
```

The pod keeps its name, and `RESTARTS` does not change. Send the same load again:

```bash
loadtest -e RATE=20 -e DURATION=60s - < load/constant.js
```

```
    http_req_duration..............: avg=21.4ms  min=14.79ms med=17.31ms max=109.7ms  p(90)=28.32ms p(95)=58.13ms
    http_req_failed................: 0.00%  0 out of 1201
```

No errors. Vertical scaling works, and this time without a restart. So why not always do it?

### The ceiling

Measure the maximum throughput of the pod. Then make it bigger, and measure again:

```bash
for cpu in 250m 500m 1 2 4; do
  kubectl patch pod -n demo $POD --subresource resize \
    -p "{\"spec\":{\"containers\":[{\"name\":\"picalc\",\"resources\":{\"limits\":{\"cpu\":\"$cpu\"}}}]}}"
  sleep 3
  echo "--- limit: $cpu CPU"; loadtest - < load/throughput.js | grep -E 'http_reqs|p\(95\)'
done
```

Measured on a laptop with 10 CPUs:

| CPU limit | Requests per second | p(95) |
|-----------|--------------------:|------:|
| 250m | 11.7 | 2.1 s |
| 500m | 25.0 | 0.92 s |
| 1 | 53.5 | 0.46 s |
| 2 | 56.4 | 0.42 s |
| 4 | 56.5 | 0.42 s |

Up to one CPU, twice the CPU gives twice the throughput. **After that, nothing.** The application
is written in Python. The standard Python interpreter has a **global interpreter lock (GIL)**: in
one process, only one thread at a time runs Python code. picalc answers every request in its own
thread, but they take turns on a single CPU. The other three CPUs stay unused.

Every application has such a ceiling. Here it is the GIL. Elsewhere it is a single-threaded event
loop (Node.js), a connection pool of fixed size, or a lock in the application. And there is always
a hard ceiling: a pod can never be bigger than the **largest node** in the cluster.

### Vertical scaling through the Deployment

The resize above changed only the pod. The Deployment still says `250m`: the next pod that it
creates is small again. To make the change last, you change the Deployment, and that **replaces the
pod**.

Start a "user" in a second terminal, who sends a request every second and prints which pod
answered:

```bash
kubectl exec -n demo client -- sh -c 'while true; do printf "%s " $(date +%T); curl -s -m 2 http://picalc:8080/ | grep -o "host: [^,]*" || echo "--- no answer"; sleep 1; done'
```

Change the CPU limit in the Deployment:

```bash
kubectl set resources -n demo deployment/picalc -c picalc --limits=cpu=500m
kubectl get pods -n demo -l app=picalc -w
```

```
NAME                      READY   STATUS              RESTARTS   AGE
picalc-75cfc7bbc5-2s5lr   0/1     ContainerCreating   0          0s
picalc-768df5dc75-prtdk   1/1     Running             0          37s
picalc-75cfc7bbc5-2s5lr   1/1     Running             0          9s
picalc-768df5dc75-prtdk   1/1     Terminating         0          46s
```

The user sees no gap: first the old pod answers, then the new one. Look closely at **how**
Kubernetes did that: for 9 seconds there were **two** pods. The rolling update hid the restart by
scaling horizontally for a moment. That only works because the application may run twice at the
same time.

Many applications may not, for example a database that has its data on a disk that only one pod
can use. For them, a Deployment uses the strategy **`Recreate`**: first stop the old pod, then start
the new one. Try it:

```bash
kubectl patch deployment -n demo picalc -p '{"spec":{"strategy":{"type":"Recreate","rollingUpdate":null}}}'
kubectl set resources -n demo deployment/picalc -c picalc --limits=cpu=250m
```

```
17:22:12 host: picalc-749848f954-vdw2f
17:22:14 host: picalc-749848f954-vdw2f
17:22:15 --- no answer
17:22:16 --- no answer
17:22:17 --- no answer
17:22:18 --- no answer
17:22:19 --- no answer
17:22:20 --- no answer
17:22:23 host: picalc-647b4787c4-qg684
```

**8 seconds of outage**, for a change of a single number. That is what vertical scaling usually
means outside of Kubernetes, too: to give a virtual machine more CPU or memory, you stop it, resize
it and start it again.

Set the strategy back and stop the user loop with `Ctrl+C`:

```bash
kubectl apply -n demo -f k8s/deployment.yaml
```

## 3. Horizontal scaling: more pods

### By hand

Start the overload from section 1 again. After about 20 seconds, while it runs, add two pods in a
second terminal:

```bash
loadtest -e RATE=20 -e DURATION=100s - < load/constant.js
```

```bash
kubectl scale -n demo deployment/picalc --replicas=3
kubectl get pods -n demo -l app=picalc -w
```

The new pods start, warm up for 5 seconds, become Ready and get requests. From then on, the
errors stop: three pods with `250m` each can answer more than 30 requests per second. **Nothing
was restarted.** The pod that was already running kept running and kept answering.

Use the user loop from section 2 to watch it: the answers now come from three different pods.

Horizontal scaling has the same ceiling as vertical scaling, the size of the cluster, but it is
much higher: not one node, but all of them. A cloud cluster can even add nodes when the pods no
longer fit (Cluster Autoscaler, Karpenter).

### Scaling in: requests get lost

Now remove pods again, while requests still come in. Do it a few times. Each time, start with
three pods, run 8 requests per second, and scale to one pod in between:

```bash
kubectl scale -n demo deployment/picalc --replicas=3       # wait until all three are Ready
loadtest -e RATE=8 -e DURATION=30s - < load/constant.js
kubectl scale -n demo deployment/picalc --replicas=1       # in a second terminal, while the test runs
```

Three runs:

```
    http_req_failed................: 2.07% 5 out of 241
    http_req_failed................: 0.00% 0 out of 241
    http_req_failed................: 2.91% 7 out of 240
```

A few requests fail, not every time. k6 shows the reason:

```
level=warning msg="Request Failed" error="Get \"http://picalc:8080/?n=100000\": dial tcp 10.102.47.188:8080: connect: connection refused"
level=warning msg="Request Failed" error="Get \"http://picalc:8080/?n=100000\": request timeout"
```

When Kubernetes removes a pod, two things happen **at the same time**:

1. The kubelet sends `SIGTERM` to the container. picalc exits at once (see step 7, "Shutting down").
2. The pod is removed from the Service. This news has to reach kube-proxy on **every** node, and
   that takes a moment.

For this moment, the Service still sends requests to a pod that is no longer there: `connection
refused`, or no answer at all.

The fix is a short wait **before** the `SIGTERM`, so that the Service is updated first:

```bash
diff k8s/deployment.yaml k8s/deployment-graceful.yaml
kubectl apply -n demo -f k8s/deployment-graceful.yaml
```

```yaml
        lifecycle:
          preStop:
            sleep:
              seconds: 5              # wait until the Service has stopped sending requests
```

Repeat the three runs:

```
    http_req_failed................: 0.00% 0 out of 241
    http_req_failed................: 0.00% 0 out of 240
    http_req_failed................: 0.00% 0 out of 240
```

`preStop` runs before `SIGTERM`. The `sleep` action is built into Kubernetes, so the image needs
neither a shell nor a `sleep` program. The time counts against `terminationGracePeriodSeconds`
(30 s by default).

A real application should also finish the requests it is already working on after `SIGTERM`, and
only then exit. picalc's requests take 20 ms, so the 5 seconds of `preStop` are enough. For an
application with long requests, the application itself has to do it. This is one of the
requirements that horizontal scaling puts on the application.

## 4. The HorizontalPodAutoscaler

Scaling by hand means that someone watches the load all day. The **HorizontalPodAutoscaler (HPA)**
does it for you: every 15 seconds it compares the CPU usage of the pods with a target, and changes
`replicas`.

```bash
kubectl scale -n demo deployment/picalc --replicas=1
kubectl apply -n demo -f k8s/hpa.yaml
kubectl get hpa -n demo
```

```yaml
spec:
  scaleTargetRef:                     # what to scale
    apiVersion: apps/v1
    kind: Deployment
    name: picalc
  minReplicas: 1
  maxReplicas: 5
  metrics:
  - type: Resource
    resource:
      name: cpu
      target:
        type: Utilization             # percent of the pods' CPU *request*
        averageUtilization: 60
  behavior:
    scaleDown:
      stabilizationWindowSeconds: 60  # default 300: wait 5 minutes before scaling down
```

```
NAME     REFERENCE           TARGETS        MINPODS   MAXPODS   REPLICAS   AGE
picalc   Deployment/picalc   cpu: 18%/60%   1         5         1          70s
```

`Utilization` is measured against the CPU **request** (`200m`), not against the limit. 60 % means
that every pod should use about 120m on average. A pod can go above 100 %, up to its limit (`250m`
is 125 %). A pod **without** a CPU request cannot be scaled this way: the HPA shows
`cpu: <unknown>/60%`.

The HPA calculates the number of pods with a simple rule:

```
desired pods = ceil( current pods × current utilization / target utilization )
```

Two pods at 118 %: `ceil(2 × 118 / 60) = ceil(3.93) = 4` pods.

### The rush

Open two more terminals to watch:

```bash
kubectl get hpa -n demo -w
kubectl get pods -n demo -l app=picalc -w
```

Start the rush. It takes 7 minutes:

```bash
loadtest - < load/ramp.js
```

What happened in our run (HPA status every 15 seconds, shortened):

| Time | Load (requests/s) | TARGETS | REPLICAS | What happens |
|------|---------------------|---------|----------|--------------|
| 0:00 | 5 | `18%/60%` | 1 | Quiet. One pod is enough |
| 2:00 | ~15 | `72%/60%` | 1 → **2** | Above the target: `ceil(1 × 72/60) = 2` |
| 3:20 | ~22 | `101%/60%` | 2 | The second pod is not enough. Waiting for the next measurement |
| 4:05 | 25 | `118%/60%` | 2 → **4** | `ceil(2 × 118/60) = 4` |
| 4:50 | 25 | `98%/60%` | 4 | The two new pods have no measurement yet. For a scale-up, the HPA counts them as 0 %, so it does not add more |
| 5:50 | 25 | `53%/60%` | 4 | Four pods carry the rush, below the target |
| 6:50 | 5 | `17%/60%` | 4 | Quiet again, but the HPA waits 60 s |
| 7:40 | 5 | `17%/60%` | 4 → **2** | Scale down: `ceil(4 × 17/60) = 2`. Later down to 1 |

```
    http_req_duration..............: avg=619.04ms min=14.94ms med=34.62ms max=5.68s p(90)=2.13s p(95)=4.46s
    http_req_failed................: 0.00%  0 out of 5976
```

The events record every decision:

```bash
kubectl get events -n demo --field-selector involvedObject.kind=HorizontalPodAutoscaler
```

```
Normal   SuccessfulRescale   horizontalpodautoscaler/picalc   New size: 2; reason: cpu resource utilization (percentage of request) above target
Normal   SuccessfulRescale   horizontalpodautoscaler/picalc   New size: 4; reason: cpu resource utilization (percentage of request) above target
Normal   SuccessfulRescale   horizontalpodautoscaler/picalc   New size: 2; reason: All metrics below target
```

**Not a single request failed**: not when pods were added, and not when they were removed. That
is the result of the last three sections together: a readiness probe (new pods get requests only
when they are ready), a short start (5 seconds), and a graceful shutdown (`preStop`).

But look at `p(95)`: **4.46 seconds**. During the rush, the pods were overloaded for a while
(118 %), because the HPA reacts **late**:

- The metrics-server measures the CPU usage only every **60 seconds** (Minikube's setting,
  `--metric-resolution=60s`). The HPA sees old numbers.
- After a decision, the new pod still has to start and warm up.
- From the first sign of load to 4 pods took about two minutes.

An HPA **reacts**, it does not plan ahead. Leave room for the time until it reacts: a lower target
(for example 50 %), or more `minReplicas` during the day. Both cost money, because the cluster
reserves the CPU requests of every pod. Choosing the target is a trade-off between cost and
response time.

Scaling down is slow on purpose. If the HPA removed pods at the first quiet minute, a load that
goes up and down would make it add and remove pods all the time. That is why the default
`stabilizationWindowSeconds` for scaling down is 5 minutes. Here it is 1 minute, so you do not have
to wait as long.

## 5. What horizontal scaling needs from the application

picalc is easy to scale: every request is complete in itself. Any pod can answer it, and no pod
remembers anything about it afterwards. The application is **stateless**. Many applications are
not. The upload server from step 5 stores the uploaded files in the pod:

```bash
kubectl apply -n demo -f ../python-server-storage/deployment/deployment-ephemeral.yaml \
  -f ../python-server-storage/deployment/service.yaml
kubectl scale -n demo deployment/upload-server --replicas=3
```

Upload a file, then look at the file list a few times:

```bash
kubectl exec -n demo client -- sh -c '
  echo "my report" > /tmp/report.txt
  curl -s -o /dev/null -w "upload: %{http_code}\n" -F file=@/tmp/report.txt http://upload-server:8000/upload
  for i in 1 2 3 4 5 6 7 8; do
    curl -s http://upload-server:8000/ | grep -oE "<dd>upload-server[^<]*|[a-z]+\.txt|No files yet" | sort -u | sed "s/<dd>//" | tr "\n" " "; echo
  done'
```

The command prints the pod that answered and the files it lists:

```
upload: 201
upload-server-66484fb6-qtgkt No files yet
upload-server-66484fb6-8h2fz No files yet
upload-server-66484fb6-rsfzl report.txt
upload-server-66484fb6-qtgkt No files yet
upload-server-66484fb6-rsfzl report.txt
upload-server-66484fb6-8h2fz No files yet
upload-server-66484fb6-8h2fz No files yet
upload-server-66484fb6-rsfzl report.txt
```

The file exists only on the pod that received the upload. Every other request asks a pod that has
never seen it. For a user in the browser, the file comes and goes each time they press reload.

The same happens to anything an application keeps in its memory or on its local disk: the
**session** of a logged-in user, a shopping cart, a cache, a counter.

### Sticky sessions: hiding the problem

A common answer is **session affinity** ("sticky sessions"): the load balancer sends every client
to the same pod as before. For a Service, by the client's IP address:

```bash
kubectl patch svc -n demo upload-server -p '{"spec":{"sessionAffinity":"ClientIP"}}'
```

Upload a second file, `invoice.txt`, and list the files again:

```bash
kubectl exec -n demo client -- sh -c '
  echo "my invoice" > /tmp/invoice.txt
  curl -s -o /dev/null -w "upload: %{http_code}\n" -F file=@/tmp/invoice.txt http://upload-server:8000/upload
  for i in 1 2 3 4; do
    curl -s http://upload-server:8000/ | grep -oE "<dd>upload-server[^<]*|[a-z]+\.txt|No files yet" | sort -u | sed "s/<dd>//" | tr "\n" " "; echo
  done'
```

All answers now come from one pod, and the file is always there:

```
upload: 201
upload-server-66484fb6-8h2fz invoice.txt
upload-server-66484fb6-8h2fz invoice.txt
upload-server-66484fb6-8h2fz invoice.txt
upload-server-66484fb6-8h2fz invoice.txt
```

Now remove this pod, as the HPA does when it scales down, or as happens when a node fails. Then
list the files once more (the `for` loop from above):

```bash
kubectl delete pod -n demo upload-server-66484fb6-8h2fz      # use your pod name
```

```
upload-server-66484fb6-qtgkt No files yet
upload-server-66484fb6-qtgkt No files yet
upload-server-66484fb6-qtgkt No files yet
upload-server-66484fb6-qtgkt No files yet
```

`invoice.txt` is gone, and so is the user's "session". The client sticks to another pod now, which
has never seen the file. Sticky sessions
**hide** the state in the pod, they do not solve it. They also spread the load badly: a new pod gets
only new clients, not the ones that are already stuck to the busy pods.

### Moving the state out of the pod

The solution is to keep the state **outside** the pods, in a place that all of them share:

| State | Inside the pod (does not scale) | Outside the pod (scales) |
|-------|------------------------------|--------------------------|
| Uploaded files | Container filesystem, `emptyDir` | Object storage (S3), a `ReadWriteMany` volume |
| User sessions | In memory | A database or Redis, or a signed token (JWT) that the client sends with every request |
| Business data | SQLite file in the pod | A database server |
| Cache | In memory | Fine for data that is only a copy. Otherwise Redis |

A `ReadWriteOnce` volume, as in step 5, is not enough. Only one node can use it. On Minikube, all
pods run on the same node, so it seems to work. In a real cluster, pods on other nodes cannot start
(`Multi-Attach error`).

### Checklist: can this application scale horizontally?

| Requirement | Why | In this training |
|-------------|-----|------------------|
| No state in the pod | Every pod must be able to answer every request | Section 5 |
| Graceful shutdown | Scaling down must not lose requests | Section 3, `preStop` |
| Readiness probe | New pods get requests only when they can answer | Step 7 |
| Fast start | New pods must help while the load is still there | `STARTUP_DELAY`, section 4 |
| Can run several times at once | Two copies must not get in each other's way | Section 2, `Recreate` |
| Shared resources scale too | 5 pods with 20 database connections each are 100 connections | - |
| Jobs that run once | A nightly job in the application runs in **every** pod | Use a Kubernetes CronJob |

## Vertical and horizontal compared

| | Vertical | Horizontal |
|---|---|---|
| Outage | Usually a restart: a new pod, a VM reboot. In-place resize avoids it, within limits | None, if the application meets the checklist above |
| Ceiling | The largest node, and what one process can use (GIL: one CPU) | The size of the cluster, which can grow |
| A failure | One instance: everything is down | One of many: the others take over |
| Demands on the application | None: it just gets more | Stateless, fast start, graceful shutdown |
| Good for | Databases, legacy applications, things that may only run once | Web applications, APIs, workers |

In practice you use both: you find the right size of **one** pod (vertical, see step 6), and then
let the HPA decide **how many** of them you need (horizontal).

## Details

### Scaling on other metrics

CPU is the simplest metric, but not always the right one. The HPA can also scale on memory, and,
with extra adapters, on any metric: requests per second, the length of a queue, the number of
messages in Kafka. [KEDA](https://keda.sh/) is a popular add-on for this. It can also scale a
Deployment down to **zero** pods when there is nothing to do.

### The Vertical Pod Autoscaler

The VPA is an add-on that watches the real usage of pods and sets their requests. It is useful to
find the right size of a pod. Newer versions can use in-place resize, older ones replace the pod.
Do not let a VPA and an HPA both act on CPU for the same Deployment: the VPA raises the request,
the utilization drops, the HPA removes pods, the utilization rises, and so on.

### In-place resize

- `kubectl patch ... --subresource resize` needs Kubernetes 1.33 or newer (stable since 1.35)
  and a `kubectl` of the same age.
- CPU can be changed without a restart. Lowering memory below what the process uses is not
  possible; `resizePolicy` in the container decides whether a memory change restarts it.
- The node must have enough free capacity. If not, the resize waits (`PodResizePending`).

### A faster HPA for the demonstration

To see the HPA react faster on Minikube, let the metrics-server measure every 15 seconds:

```bash
kubectl -n kube-system patch deployment metrics-server --type=json \
  -p '[{"op":"replace","path":"/spec/template/spec/containers/0/args/4","value":"--metric-resolution=15s"}]'
kubectl -n kube-system get deployment metrics-server -o jsonpath='{.spec.template.spec.containers[0].args}'
```

Check the output: the 5th argument (index 4) must be `--metric-resolution=15s`. If the order of
the arguments is different in your version, change the index.

## Clean up

```bash
kubectl delete namespace demo
```

## Exercises

1. Set `averageUtilization` in `hpa.yaml` to 30 and run `ramp.js` again. How many pods do you get,
   and what is `p(95)` now? What does it cost?
2. Remove the `behavior` section from `hpa.yaml`. Run `ramp.js`, and measure how long it takes after
   the rush until there is only one pod again.
3. Run `ramp.js` with `deployment.yaml` instead of `deployment-graceful.yaml`. Do requests fail when
   the HPA scales down?
4. Set `maxReplicas` to 10 and run `loadtest -e PEAK=60 - < load/ramp.js`. On a Minikube with
   2 CPUs, some pods stay `Pending`. Why? Look at `kubectl describe pod` and at
   `kubectl describe node minikube` (section "Allocated resources").
5. Remove the CPU request from `deployment-graceful.yaml` (keep the limit) and apply it. What does
   `kubectl get hpa` show? Hint: if a container has only a limit, Kubernetes uses the limit as
   the request. What happens when you remove both?
6. Scale `upload-server` from step 5 with `deployment-persistent.yaml` and the PVC to three replicas.
   Do all pods show the same files now? Why does this work on Minikube, but not on a cluster with
   three nodes?
7. Open the upload server through the Ingress in your browser
   (`../python-server-storage/deployment/ingress.yaml`). Switch off the Service's session affinity
   (`"sessionAffinity":"None"`) and add these annotations to the Ingress, so that NGINX sets a
   cookie:
   `nginx.ingress.kubernetes.io/affinity: cookie` and
   `nginx.ingress.kubernetes.io/session-cookie-name: upload-pod`. Find the cookie in your
   browser's developer tools. What happens when you delete it?

Previous: [7. health-probe](../health-probe/README.md)
