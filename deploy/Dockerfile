FROM node:20-bookworm-slim AS build
WORKDIR /directdrop
COPY package.json package-lock.json ./
COPY apps/web/package.json apps/web/package.json
COPY apps/signaling/package.json apps/signaling/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN npm ci --no-audit --no-fund
COPY . .
ARG VITE_ICE_TRANSPORT_POLICY=all
ARG VITE_SIGNALING_URL=
ENV VITE_ICE_TRANSPORT_POLICY=${VITE_ICE_TRANSPORT_POLICY}
ENV VITE_SIGNALING_URL=${VITE_SIGNALING_URL}
RUN npm run build
RUN npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:20-bookworm-slim AS signaling
WORKDIR /directdrop
ENV NODE_ENV=production
COPY --from=build /directdrop/node_modules ./node_modules
COPY --from=build /directdrop/apps/signaling/dist ./apps/signaling/dist
COPY --from=build /directdrop/apps/signaling/package.json ./apps/signaling/package.json
USER node
EXPOSE 8080
CMD ["node", "apps/signaling/dist/server.js"]

FROM caddy:2-alpine AS web
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /directdrop/apps/web/dist /srv
