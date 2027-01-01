# claymation-k8s

[claymation](https://github.com/fournarin/claymation) (stop-motion clay for three.js) on
Kubernetes: its website, and a job API that renders scenes on a GPU. kro turns one
`ClaymationService` into everything it needs. Flux on the Mac mini deploys it to bm4080:
http://bm4080.taildf7067.ts.net/claymation

| Path | Content |
|---|---|
| `Dockerfile`, `app/` | Image: claymation at a pinned commit, a small server for the site, the API and the renderer |
| `deploy/rgd` | kro ResourceGraphDefinition `ClaymationService`, CRD `RenderJob` |
| `deploy/app` | Namespace and the `claymation` instance |
| `deploy/flux` | Flux objects for the Mac mini cluster |

There is no authentication: expose it on the tailnet only.

## API

The OpenAPI spec is at `/claymation/openapi.json` (or `.yaml`), for agents and client generators.
Every response links to it in a `Link: rel="service-desc"` header. Reading it needs no GPU.

A render is a job: submit it, wait for it, download the file. Nothing times out while the GPU is busy.

    API=http://bm4080.taildf7067.ts.net/claymation/api
    curl $API/jobs --json '{"scene": "breakfast", "format": "mp4"}'    # 202, with id and status_url
    curl "$API/jobs/$ID?wait=30"                                      # answers when done, or after 30 s
    curl $API/jobs/$ID/file -o breakfast.mp4                          # the file_url of the job

Your own scene goes in `source`, or as a file with the options in the query:

    curl "$API/jobs?format=png&at=0.5&size=4k" -H 'Content-Type: text/javascript' --data-binary @bunny.js

`format` is `mp4`, `webp`, `gif`, `png` or `glb`. `GET /scenes` lists the bundled scenes, `GET /jobs` all
jobs. `DELETE /jobs/{id}` cancels a job or deletes it with its file. While a job waits, `message` says
for what, and `position` is its place in the queue. If a scene fails, `message` holds the end of the
render log. Upstream's
[SKILL.md](https://github.com/fournarin/claymation/blob/main/skills/claymation/SKILL.md)
explains how to write a scene.

### With kubectl

The HTTP API is a thin layer over `RenderJob` objects. They are the queue, so this does the same:

    kubectl -n claymation create -f - <<E
    {apiVersion: claymation.homelab.dev/v1alpha1, kind: RenderJob,
     metadata: {generateName: cake-}, spec: {scene: birthday-cake, format: mp4}}
    E
    kubectl -n claymation get renderjobs -o wide
    kubectl -n claymation wait --for=condition=Complete --timeout=10m renderjob/<name>

Kubernetes checks the options of both against the schema in `deploy/rgd/renderjob.yaml`.

## How it runs

- The website is always on and needs no GPU: the browser draws the clay.
- The API is always on and needs no GPU. It is also the controller for `RenderJob` objects: it sends the
  oldest unfinished job to the renderer and keeps the file on a volume.
- KEDA reads the number of unfinished jobs from the API every 3 s. Above 0 it runs the renderer, which
  stops `idleSeconds` (30) after the last job.
- Renders run one at a time and are stopped after 120 s. Waiting has no limit.
- Jobs survive restarts of the API and the renderer. A job that stops the renderer 3 times fails.
- Jobs and files are deleted after `keepHours` (24), and earlier if more than 200 are finished. At most
  100 jobs can wait.
- Run one `ClaymationService` in a namespace, because it takes all `RenderJob` objects there.
- A scene is a program, so whoever can reach the API can run code in the renderer. That pod has no
  outbound network, no Kubernetes token, no root and a read-only filesystem.
- WebGL needs `NVIDIA_DRIVER_CAPABILITIES=graphics`. Without it, renders silently fall back
  to the CPU. The pod refuses to start in that case.

## GPU memory

The renderer reserves 1 GiB of `homelab.dev/vram-gib`, the budget defined in homelab-gitops.
A 4K film was measured at about 0.9 GiB. YOLO (1) and Jeveration (14) fill the budget of 15:
while both are awake, jobs wait until one of them stops. The website and the API keep working.

## Release

Pushing a tag ships it:

    git tag v2 && git push origin v2

GitHub Actions publishes `ghcr.io/sojoner/claymation-k8s:v2`, merges the tagged commit into `main` and
sets the tag in `deploy/app/claymation.yaml` there. Flux deploys it from `main`. Push only the tag:
pushing `main` first would deploy manifests before their image exists. Changes to the workflow itself
are the exception, GitHub lets only you push those to `main`. Never reuse a tag.
To update claymation, change `CLAYMATION_COMMIT` in the `Dockerfile` first.

## Connect to Flux

homelab-gitops needs no change. It provides Flux, kro, KEDA, Traefik, the GPU memory budget and the
`bm4080-kubeconfig` secret. This repository and its GHCR package must be public, or Flux and
bm4080 need credentials for them.

Once, on the Mac mini cluster. Flux keeps the folder in sync from then on:

    kubectl --context kind-ctrl apply -k deploy/flux

claymation is MIT licensed.
