# syntax=docker/dockerfile:1
# claymation's website and its headless renderer, built from a pinned upstream commit.
FROM node:24-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6
ARG CLAYMATION_COMMIT=fc62f92cd658e24dfef840576027b54e308117bb
LABEL org.opencontainers.image.source=https://github.com/sojoner/claymation-k8s \
      org.opencontainers.image.licenses=MIT \
      org.opencontainers.image.description="claymation website and GPU render job API"

# libegl1 and libgles2 only find the driver. The NVIDIA runtime mounts the driver itself.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates ffmpeg libegl1 libgles2 tini \
 && rm -rf /var/lib/apt/lists/*
ADD https://github.com/fournarin/claymation.git#${CLAYMATION_COMMIT} /opt/claymation
RUN cd /opt/claymation \
 && npm install --prefix skills/claymation --no-audit --no-fund \
 && node site/build.mjs /srv/site \
 && rm -rf /root/.npm

# The Kubernetes client, for the API.
COPY app/package.json app/package-lock.json /app/
RUN cd /app && npm ci --omit=dev --ignore-scripts --no-audit --no-fund && rm -rf /root/.npm
COPY app/ /app/
# All scratch files go to /tmp, so the root filesystem can be read-only.
ENV NODE_ENV=production HOME=/tmp
USER 10001:10001
EXPOSE 8000
# tini reaps what a cancelled render leaves behind.
ENTRYPOINT ["tini", "--"]
CMD ["node", "/app/server.mjs"]
