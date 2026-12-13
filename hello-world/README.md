# 1. hello-world

The smallest useful container: it prints `Hello-Docker` and then exits.

## The Dockerfile

```dockerfile
# use base image
FROM registry.access.redhat.com/ubi10/ubi-micro

LABEL MAINTAINER=thomas.fuerer@fh-hagenberg.at

# execute a command
CMD ["echo", "Hello-Docker"]
```

| Instruction | Meaning |
|-------------|---------|
| `FROM` | The base image to start from. `ubi-micro` is a very small Red Hat Universal Base Image with no package manager. |
| `LABEL` | Metadata stored in the image, here the maintainer. |
| `CMD` | The default command that runs when a container starts. |

## Build the image

Run this from inside the `hello-world` folder:

```bash
cd hello-world
podman build -t hello-world .
```

- `-t hello-world` gives the image a name (tag). Without a version, Podman uses `:latest`,
  so the full name is `localhost/hello-world:latest`.
- `.` is the build context: the folder whose files are available to the build. Podman finds the
  `Dockerfile` in it automatically.

Check that the image exists:

```bash
podman images hello-world
```

## Run a container

```bash
podman run hello-world
```

Output:

```
Hello-Docker
```

The container ran `echo`, printed the text and stopped, because its main process finished.

## Look at what happened

The stopped container still exists:

```bash
podman ps        # running containers only: empty
podman ps -a     # all containers, including stopped ones
```

Run it again with a name, and have it removed automatically when it exits:

```bash
podman run --name hello --rm hello-world
```

## Override the command

Anything after the image name replaces `CMD`:

```bash
podman run --rm hello-world echo "Hello from the command line"
```

## Inspect the image

```bash
podman inspect hello-world --format '{{.Config.Labels}}'   # show the label
podman inspect hello-world --format '{{.Config.Cmd}}'      # show the default command
podman history hello-world                                 # show the image layers
```

## Clean up

```bash
podman container prune     # remove all stopped containers
podman rmi hello-world     # remove the image
```

## Exercises

1. Change the message in `CMD`, rebuild and run again.
2. Build the image with a version tag: `podman build -t hello-world:v2 .` and compare with `podman images`.
3. Add a second `LABEL` and check it with `podman inspect`.

Previous: [0. kubernetes-under-the-hood](../kubernetes-under-the-hood/README.md) · Next: [2. webserver](../webserver/README.md)
