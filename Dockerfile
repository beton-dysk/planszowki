FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
COPY test ./test
RUN npm run build

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production APP_PORT=3000
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist/src ./dist/src
COPY web ./web
COPY elicit ./elicit
USER 1000:100
EXPOSE 3000
CMD ["node", "dist/src/server.js"]
