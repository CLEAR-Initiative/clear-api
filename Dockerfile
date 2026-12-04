# ---- Base ----
FROM oven/bun:1 AS base
WORKDIR /app

# ---- Dependencies ----
FROM base AS deps
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

# ---- Build ----
FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN bunx prisma generate
# build:docs must stay `bun scripts/build-docs.ts`. tsx dies in this
# image (`Cannot find module './cjs/index.cjs'`) and skips deploy.
RUN bun run build

# ---- Production ----
FROM base AS production
ENV NODE_ENV=production
WORKDIR /app

COPY --chown=bun:bun --from=deps /app/node_modules ./node_modules
COPY --chown=bun:bun --from=build /app/dist ./dist
COPY --chown=bun:bun --from=build /app/src/docs/docs-body.html ./dist/docs/docs-body.html
COPY --chown=bun:bun --from=build /app/public ./public
COPY --chown=bun:bun --from=build /app/src/generated ./src/generated
COPY --chown=bun:bun package.json prisma.config.ts ./
COPY --chown=bun:bun prisma ./prisma/

# Run as the image's unprivileged bun user (uid 1000), not root.
USER bun

EXPOSE 4000
CMD ["sh", "-c", "bunx prisma migrate deploy && bun run dist/index.js"]
