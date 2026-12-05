FROM node:22-bookworm-slim AS frontend

WORKDIR /build/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/index.html frontend/vite.config.ts frontend/tsconfig.json ./
COPY frontend/src ./src
COPY shared/finance ../shared/finance
RUN npm run build

FROM node:22-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY src/pilot-auth.ts src/pilot-server.ts src/pilot-workspace-http.ts src/pilot-workspace-actions.ts src/pilot-workspaces.ts src/serve-pilot.ts ./src/
COPY src/pilot-database.ts src/pilot-extraction-http.ts src/pilot-extraction-ledger.ts src/pilot-extraction-provider.ts src/extractor.ts src/validator.ts src/staffing-pricing.ts ./src/
COPY src/pilot-attachments.ts src/pilot-attachments-http.ts src/pilot-attachment-validation.ts src/pilot-clamd-scanner.ts ./src/
COPY shared/finance ./shared/finance
COPY frontend/src/store/workspaceTransitions.ts ./frontend/src/store/
COPY frontend/src/engine/financialCalculator.ts frontend/src/engine/legacyOvertimeReview.ts frontend/src/engine/manualQuoteDraft.ts frontend/src/engine/quoteRevision.ts frontend/src/engine/revisionPreview.ts ./frontend/src/engine/
COPY --from=frontend /build/frontend/dist ./frontend/dist

USER node
CMD ["npm", "run", "pilot"]
