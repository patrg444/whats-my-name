# What's My Name?

**Live App:** https://whats-my-name.patrickrgloria.workers.dev

A fast, tactile portrait-guessing game: see a real portrait, write the first name you think fits, and immediately see their real name, your running score, and how many earlier players guessed the same name.

## Local Quickstart

Requires **Node.js 22.13+** (zero external npm dependencies; uses built-in `node:http` and `node:sqlite`).

```bash
npm start     # starts http://127.0.0.1:4200 (owner mode: local test guesses don't count as crowd votes)
npm test      # runs unit, server, release-check, 24-viewport layout/contrast, and browser tests
```

## Deploying (Cloudflare Workers + SQLite Durable Object)

Production runs on Cloudflare Workers (`src/worker.js` + `wrangler.jsonc`) with static assets served from `public/` and guesses scored/persisted atomically inside a SQLite-backed Durable Object (`Game`):

```bash
npx wrangler deploy --dry-run
npx wrangler deploy
```

A `Dockerfile` is also included for running `node src/server.js` directly in any Node 22+ container environment (`HOST=0.0.0.0`, `GUESSES_BY=player`, `GUESSES_FILE=/data/guesses.db`).

## Portrait Attribution & Photo Removal

Portraits are sourced from openly licensed photographs on Wikimedia Commons (`CC0`, `CC BY`, `CC BY-SA`) and public-domain collections at the Library of Congress. Full author credits, source links, and license links are shown after each guess (so file titles do not reveal names beforehand). To request removal of a portrait, open an issue on [GitHub Issues](https://github.com/patrg444/whats-my-name/issues).
