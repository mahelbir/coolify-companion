FROM node:26-alpine AS pnpm
COPY --from=ghcr.io/pnpm/pnpm:12-alpine /opt/pnpm /opt/pnpm
RUN for bin in pnpm pn pnpx pnx; do ln -s "/opt/pnpm/$bin" "/usr/local/bin/$bin"; done
WORKDIR /repo
COPY package.json ./
RUN pnpm --version
ENV PNPM_CONFIG_STORE_DIR=/pnpm-store
COPY pnpm-lock.yaml pnpm-workspace.yaml ./

FROM pnpm AS build
RUN --mount=type=cache,id=pnpm-store,target=/pnpm-store \
    pnpm install --frozen-lockfile --prefer-offline
COPY src src
COPY public public
RUN pnpm build

FROM pnpm AS deps
RUN --mount=type=cache,id=pnpm-store,target=/pnpm-store \
    pnpm install --frozen-lockfile --prefer-offline --prod --ignore-scripts

FROM node:26-alpine
ENV NODE_ENV=production
RUN apk add --no-cache lsof
WORKDIR /app
COPY --from=deps /repo/node_modules node_modules
COPY package.json ./
COPY src src
COPY --from=build /repo/public public
EXPOSE 7717
CMD ["node", "src/server.js"]
