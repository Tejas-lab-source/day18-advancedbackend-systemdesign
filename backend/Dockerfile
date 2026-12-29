# One image for all four backend services. The command decides which one runs.
# Node runs the TypeScript files directly (it removes the types), so there is no build step.
FROM node:26-alpine AS base
WORKDIR /app
COPY package.json package-lock.json ./

FROM base AS tests
RUN npm ci
COPY . .
USER node
CMD ["npm", "test"]

FROM base AS runtime
ENV NODE_ENV=production
RUN npm ci --omit=dev
COPY . .
USER node
