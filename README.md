# claymation-k8s

[claymation](https://github.com/fournarin/claymation) (stop-motion clay for three.js) on
Kubernetes: its website, and an API that renders scenes on a GPU. kro turns one
`ClaymationService` into everything it needs. Flux on the Mac mini deploys it to bm4080:
http://bm4080.taildf7067.ts.net/claymation

| Path | Content |
|---|---|
| `Dockerfile`, `app/` | Image: claymation at a pinned commit, a small server for the site and the API |
| `deploy/rgd` | kro ResourceGraphDefinition `ClaymationService` |
| `deploy/app` | Namespace and the `claymation` instance |
| `deploy/flux` | Flux objects for the Mac mini cluster |

There is no authentication: expose it on the tailnet only.

## API

The OpenAPI spec is at `/claymation/openapi.json` (or `.yaml`), for agents and client generators.
Every response links to it in a `Link: rel="service-desc"` header. Reading it needs no GPU.

    URL=http://bm4080.taildf7067.ts.net/claymation/api
    curl "$URL/render?scene=breakfast&format=mp4" -o breakfast.mp4
    curl "$URL/render?format=png&at=0.5&size=4k" -H 'Content-Type: text/javascript' \
      --data-binary @bunny.js -o bunny.png

`format` is `mp4`, `webp`, `gif`, `png` or `glb`. `/scenes` lists the bundled scenes. If your
own scene fails, the error holds the end of the render log. Upstream's
[SKILL.md](https://github.com/fournarin/claymation/blob/main/skills/claymation/SKILL.md)
explains how to write one.

## How it runs

- The website is always on and needs no GPU: the browser draws the clay.
- The renderer runs on request. KEDA's interceptor holds a request while a pod starts. The
  pod stops `idleSeconds` (30) after the last render.
- Renders run one at a time and are stopped after 120 s.
- A scene is a program, so whoever can reach the API can run code in the pod. The pod has no
  outbound network, no Kubernetes token, no root and a read-only filesystem.
- WebGL needs `NVIDIA_DRIVER_CAPABILITIES=graphics`. Without it, renders silently fall back
  to the CPU. The pod refuses to start in that case.

## GPU memory

The renderer reserves 1 GiB of `homelab.dev/vram-gib`, the budget defined in homelab-gitops.
A 4K film was measured at about 0.9 GiB. YOLO (1) and Jeveration (14) fill the budget of 15:
while both are awake, renders wait, and fail after 10 minutes. The website keeps working.

## Release

Pushing a tag ships it:

    git tag v2 && git push origin v2

GitHub Actions publishes `ghcr.io/sojoner/claymation-k8s:v2` and commits that tag to
`deploy/app/claymation.yaml` on `main`. Flux deploys it from there. Never reuse a tag.
To update claymation, change `CLAYMATION_COMMIT` in the `Dockerfile` first.

## Connect to Flux

homelab-gitops needs no change. It provides Flux, kro, KEDA, the GPU memory budget and the
`bm4080-kubeconfig` secret; yolo-k8s provides Traefik. This repository and its GHCR package
must be public, or Flux and bm4080 need credentials for them.

Once, on the Mac mini cluster. Flux keeps the folder in sync from then on:

    kubectl --context kind-ctrl apply -k deploy/flux

claymation is MIT licensed.
