# The job worker image. `wrangler deploy` in apps/job-worker builds it with the
# repository root as its context (image_build_context in wrangler.jsonc), so
# Dockerfile.dockerignore beside this file decides what is copied.
FROM node:22-slim

WORKDIR /app
COPY . .

# Install the worker and the surfaces whose manifests its narrative runs read.
RUN npm ci -w @tapestrai/worker $(for d in surfaces/*/; do printf -- '-w %s ' "${d%/}"; done) \
      --ignore-scripts --no-audit --no-fund \
 && npm cache clean --force

# Runs until stopped. SIGTERM lets the current jobs finish; a run cut off is
# picked up again when its lease expires.
WORKDIR /app/packages/worker
CMD ["npx", "tsx", "src/main.ts"]
