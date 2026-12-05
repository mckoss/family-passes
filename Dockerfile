# The site is built with the dev dependencies; the server itself needs only Node, so the runtime
# stage has no node_modules.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package.json ./
COPY --from=build /app/dist ./dist
COPY --from=build /app/server ./server
EXPOSE 8080
# Runs as root: Railway mounts volumes owned by root. Node runs the TypeScript directly.
CMD ["node", "--disable-warning=ExperimentalWarning", "server/main.ts"]
