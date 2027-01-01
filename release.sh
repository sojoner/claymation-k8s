#!/usr/bin/env bash
# Builds the committed state on bm4080, pushes the image, and then deploys it through git: ./release.sh v3
# The image comes first, so Flux never sees a tag without an image. The registry login stays on this machine.
# Needs once a classic GitHub token with write:packages, in the keychain (this asks for it):
#   security add-generic-password -U -s ghcr.io -a sojoner -w
# Where the keychain is locked, such as over SSH, set GHCR_TOKEN instead.
set -euo pipefail
cd "$(dirname "$0")"
tag=${1:-}; image=ghcr.io/sojoner/claymation-k8s:$tag; file=deploy/app/claymation.yaml
export DOCKER_HOST=${BUILD_HOST:-ssh://bm4080} # any Docker on amd64
stop() { echo "$*" >&2; exit 1; }

[[ $tag =~ ^v[0-9]+$ ]] || stop "Usage: ./release.sh vN"
[ "$(git branch --show-current)" = main ] || stop "Switch to main first"
[ -z "$(git status --porcelain)" ] || stop "Commit your changes first"
git fetch -q --tags origin
git merge-base --is-ancestor origin/main HEAD || stop "Pull first: origin/main has commits you do not have"
! git rev-parse -q --verify "refs/tags/$tag" >/dev/null || stop "$tag exists. Never reuse a tag"
# Log in first: a wrong token should not show up only after the build.
login=$(mktemp -d); trap 'rm -rf "$login"' EXIT
token=${GHCR_TOKEN:-$(security find-generic-password -s ghcr.io -a sojoner -w)} || stop "No token in the keychain. The top of this file says how to add one"
docker --config "$login" login ghcr.io -u sojoner --password-stdin <<<"$token"

# From git and not from the folder, so the image is exactly what the tag says.
git archive HEAD | docker build --platform linux/amd64 -t "$image" -
# The smallest proof that the image works. It draws on the CPU and needs no GPU memory.
docker run --rm --entrypoint node "$image" /opt/claymation/skills/claymation/scripts/render.mjs \
  /opt/claymation/skills/claymation/assets/scenes/bunny.js --still 0 --size small --out /tmp/x

docker --config "$login" push "$image"

sed -i.bak "s|^  image: .*|  image: $image|" "$file" && rm "$file.bak"
git commit -qm "Deploy $tag" "$file"
git tag "$tag"
git push --atomic origin main "$tag"
echo "Flux deploys $tag within a minute or two."
