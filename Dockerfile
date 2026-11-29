FROM node:22-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY src/pilot-auth.ts src/pilot-server.ts src/serve-pilot.ts ./src/

USER node
CMD ["npm", "run", "pilot"]
