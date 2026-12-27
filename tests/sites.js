// The site opened both ways it can run: with the local storage, and with the live server's own code on a stand-in for its database.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CONSENT } from '../public/consent.js';
import { createApp } from '../src/app.js';
import { madeUp } from '../src/people.js';
import { readSettings } from '../src/settings.js';
import { computeStripeHmacHex } from '../src/stripe.js';
import { openVotes } from '../src/votes.js';
import worker, { Game } from '../src/worker.js';

const WEBHOOK_SECRET = 'made-up-for-these-tests';
export const REVIEW_KEY = 'also-made-up-for-these-tests';
const ENV = {
  GUESSES_BY: 'player',
  STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
  REVIEW_KEY
};

/** What the page sends with every photo once the box is ticked: the agreement, and whether the sender said woman or man. */
export const AGREED = { consent: true, consentVersion: CONSENT.version, gender: 'm' };
/** The site asks the name model after it has answered, so a test has to wait for it: `done` looks, and says when it is so. */
export async function eventually(done, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (await done()) return true;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  return false;
}
/** What a made-up name model answers: men's names, a woman's, one that both carry and one that nobody has. */
export const MODEL_ANSWER = { age: 41, top: [
  { name: 'Daniel', score: 20 }, { name: 'Michael', score: 15 }, { name: 'Claire', score: 14 }, { name: 'Ashley', score: 9 },
  { name: 'Osmira', score: 9 }, { name: 'James', score: 8 }, { name: 'Robert', score: 7 }, { name: 'William', score: 6 }
] };
/** The names of MODEL_ANSWER that a man's photo keeps, as the game shows them while nobody has guessed. */
export const MENS_NAMES = [['Daniel', 20], ['Michael', 15], ['James', 8], ['Robert', 7], ['William', 6]].map(([name, percent]) => ({ name, percent, count: 0 }));
/** Real guesses as the server hands them to the scores: { Kevin: 3, Daniel: 2 } becomes the list of names with their counts, the most guessed first. */
export const guessed = counts => Object.entries(counts).map(([name, count]) => ({ name, count })).sort((one, two) => two.count - one.count || one.name.localeCompare(two.name));
/** A made-up name model that notes what it is sent. `answer` can be changed, and `null` stands for no answer. */
export function madeUpModel() {
  const model = {
    asked: [],
    answer: MODEL_ANSWER,
    run: async (id, input) => {
      model.asked.push({ id, input, text: JSON.stringify(input) });
      if (!model.answer) throw new Error('no answer');
      return { response: model.answer };
    }
  };
  return model;
}
/** Not a picture anybody could look at, only something the server takes for a JPEG and that can be recognised again. */
export const photo = mark => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from(mark.repeat(400))]).toString('base64');
export const bearer = key => ({ Authorization: `Bearer ${key}` });

