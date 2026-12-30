FROM node:22-alpine AS builder

WORKDIR /app

# The DevOps adapter is a sibling of backend, so its dependencies must also
# be resolvable from /app/node_modules during TypeScript compilation and runtime.
COPY package*.json ./
RUN npm ci

# Install backend-specific dependencies
COPY backend/package*.json ./backend/
WORKDIR /app/backend
RUN npm ci

# Copy full source trees required for TypeScript compilation
WORKDIR /app
COPY backend ./backend
COPY devops-adapter ./devops-adapter
COPY experiment-engine ./experiment-engine
COPY ml-service/src/model.ts ./ml-service/src/model.ts

# Build backend
WORKDIR /app/backend
RUN npm run build


FROM node:22-alpine AS runner

# Install git, curl, and certificates for repository acquisition
RUN apk add --no-cache git curl ca-certificates docker-cli

WORKDIR /app

# Install root-level dependencies required by sibling DevOps adapter modules.
COPY package*.json ./
RUN npm ci --omit=dev

WORKDIR /app/backend

# Install backend-specific production dependencies
COPY backend/package*.json ./
RUN npm ci --omit=dev

# Copy compiled JavaScript output
COPY --from=builder /app/backend/dist ./dist

EXPOSE 5000

CMD ["node", "dist/backend/src/server.js"]