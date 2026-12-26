FROM node:22-bookworm-slim

WORKDIR /app

COPY package.json ./
COPY public ./public
COPY src ./src
COPY tools ./tools

RUN mkdir -p /data && chown -R node:node /app /data

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4200 \
    GUESSES_BY=player \
    GUESSES_FILE=/data/guesses.db

EXPOSE 4200

CMD ["node", "src/server.js"]
