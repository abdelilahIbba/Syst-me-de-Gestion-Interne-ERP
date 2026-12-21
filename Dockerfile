FROM node:22-alpine
WORKDIR /app
RUN npm install -g bun
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build
RUN chown -R node:node /app
ENV NODE_ENV=production
EXPOSE 8080
USER node
CMD ["npm", "start"]
