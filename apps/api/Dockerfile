# Minimal build of the NestJS API. Render, Koyeb and Oracle Cloud can all run
# this image; it does not depend on Vercel's function wrapper.
FROM node:22-bookworm-slim AS build
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# Install from the API's own manifest. The repository root lockfile describes
# every workspace (web included); using it here would pull the frontend deps
# into a backend image.
COPY package.json ./
# The package's postinstall runs `prisma generate`, but the schema arrives two
# steps later; install without scripts and generate explicitly.
RUN npm install --no-audit --no-fund --ignore-scripts

COPY prisma ./prisma
RUN npx prisma generate

COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
# tsconfig.build.json excludes tests; assets/ holds the bundled tessdata.
COPY assets ./assets
RUN npm run build

FROM node:22-bookworm-slim AS runtime
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
ENV PORT=10000

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/assets ./assets
COPY --from=build /app/package.json ./package.json

EXPOSE 10000
CMD ["node", "dist/main.js"]
