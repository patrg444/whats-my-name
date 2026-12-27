# What's My Name?

**Live App:** https://namemyface.com

A widescreen and mobile interactive portrait-guessing web app: see a real portrait, type the first name you think fits, and get a player-paced reveal showing the person's real name (`Real name: <Name>`), an exact-spelling match badge (`Name match`), the score of the guess and the top five names for the photo. Every portrait starts with name scores from a vision model (`tools/name-model/`), and real guesses are added to them as they come in (`src/estimate.js`). Every guess counts, but names for the other gender are never listed, and unknown words only from five players on (`listable` in `src/name-ranks.js`).

## How It Works

- **8-portrait rounds:** Opening `/` deals today's 8-portrait round, and pressing **Play again** deals fresh rounds from approved player uploads and curated portraits without repeats.
- **Your own photo (`/evaluate.html`):** adults 18+ crop a portrait of themselves and send it for free, two at a time. It joins the game once a person has approved it at `/review.html`. At most 100 photos wait for approval at a time; while that list is full, no photos are taken. Its owner sees the guesses at `/results/:id`, and can delete the photo and its guesses anytime.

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

### Support link

Playing and sending a photo are free. Put the address of a Buy Me a Coffee page in `SUPPORT_LINK` in `wrangler.jsonc`, and a button for it shows when a round is over. While it is empty there is no button. `public/privacy.html` has to mention that page then, which `tools/release-check.js` checks.

### Earlier payments

Sending a photo used to cost money. Nothing is sold any more, but `/api/stripe/webhook` still listens to Stripe: a payment that was already under way puts its photo up for approval, and a cancelled monthly pass ends. It needs `checkout.session.completed`, `checkout.session.async_payment_succeeded` and `customer.subscription.deleted`, and its signing secret in `npx wrangler secret put STRIPE_WEBHOOK_SECRET`.

### Photo review

Submitted photos stay hidden until somebody approves them at `/review.html`, which opens with the `REVIEW_KEY` secret. Until that secret is set, the site takes no photos. This makes a new key, copies it to the clipboard for your password manager, and stores it:

```bash
openssl rand -hex 24 | tr -d '\n' | tee >(pbcopy) | npx wrangler secret put REVIEW_KEY
```

- A photo that isn't approved is deleted, and its sender sees the reason.
- Each new photo is announced by email to the address in the `REVIEW_EMAIL_TO` secret. Without one, look at the page regularly.
- The wording people agree to is in `public/consent.js`. Give it a new `version` whenever it changes.
- `npm start` prints a review key of its own for this computer each time.

A `Dockerfile` is also included for running `node src/server.js` directly in any Node 22+ container environment (`HOST=0.0.0.0`, `GUESSES_BY=player`, `GUESSES_FILE=/data/guesses.db`).

## Portrait Attribution & Photo Removal

Portraits are sourced from openly licensed photographs on Wikimedia Commons (`CC0`, `CC BY`, `CC BY-SA`) and public-domain collections at the Library of Congress. Full author credits, source links, and license links are shown after each guess (so file titles do not reveal names beforehand). To request removal of a portrait, open an issue on [GitHub Issues](https://github.com/patrg444/whats-my-name/issues).

People who submitted their own photo remove it from `/evaluate.html`. That deletes the photo, the name and every guess about it from the database. A monthly pass from when sending a photo cost money is stored separately (`passes` table) and ends when Stripe reports the subscription as cancelled.
