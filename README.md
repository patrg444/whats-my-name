# What's My Name?

**Live App:** https://namemyface.com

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

### Stripe setup

- **Webhook:** point it at `/api/stripe/webhook` with `checkout.session.completed`, `checkout.session.async_payment_succeeded` and `customer.subscription.deleted`, and store its signing secret with `npx wrangler secret put STRIPE_WEBHOOK_SECRET`.
- **Cancelling the monthly pass:** in Stripe's customer portal settings, turn on cancelling and the portal's sign-in link, then put that link in `STRIPE_PORTAL_LINK` in `wrangler.jsonc`. Until it is there, the site does not sell the monthly pass and shows nobody a way to cancel one.

A `Dockerfile` is also included for running `node src/server.js` directly in any Node 22+ container environment (`HOST=0.0.0.0`, `GUESSES_BY=player`, `GUESSES_FILE=/data/guesses.db`).

## Portrait Attribution & Photo Removal

Portraits are sourced from openly licensed photographs on Wikimedia Commons (`CC0`, `CC BY`, `CC BY-SA`) and public-domain collections at the Library of Congress. Full author credits, source links, and license links are shown after each guess (so file titles do not reveal names beforehand). To request removal of a portrait, open an issue on [GitHub Issues](https://github.com/patrg444/whats-my-name/issues).

People who submitted their own photo remove it from `/evaluate.html`. That deletes the photo, the name and every guess about it from the database. A monthly pass is stored separately (`passes` table), so it keeps working after a photo is removed and ends when Stripe reports the subscription as cancelled.
