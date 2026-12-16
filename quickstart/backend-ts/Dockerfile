# Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
# SPDX-License-Identifier: 0BSD

FROM node:24-slim AS build
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# corepack installs the pnpm version that packageManager in package.json pins.
RUN corepack enable pnpm
COPY quickstart/backend-ts/package.json ./quickstart/backend-ts/package.json
COPY quickstart/cli/package.json ./quickstart/cli/package.json
COPY quickstart/frontend/package.json ./quickstart/frontend/package.json
COPY quickstart/integration-test/package.json ./quickstart/integration-test/package.json
RUN pnpm install --frozen-lockfile --prod --filter @cn-quickstart/backend
COPY quickstart/backend-ts/src ./quickstart/backend-ts/src

FROM node:24-slim
ENV NODE_ENV=production
COPY --from=build /app/node_modules /app/node_modules
COPY --from=build /app/quickstart/backend-ts /app/quickstart/backend-ts
WORKDIR /app/quickstart/backend-ts
USER node
CMD ["node", "src/server.ts"]
