# Container Training

This folder holds three small projects that introduce you to containers step by step.
Each one builds on the one before it, so work through them in order:

| # | Project | What you learn |
|---|---------|----------------|
| 1 | [hello-world](hello-world/README.md) | The smallest possible image: a base image, a label and a single command |
| 2 | [webserver](webserver/README.md) | Installing software in an image, copying files into it and publishing a port |
| 3 | [python-server](python-server/README.md) | Packaging your own application, and a first look at running it on Kubernetes |

All examples use [Podman](https://podman.io/), a daemonless container engine that works with the
same image format as Docker. Podman reads both `Dockerfile` and `Containerfile`; they are the same
format under two names.

## Prerequisites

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

## Cleaning up

```bash
podman ps -a                 # list all containers
podman rm -f <container>     # remove a container
podman images                # list images
podman rmi <image>           # remove an image
podman system prune          # remove all stopped containers and unused images
```
