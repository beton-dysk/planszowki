FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
COPY test ./test
COPY scripts ./scripts
RUN npm run build

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production APP_PORT=3000
# Claude Code CLI for the "claude" model provider. It is a native binary; these
# are the libraries it needs on Alpine. It keeps its own files under HOME.
ARG CLAUDE_CODE_VERSION=2.1.358
RUN apk add --no-cache libgcc libstdc++ \
  && npm install -g --no-audit --no-fund @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} \
  && npm cache clean --force \
  && claude --version \
  && mkdir -p /home/node && chown -R 1000:100 /home/node
ENV HOME=/home/node DISABLE_AUTOUPDATER=1
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist/src ./dist/src
# The browser library of the table, served as /vendor/pixi.js. Only this file of the
# package is needed, so it stays a development dependency.
COPY --from=build /app/node_modules/pixi.js/dist/pixi.min.mjs ./node_modules/pixi.js/dist/pixi.min.mjs
# The classic build, put inside the sandboxed table pages of games with their own drawing.
COPY --from=build /app/node_modules/pixi.js/dist/pixi.min.js ./node_modules/pixi.js/dist/pixi.min.js
# Command line tools, e.g. to generate a game from a card with a chosen provider.
COPY --from=build /app/dist/scripts ./dist/scripts
# The type gate checks generated rules against this source file, and the generator
# sends it to the model as the contract.
COPY src/core/types.ts ./src/core/types.ts
COPY web ./web
COPY screen ./screen
COPY elicit ./elicit
COPY prompts ./prompts
USER 1000:100
EXPOSE 3000
CMD ["node", "dist/src/server.js"]
