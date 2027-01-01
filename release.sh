#!/usr/bin/env bash
# Builds the committed state on bm4080, pushes the image, and then deploys it through git: ./release.sh v3
# The image comes first, so Flux never sees a tag without an image. The registry login stays on this machine.
# Needs once: gh auth refresh -h github.com -s write:packages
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
gh auth status 2>&1 | grep -q write:packages || stop "Run: gh auth refresh -h github.com -s write:packages"

# From git and not from the folder, so the image is exactly what the tag says.
git archive HEAD | docker build --platform linux/amd64 -t "$image" -
# The smallest proof that the image works. It draws on the CPU and needs no GPU memory.
docker run --rm --entrypoint node "$image" /opt/claymation/skills/claymation/scripts/render.mjs \
  /opt/claymation/skills/claymation/assets/scenes/bunny.js --still 0 --size small --out /tmp/x

login=$(mktemp -d); trap 'rm -rf "$login"' EXIT
gh auth token | docker --config "$login" login ghcr.io -u "$(gh api user --jq .login)" --password-stdin
docker --config "$login" push "$image"

sed -i.bak "s|^  image: .*|  image: $image|" "$file" && rm "$file.bak"
git commit -qm "Deploy $tag" "$file"
git tag "$tag"
git push --atomic origin main "$tag"
echo "Flux deploys $tag within a minute or two."
