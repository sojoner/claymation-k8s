# claymation-k8s

[claymation](https://github.com/fournarin/claymation) (stop-motion clay for three.js) on
Kubernetes: its website, and a job API that renders scenes on a GPU. kro turns one
`ClaymationService` into everything it needs. Flux on the Mac mini deploys it to bm4080:
http://bm4080.taildf7067.ts.net/claymation

| Path | Content |
|---|---|
| `Dockerfile`, `app/` | Image: claymation at a pinned commit, a small server for the site, the API and the renderer |
| `release.sh` | Builds, pushes and deploys a version |
| `deploy/rgd` | kro ResourceGraphDefinition `ClaymationService`, CRDs `RenderJob` and `ClayStyle` |
| `deploy/app` | Namespace, the styles and the `claymation` instance |
| `deploy/flux` | Flux objects for the Mac mini cluster |

There is no authentication: expose it on the tailnet only.

## API

The OpenAPI spec is at `/claymation/openapi.yaml` (or `.json`). It is written for agents: what to call for
which wish, how long to wait, what to do about each error. Point an agent at this address and it needs
nothing else. Every response links to the spec in a `Link: rel="service-desc"` header. Reading it needs no GPU.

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
render log.

`GET /guide` explains how to write a scene and has a template. `GET /guide/{scene,shapes,motion,light}` are
upstream's own guides, and `GET /scenes/{name}` is the source of a bundled scene.

### Styles

    curl $API/styles                                                  # colours and guidance of each
    curl $API/jobs --json '{"scene": "breakfast", "style": "unicorn", "finish": "rough", "detail": "high"}'

| Option | Effect |
|---|---|
| `style` | Colours, backdrop, light and finish: `rainbow`, `unicorn`, `candy`, `forest`, `night`, or your own |
| `finish` | `smooth`, `handmade` or `rough` clay. Replaces the finish of the style |
| `detail` | `low`, `normal` or `high`: how finely shapes are sculpted. Cleaner edges, not more objects |

A style is a `ClayStyle` object: a colour for each role, a light, a finish, and guidance in words for the agent
that writes the scene. No language model runs here, so the guidance works only through that agent. Scenes that take their
colours from `kit.style` look right in every style. In other scenes, such as the bundled ones, the colours are
replaced by a guess: near hues, and different shades for pieces that would get the same colour.

To add a style, add it to `deploy/app/styles.yaml` and push to `main`, or apply it with `kubectl`. It works
at once, without a new image:

    kubectl -n claymation apply -f - <<E
    {apiVersion: claymation.homelab.dev/v1alpha1, kind: ClayStyle, metadata: {name: ocean}, spec: {
      description: Cool blues and a coral accent, light: underwater, finish: {lumps: 0.8, shine: 1.2},
      colors: {hero: "#ff8a6b", second: "#2f8fb8", accent: "#ffd166", ground: "#d9c7a0", neutral: "#f2f7f5", backdrop: "#9fd3d6", more: ["#3fb59b"]},
      guidance: "Things float and sway slowly. Seaweed and bubbles behind, pebbles in front."}}
    E

### With kubectl

The HTTP API is a thin layer over `RenderJob` objects. They are the queue, so this does the same:

    kubectl -n claymation create -f - <<E
    {apiVersion: claymation.homelab.dev/v1alpha1, kind: RenderJob,
     metadata: {generateName: cake-}, spec: {scene: birthday-cake, format: mp4}}
    E
    kubectl -n claymation get renderjobs -o wide
    kubectl -n claymation wait --for=condition=Complete --timeout=10m renderjob/<name>

Kubernetes checks the options of both against the schema in `deploy/rgd/renderjob.yaml`.
`kubectl -n claymation get claystyles` lists the styles.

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

Commit to `main`, then run this instead of `git push`:

    ./release.sh v3

It builds the image on bm4080 (natively for amd64, through Docker over SSH), tries one render, pushes
`ghcr.io/sojoner/claymation-k8s:v3`, sets the tag in `deploy/app/claymation.yaml`, and pushes `main` and the
git tag together. Flux deploys it from `main`. Do not push `main` by hand if the manifests need a new image.
GitHub builds nothing. Pushing the image needs a classic GitHub token with `write:packages`. Store it once in
the Mac's keychain, which asks for it:

    security add-generic-password -U -s ghcr.io -a sojoner -w

Never reuse a tag.
To update claymation, change `CLAYMATION_COMMIT` in the `Dockerfile` first.

## Connect to Flux

homelab-gitops needs no change. It provides Flux, kro, KEDA, Traefik, the GPU memory budget and the
`bm4080-kubeconfig` secret. This repository and its GHCR package must be public, or Flux and
bm4080 need credentials for them.

Once, on the Mac mini cluster. Flux keeps the folder in sync from then on:

    kubectl --context kind-ctrl apply -k deploy/flux

claymation is MIT licensed.
