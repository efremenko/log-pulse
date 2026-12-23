# syntax=docker/dockerfile:1

# Прод-образ LogPulse: Next.js (production) + better-sqlite3 + ВК-бот.
# Сборка многоступенчатая: зависимости -> сборка Next -> минимальный runtime.
# Нативный модуль better-sqlite3 ставится из готовых prebuilds (linux-x64),
# компилятор добавлен как страховка для редких окружений.
FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    NEXT_TELEMETRY_DISABLED=1
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g pnpm@12.30.1

FROM base AS deps
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

FROM base AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN pnpm build

FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production
# Зависимости (включая tsx — нужен для CLI-скриптов вида `pnpm db:seed`).
COPY --from=deps  /app/node_modules ./node_modules
# Собранное приложение и то, что читается в рантайме.
COPY --from=build /app/.next ./.next
COPY --from=build /app/drizzle ./drizzle
COPY --from=build /app/certs ./certs
COPY --from=build /app/src ./src
COPY --from=build /app/next.config.ts ./next.config.ts
COPY --from=build /app/tsconfig.json ./tsconfig.json
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
EXPOSE 3000
CMD ["pnpm", "start"]