/** The parts of a Durable Object's storage that src/worker.js uses. Like the real one it hands out ArrayBuffers, and it turns down transaction statements and other kinds of values. */
function durableStorage(db) {
  return {
    sql: {
      exec(query, ...values) {
        if (/^\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT)/i.test(query) || /^\s*PRAGMA(?!\s+table_info)/i.test(query)) throw new Error(`A Durable Object does not run: ${query}`);
        const given = values.map(value => {
          if (value instanceof ArrayBuffer) return new Uint8Array(value);
          if (value === null || ['string', 'number'].includes(typeof value)) return value;
          throw new TypeError(`A Durable Object cannot store: ${value}`);
        });
        const rows = db.prepare(query).all(...given).map(row => Object.fromEntries(Object.entries(row).map(([key, value]) =>
          [key, value instanceof Uint8Array ? value.slice().buffer : value])));
        return { toArray: () => rows };
      }
    },
    transactionSync(work) {
      db.exec('BEGIN');
      try {
        const result = work();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
  };
}

/** Each opens a site on a database file and gives back a way to send it requests and a way to stop it. */
const BACKENDS = {
  local(file, env, ai) {
    const sendEmail = typeof env.REVIEW_EMAIL?.send === 'function'
      ? async ({ from, to, raw }) => {
        const makeMsg = env.MAKE_EMAIL_MESSAGE ?? ((f, t, r) => ({ from: f, to: t, raw: r }));
        await env.REVIEW_EMAIL.send(await makeMsg(from, to, raw));
      }
      : null;
    const votes = openVotes(file), app = createApp({ ...madeUp, votes, settings: readSettings(env), ai, sendEmail });
    return { send: app, stop: () => votes.close() };
  },
  live(file, env, ai) {
    const db = new DatabaseSync(file), game = new Game({ storage: durableStorage(db) }, { ...env, AI: ai });
    const bindings = { GAME: { idFromName: name => name, get: () => ({ fetch: request => game.fetch(request) }) } };
    return { send: request => worker.fetch(request, bindings), stop: () => db.close() };
  }
};
export const backends = Object.keys(BACKENDS);

/** `prepare` gets the empty database first, to fill it the way an older version left it. */
export function openSite(backend, { env = {}, ai = null, prepare } = {}) {
  const file = join(mkdtempSync(join(tmpdir(), 'site-')), 'guesses.db');
  if (prepare) {
    const old = new DatabaseSync(file);
    prepare(old);
    old.close();
  }
  const start = () => BACKENDS[backend](file, { ...ENV, ...env }, ai);
  let site = start();

  async function call(path, body, headers = {}) {
    const response = await site.send(new Request(`http://localhost${path}`, body === undefined
      ? { headers }
      : { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) }));
    const json = response.headers.get('Content-Type')?.includes('json');
    return { status: response.status, headers: response.headers, body: json ? await response.json() : new Uint8Array(await response.arrayBuffer()) };
  }
  async function stripe(type, object) {
    const body = JSON.stringify({ type, data: { object } }), time = Math.floor(Date.now() / 1000);
    return call('/api/stripe/webhook', body, { 'Stripe-Signature': `t=${time},v1=${await computeStripeHmacHex(WEBHOOK_SECRET, time, body)}` });
  }

  /** Changes the database behind the site's back, to leave it the way an earlier version did. */
  function write(query, ...values) {
    const db = new DatabaseSync(file);
    try { db.prepare(query).run(...values); } finally { db.close(); }
  }
  /** Turns a photo into one from when sending it cost money, and nobody has paid for it yet. */
  const unpaid = id => write("UPDATE profiles SET status = 'pending', plan = 'single' WHERE id = ?", id);
  const pay = (id, subscription = null, customer = 'cus_test') => stripe('checkout.session.completed', { id: 'cs_test', client_reference_id: id, payment_status: 'paid', customer, subscription });

  const decide = decision => call('/api/review', decision, bearer(REVIEW_KEY));
  return {
    file, call, write, unpaid, pay,
    /** Turns a photo into one from when sending it cost money, and that was paid for. */
    paid: (id, ...by) => { unpaid(id); return pay(id, ...by); },
    /** Players could once report a photo. One that was reported before anybody had checked it is hidden until then. */
    reported(id, reason = 'unclear') {
      write("UPDATE profiles SET status = 'quarantined' WHERE id = ? AND status = 'review'", id);
      write('INSERT INTO photo_reports (id, reporter, reason, created_at) VALUES (?, ?, ?, ?)', id, 'f'.repeat(32), reason, new Date().toISOString());
    },
    approve: id => decide({ id, decision: 'approve' }),
    reject: (id, reason = 'not-you') => decide({ id, decision: 'reject', reason }),
    toCheck: async () => (await decide()).body,
    endSubscription: id => stripe('customer.subscription.deleted', { id }),
    /** Looks straight into the database, past everything the site itself would leave out. */
    rows(query, ...values) {
      const db = new DatabaseSync(file, { readOnly: true });
      try { return db.prepare(query).all(...values).map(row => ({ ...row })); } finally { db.close(); }
    },
    restart() { site.stop(); site = start(); },
    close() { site.stop(); rmSync(dirname(file), { recursive: true, force: true }); }
  };
}
