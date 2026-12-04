# syntax=docker/dockerfile:1
# Image for the one-shot and helper jobs of the `full` Compose profile: database initialisation
# (db-init: infra/compose/init.sh with migrations, reference and demo data, the grid of the
# preset city) and the OSRM and geocoder stand-ins of local and test stacks. Never used for the
# services themselves (infra/docker/service.Dockerfile).
#
# Only the production dependencies of the packages these jobs run are installed: @heatmap/db-tools
# (db/: pg, node-pg-migrate, identity's password hashing for the demo accounts) and the three
# services whose CLI and stand-ins run here. The repository's development tools (ESLint, Stryker,
# the diagram exporter, ...) stay out.
#   docker build -f infra/docker/tools.Dockerfile -t heatmap/tools .
ARG NODE_VERSION=24.12.0

FROM node:${NODE_VERSION}-alpine
# psql for the bootstrap and seed scripts; bash for init.sh. --no-cache keeps no package index.
RUN apk add --no-cache bash postgresql-client
WORKDIR /app
RUN corepack enable

# Manifests first: the install layer is rebuilt only when a manifest or the lock file changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY db/package.json db/
COPY packages/common/package.json packages/common/
COPY packages/contracts/package.json packages/contracts/
COPY services/identity/package.json services/identity/
COPY services/transit-data/package.json services/transit-data/
COPY services/accessibility/package.json services/accessibility/
COPY services/places/package.json services/places/
# The pnpm store is a build cache mount (never in the image); pnpm's metadata cache and corepack's
# download of pnpm (about 320 MB) are removed in the same layer: install-time only.
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --prod \
      --filter "@heatmap/db-tools..." --filter "@heatmap/transit-data..." \
      --filter "@heatmap/accessibility..." --filter "@heatmap/places..." \
    && rm -rf /root/.cache

# Sources last (tools.Dockerfile.dockerignore: no node_modules, .git, secrets, local data).
COPY . .

# The stand-ins run as this user; db-init switches to root for one reason only (compose file).
USER node
