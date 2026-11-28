# 2. webserver

An NGINX web server that serves a static HTML page. Unlike hello-world, this container keeps
running and you can reach it from your browser.

## Files

| File | Purpose |
|------|---------|
| `Dockerfile` | Builds the image |
| `index.html` | The page NGINX serves |

## The Dockerfile

```dockerfile
FROM registry.access.redhat.com/ubi10/ubi-minimal

LABEL MAINTAINER=thomas.fuerer@fh-hagenberg.at

RUN microdnf install -y nginx && microdnf clean all

COPY index.html /usr/share/nginx/html/

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
```

| Instruction | Meaning |
|-------------|---------|
| `FROM` | `ubi-minimal` is a small base image that includes the `microdnf` package manager. |
| `RUN` | Runs a command **at build time**. Here it installs NGINX and then clears the package cache to keep the image small. |
| `COPY` | Copies `index.html` from the build context into the image. |
| `EXPOSE` | Documents that the container listens on port 80. It does not publish the port by itself. |
| `CMD` | Starts NGINX in the foreground (`daemon off;`). A container runs only as long as its main process, so NGINX must not move itself into the background. |

## Build the image

```bash
cd webserver
podman build -t webserver .
```

Watch the output: each instruction is a build step, and the `RUN` step downloads and installs
NGINX. If you build a second time without changes, Podman reuses the cached layers and the
build finishes almost instantly.

```bash
podman images webserver
```

## Run the container

```bash
podman run -d --name webserver -p 8080:80 webserver
```

- `-d` runs the container in the background (detached).
- `--name webserver` gives the container a name so you can refer to it later.
- `-p 8080:80` maps port 8080 on your machine to port 80 in the container. Rootless Podman
  cannot bind host ports below 1024 by default, which is why the host side uses 8080.

## Test it

```bash
curl http://localhost:8080
```

Or open <http://localhost:8080> in your browser. You should see **Hello, Docker and NGINX!**

## Work with the running container

```bash
podman ps                          # the container is listed as running
podman logs webserver              # NGINX access and error logs
podman logs -f webserver           # follow the logs live (Ctrl+C to stop)
podman exec -it webserver bash     # open a shell inside the container (exit with "exit")
podman port webserver              # show the port mapping
```

Inside the shell you can look at the file you copied in:

```bash
cat /usr/share/nginx/html/index.html
```

## Stop, start and remove

```bash
podman stop webserver     # stop the container
podman start webserver    # start it again
podman rm -f webserver    # stop and remove it
podman rmi webserver      # remove the image
```

## Bonus: serve files without rebuilding

Mount the local folder into the container instead of copying the file at build time:

```bash
podman run -d --name webserver-dev -p 8081:80 \
  -v ./index.html:/usr/share/nginx/html/index.html:ro,Z \
  webserver
```

Now edit `index.html`, reload <http://localhost:8081>, and the change shows immediately.
`ro` mounts the file read-only and `Z` sets the SELinux label (needed on Fedora/RHEL, harmless elsewhere).

## Exercises

1. Change `index.html`, rebuild and restart the container. What happens if you only restart without rebuilding?
2. Run a second container from the same image on port 8082.
3. Compare the image sizes of `hello-world` and `webserver` with `podman images`.

Previous: [1. hello-world](../hello-world/README.md) · Next: [3. python-server](../python-server/README.md)
