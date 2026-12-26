# What's My Name?

A fast, tactile portrait-guessing game: see a real portrait, write the first name you think fits, and immediately see their real name, your running score, and how many earlier players guessed the same name.

## Local Quickstart

Requires **Node.js 22.13+** (zero external npm dependencies; uses built-in `node:http` and `node:sqlite`).

```bash
npm start     # starts http://127.0.0.1:4200 (owner mode: local test guesses don't count as crowd votes)
npm test      # runs unit, server, release-check, 24-viewport layout/contrast, and browser tests
```

## Production / Container Configuration

The included `Dockerfile` runs `node src/server.js` directly on Node 22 with persistent SQLite WAL storage:

| Environment Variable | Production Value | Purpose |
| --- | --- | --- |
| `HOST` | `0.0.0.0` | Listen address (`127.0.0.1` locally, `0.0.0.0` in containers) |
| `PORT` | `4200` (or platform `$PORT`) | HTTP port |
| `GUESSES_BY` | `player` | Records each browser's first guess per portrait as a crowd vote |
| `GUESSES_FILE` | `/data/guesses.db` | Path on persistent volume for SQLite WAL database |
| `MIN_VOTES` | `20` | Minimum distinct voters on a portrait before wrong-guess crowd `%` displays |
| `GROUP_ACCENTS` | `yes` | Groups accented and unaccented spellings together in vote tallies |

## Portrait Attribution & Photo Removal

Portraits are sourced from openly licensed photographs on Wikimedia Commons (`CC0`, `CC BY`, `CC BY-SA`) and public-domain collections at the Library of Congress. Full author credits, source links, and license links are shown after each guess (so file titles do not reveal names beforehand). To request removal of a portrait, open an issue on [GitHub Issues](https://github.com/patrg444/whats-my-name/issues).
