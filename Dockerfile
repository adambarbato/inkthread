FROM oven/bun:1.5.0-slim AS builder
WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY bin ./bin
COPY src ./src
COPY web ./web
COPY index.html tsconfig.json vite.config.ts ./
RUN bun run build

FROM oven/bun:1.5.0-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY --from=builder /app/bin ./bin
COPY --from=builder /app/src ./src
COPY --from=builder /app/dist ./dist

USER bun
EXPOSE 3000

ENTRYPOINT ["bun", "bin/cli.js"]
CMD ["serve"]
