// Core HTTP application shared by local Node server and Cloudflare Worker + Durable Object.
import { CONSENT } from '../public/consent.js';
import { exactKey, isName, written } from '../public/names.js';
import { ensureProfileAiPriors, topAiGuesses } from './ai.js';
import {
  DAILY_MODES,
  VALID_MODES,
  isValidDailyDate,
  isValidIsoDateFormat,
  selectDailyDeck,
  utcNextMidnight,
  utcToday
} from './daily.js';
import { ML_CONSENT_VERSION } from './evaluation.js';
import { REASONS } from './review.js';
import { whole } from './score.js';
import { sameSecret, verifyStripeWebhook } from './stripe.js';

const LONGEST_GUESS = 40, LONGEST_GUESS_REQ = 1_000, LONGEST_DAILY_REQ = 10_000, LONGEST_PROFILE_REQ = 550_000, MAX_JPEG_BYTES = 350_000;
const HEX_32 = /^[0-9a-f]{32}$/;
const PERSON_ID_RE = /^[a-zA-Z0-9_-]{1,40}$/;
const CLOSED = "We're not taking new photos right now. Please check back soon.";
const NOT_AGREED = 'Please tick the box to agree before sending your photo. If you already have, reload the page and try again.';

const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status,
  headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers
  }
});

const publicPerson = ({ id, face, alt, width, height }) => ({ id, face, alt, width, height });

function randomProfileId() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return `u_${[...bytes].map(b => b.toString(16).padStart(2, '0')).join('')}`;
}

function decodeJpegBase64(dataUrlOrBase64) {
  if (typeof dataUrlOrBase64 !== 'string') return null;
  const clean = dataUrlOrBase64.replace(/^data:image\/jpeg;base64,/i, '').trim();
  if (!clean || clean.length > 500_000 || !/^[A-Za-z0-9+/=]+$/.test(clean)) return null;
  try {
    const bin = atob(clean);
    if (bin.length < 64 || bin.length > MAX_JPEG_BYTES) return null;
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    // Verify SOI JPEG magic bytes FF D8 FF
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return null;
    return bytes;
  } catch {
    return null;
  }
}

/** Agreeing only counts for the words the page shows now. */
const agreed = body => body?.consent === true && body.consentVersion === CONSENT.version;

function parseAliases(raw, mainName) {
  const list = Array.isArray(raw) ? raw : (typeof raw === 'string' ? raw.split(/[,\u060C\u3001\uFF0C]/) : []);
  const seen = new Set([exactKey(mainName)]);
  const accepted = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > LONGEST_GUESS || !isName(trimmed)) continue;
    const key = exactKey(trimmed);
    if (seen.has(key)) continue;
    seen.add(key);
    accepted.push(written(trimmed));
    if (accepted.length >= 8) break;
  }
  return accepted;
}

export function createApp({
  people: all,
  sample,
  votes,
  settings: {
    minVotes,
    groupAccents,
    guessesBy,
    stripeSingleUrl = '',
    stripeMonthlyUrl = '',
    stripePortalUrl = '',
    stripeWebhookSecret = '',
    reviewKey = ''
  },
  ai = null
}) {
  // The monthly pass is only sold while customers have somewhere to cancel it.
  const monthlyOffered = Boolean(stripeMonthlyUrl && stripePortalUrl);
  const basePeople = all.filter(({ cleared }) => cleared === true);
  const fullPool = () => [...(votes.activeProfiles?.() ?? []), ...basePeople];

  /** An owner's key or the review key, sent in a header so that it stays out of addresses and logs. */
  const keyOf = request => (request.headers.get('Authorization') ?? '').replace(/^Bearer /, '');
  const isReviewer = request => Boolean(reviewKey) && sameSecret(keyOf(request), reviewKey);

  /** A submitted photo only goes to the AI service once it is approved, and only if its owner asked for an estimate. */
  async function estimate(id) {
    const imageBytes = ai && votes.aiAllowed(id) ? votes.photoBytes(id) : null;
    const priors = imageBytes && await ensureProfileAiPriors({ ai, imageBytes, personId: id });
    if (priors) votes.setProfileAiPriors(id, priors);        // changes nothing if the photo was deleted meanwhile
    return priors;
  }

  function listPeople(request) {
    const url = new URL(request.url);
    const mode = url.searchParams.get('mode');
    if (mode === null) {
      return json({
        sample,
        people: fullPool().map(publicPerson)
      });
    }
    if (!VALID_MODES.includes(mode)) return json({ error: 'Invalid mode.' }, 400);

    const today = utcToday();
    const dateParam = url.searchParams.get('date');
    let date = today;
    if (mode === 'daily' || mode === 'vintage') {
      date = dateParam ?? today;
      if (!isValidDailyDate(date, today)) return json({ error: 'Invalid date.' }, 400);
    } else if (dateParam !== null) {
      if (!isValidIsoDateFormat(dateParam)) return json({ error: 'Invalid date.' }, 400);
      date = dateParam;
    }

    const dailyDeck = selectDailyDeck({ people: basePeople, date, mode: 'daily', size: 8 });
    const vintageDeck = selectDailyDeck({ people: basePeople, date, mode: 'vintage', size: 8 });
    const communityDeck = votes.activeProfiles?.() ?? [];
    const freeDeck = [...communityDeck, ...basePeople];

    const selected =
      mode === 'daily'
        ? dailyDeck
        : mode === 'vintage'
          ? vintageDeck
          : mode === 'community'
            ? communityDeck
            : freeDeck;

    return json({
      sample,
      mode,
      date,
      resetsAt: utcNextMidnight(date),
      people: selected.map(publicPerson),
      modes: {
        daily: { count: dailyDeck.length, available: dailyDeck.length > 0 },
        vintage: { count: vintageDeck.length, available: vintageDeck.length > 0 },
        community: { count: communityDeck.length, available: communityDeck.length > 0 },
        free: { count: freeDeck.length, available: freeDeck.length > 0 }
      }
    });
  }

  function getPerson(id) {
    if (!PERSON_ID_RE.test(id)) return json({ error: 'Portrait not found.' }, 404);
    const curated = basePeople.find(one => one.id === id);
    if (curated) {
      return json({
        status: 'active',
        person: { ...publicPerson(curated), community: false }
      });
    }
    const status = votes.profileStatus?.(id) ?? null;
    if (status === 'active') {
      return json({
        status: 'active',
        person: {
          id,
          face: `/api/photo/${id}.jpg`,
          alt: 'Community portrait submitted for first-name evaluation',
          width: 800,
          height: 1000,
          community: true
        }
      });
    }
    if (votes.wasRemoved?.(id)) {
      return json({ error: 'This portrait was removed by its owner.' }, 410);
    }
    return json({ error: 'Portrait not found.' }, 404);
  }

  async function guess(request) {
    if (!/^application\/json\b/i.test(request.headers.get('Content-Type') ?? '')) return json({ error: 'Send JSON.' }, 415);
    const text = await request.text();
    if (text.length > LONGEST_GUESS_REQ) return json({ error: 'Too long.' }, 413);
    let asked = null;
    try { asked = JSON.parse(text); } catch { /* handled below */ }
    const { person: id, player, guess: typed } = asked ?? {};
    if (typeof typed !== 'string' || typed.length > LONGEST_GUESS || !isName(typed)) return json({ error: 'No name.' }, 400);
    if (typeof player !== 'string' || !HEX_32.test(player)) return json({ error: 'No player.' }, 400);
    const person = fullPool().find(one => one.id === id);
    if (!person) return json({ error: 'Nobody by that id.' }, 404);
    if (person.community && !person.aiPriors) {
      person.aiPriors = await estimate(id);
      // The photo may have been removed meanwhile, and nothing about it may be saved after that.
      if (!fullPool().some(one => one.id === id)) return json({ error: 'Nobody by that id.' }, 404);
    }
    const result = votes.take({ person, player, by: guessesBy, typed, groupAccents, minVotes });
    let topGuesses = [];
    let topGuessesSource = 'unavailable';
    if (result.source === 'votes') {
      topGuesses = votes.topGuesses?.({ personId: person.id, player, groupAccents, limit: 5 }) ?? [];
      topGuessesSource = 'votes';
    } else if (result.source === 'ai_estimate') {
      topGuesses = topAiGuesses({ person, groupAccents, limit: 5 });
      topGuessesSource = 'ai_estimate';
    }

    return json({
      guess: written(typed),
      name: person.name,
      right: result.right,
      score: whole(result.score),
      source: result.source,
      voters: result.voters,
      minVotes: result.minVotes,
      same: result.source === 'votes' ? result.same : null,
      topGuesses,
      topGuessesSource,
      ...(result.source === 'ai_estimate' && { calibrated: false }),
      ...(person.credit && { credit: person.credit })
    });
  }

  async function completeDaily(request) {
    if (!/^application\/json\b/i.test(request.headers.get('Content-Type') ?? '')) return json({ error: 'Send JSON.' }, 415);
    const text = await request.text();
    if (text.length > LONGEST_DAILY_REQ) return json({ error: 'Too long.' }, 413);
    let body = null;
    try { body = JSON.parse(text); } catch { /* handled below */ }
    const { date, mode, player } = body ?? {};
    if (typeof player !== 'string' || !HEX_32.test(player)) return json({ error: 'Invalid player.' }, 400);
    if (typeof mode !== 'string' || !DAILY_MODES.includes(mode)) return json({ error: 'Invalid mode.' }, 400);
    if (typeof date !== 'string' || !isValidDailyDate(date)) return json({ error: 'Invalid date.' }, 400);

    const dailyIds = selectDailyDeck({ people: basePeople, date, mode, size: 8 }).map(p => p.id);
    if (!dailyIds.length) return json({ error: 'No portraits available for this daily challenge.' }, 400);

    return json(votes.completeDailyRun({ date, mode, player, dailyIds }), 200);
  }

  function dailyStats(request) {
    const url = new URL(request.url);
    const mode = url.searchParams.get('mode') ?? 'daily';
    if (!DAILY_MODES.includes(mode)) return json({ error: 'Invalid mode.' }, 400);
    const date = url.searchParams.get('date') ?? utcToday();
    if (!isValidDailyDate(date)) return json({ error: 'Invalid date.' }, 400);
    const playerParam = url.searchParams.get('player');
    if (playerParam !== null && playerParam !== '' && !HEX_32.test(playerParam)) {
      return json({ error: 'Invalid player.' }, 400);
    }
    const player = playerParam || null;
    const dailyIds = selectDailyDeck({ people: basePeople, date, mode, size: 8 }).map(p => p.id);
    const roundSize = dailyIds.length || 8;
    return json(votes.dailyStats({ date, mode, player, roundSize }), 200);
  }

  function getProfile(request) {
    const owner = new URL(request.url).searchParams.get('owner') ?? '';
    if (!HEX_32.test(owner)) return json({ error: 'Invalid owner token.' }, 400);
    return json({
      open: Boolean(reviewKey),
      plans: {
        singleConfigured: Boolean(stripeSingleUrl),
        monthlyConfigured: monthlyOffered
      },
      pass: { active: votes.hasActivePass(owner), manageUrl: stripePortalUrl || null },
      replacementDue: votes.replacementDue(owner),
      notices: votes.notices(owner),
      profiles: votes.ownerEvaluations(owner, groupAccents)
    });
  }

  async function createDraft(request) {
    if (!reviewKey) return json({ error: CLOSED }, 503);
    if (!/^application\/json\b/i.test(request.headers.get('Content-Type') ?? '')) return json({ error: 'Send JSON.' }, 415);
    const text = await request.text();
    if (text.length > LONGEST_PROFILE_REQ) return json({ error: 'Too long.' }, 413);
    let body = null;
    try { body = JSON.parse(text); } catch { /* handled below */ }
    const { ownerToken, name: rawName, alsoRight: rawAliases, plan, imageBase64, aiConsent, mlConsent } = body ?? {};
    if (typeof ownerToken !== 'string' || !HEX_32.test(ownerToken)) return json({ error: 'Invalid owner token.' }, 400);
    if (typeof rawName !== 'string' || rawName.length > LONGEST_GUESS || !isName(rawName)) return json({ error: 'Enter a valid first name.' }, 400);
    if (!['free', 'single', 'monthly'].includes(plan)) return json({ error: 'Choose free, single, or monthly plan.' }, 400);
    if (!agreed(body)) return json({ error: NOT_AGREED }, 400);
    if (mlConsent !== undefined && typeof mlConsent !== 'boolean') {
      return json({ error: 'mlConsent must be true or false.' }, 400);
    }
    const optedInMl = mlConsent === true;
    if (plan === 'monthly' && !monthlyOffered) return json({ error: "The monthly pass isn't available right now. Choose another option." }, 400);
    const imageBytes = decodeJpegBase64(imageBase64);
    if (!imageBytes) return json({ error: 'Upload a valid cropped JPEG portrait under 350 KB.' }, 400);

    if (plan === 'free' && (votes.countActiveFreeProfiles?.(ownerToken) ?? 0) >= 2) {
      return json({ error: 'You already have 2 free photos live or waiting for approval. Remove one first or choose a paid option.' }, 429);
    }

    const name = written(rawName);
    const alsoRight = parseAliases(rawAliases, name);
    const id = randomProfileId();
    const needsPayment = plan !== 'free' && !(plan === 'single' && votes.useReplacement(ownerToken));
    votes.saveConsent({ id, version: CONSENT.version, ai: aiConsent === true });
    votes.createProfileDraft({
      id,
      ownerToken,
      name,
      alsoRight,
      plan,
      imageBytes,
      status: needsPayment ? 'pending' : 'review',
      mlConsent: optedInMl,
      mlConsentVersion: ML_CONSENT_VERSION
    });
    if (!needsPayment) {
      return json({
        id,
        status: 'review',
        plan,
        checkoutUrl: null,
        guessUrl: `/guess/${id}`,
        resultsUrl: `/results/${id}`,
        mlConsent: optedInMl,
        mlConsentVersion: optedInMl ? ML_CONSENT_VERSION : null
      }, 201);
    }

    const baseLink = plan === 'monthly' ? stripeMonthlyUrl : stripeSingleUrl;
    const checkoutUrl = baseLink
      ? `${baseLink}${baseLink.includes('?') ? '&' : '?'}client_reference_id=${encodeURIComponent(id)}`
      : null;

    return json({
      id,
      status: 'pending',
      plan,
      checkoutUrl,
      mlConsent: optedInMl,
      mlConsentVersion: optedInMl ? ML_CONSENT_VERSION : null
    }, 201);
  }

  async function swapPhoto(request) {
    if (!reviewKey) return json({ error: CLOSED }, 503);
    if (!/^application\/json\b/i.test(request.headers.get('Content-Type') ?? '')) return json({ error: 'Send JSON.' }, 415);
    const text = await request.text();
    if (text.length > LONGEST_PROFILE_REQ) return json({ error: 'Too long.' }, 413);
    let body = null;
    try { body = JSON.parse(text); } catch { /* handled below */ }
    const { ownerToken, name: rawName, alsoRight: rawAliases, imageBase64, aiConsent, mlConsent } = body ?? {};
    if (typeof ownerToken !== 'string' || !HEX_32.test(ownerToken)) return json({ error: 'Invalid owner token.' }, 400);
    if (typeof rawName !== 'string' || rawName.length > LONGEST_GUESS || !isName(rawName)) return json({ error: 'Enter a valid first name.' }, 400);
    if (!agreed(body)) return json({ error: NOT_AGREED }, 400);
    if (mlConsent !== undefined && typeof mlConsent !== 'boolean') {
      return json({ error: 'mlConsent must be true or false.' }, 400);
    }
    const optedInMl = mlConsent === true;
    const imageBytes = decodeJpegBase64(imageBase64);
    if (!imageBytes) return json({ error: 'Upload a valid cropped JPEG portrait under 350 KB.' }, 400);

    if (!votes.hasActivePass(ownerToken)) return json({ error: 'No active monthly Unlimited Pass found for this browser.' }, 403);
    if (votes.isWaiting(ownerToken, 'monthly')) return json({ error: 'Your last photo is still waiting for approval. Remove it first if you want to send a different one.' }, 409);

    const name = written(rawName);
    const alsoRight = parseAliases(rawAliases, name);
    const newId = randomProfileId();
    votes.saveConsent({ id: newId, version: CONSENT.version, ai: aiConsent === true });
    return json(votes.swapSubscriberPhoto({
      ownerToken,
      newId,
      name,
      alsoRight,
      imageBytes,
      mlConsent: optedInMl,
      mlConsentVersion: ML_CONSENT_VERSION
    }));
  }

  async function updateConsent(request) {
    if (!/^application\/json\b/i.test(request.headers.get('Content-Type') ?? '')) return json({ error: 'Send JSON.' }, 415);
    const text = await request.text();
    if (text.length > LONGEST_GUESS_REQ) return json({ error: 'Too long.' }, 413);
    let body = null;
    try { body = JSON.parse(text); } catch { /* handled below */ }
    const { id, ownerToken, mlConsent } = body ?? {};
    if (typeof id !== 'string' || !/^u_[0-9a-f]{16}$/.test(id)) return json({ error: 'Invalid profile id.' }, 400);
    if (typeof ownerToken !== 'string' || !HEX_32.test(ownerToken)) return json({ error: 'Invalid owner token.' }, 400);
    if (typeof mlConsent !== 'boolean') return json({ error: 'mlConsent must be true or false.' }, 400);
    const updated = votes.setProfileMlConsent?.({
      id,
      ownerToken,
      mlConsent,
      mlConsentVersion: ML_CONSENT_VERSION
    }) ?? null;
    if (!updated) return json({ error: 'Profile not found.' }, 404);
    return json(updated);
  }

  async function removeProfile(request) {
    if (!/^application\/json\b/i.test(request.headers.get('Content-Type') ?? '')) return json({ error: 'Send JSON.' }, 415);
    const text = await request.text();
    if (text.length > LONGEST_GUESS_REQ) return json({ error: 'Too long.' }, 413);
    let body = null;
    try { body = JSON.parse(text); } catch { /* handled below */ }
    const { id, ownerToken } = body ?? {};
    if (typeof id !== 'string' || !/^u_[0-9a-f]{16}$/.test(id)) return json({ error: 'Invalid profile id.' }, 400);
    if (typeof ownerToken !== 'string' || !HEX_32.test(ownerToken)) return json({ error: 'Invalid owner token.' }, 400);
    const removed = votes.removeProfile({ id, ownerToken }) || votes.dismissNotice({ id, ownerToken });
    if (!removed) return json({ error: 'Profile not found.' }, 404);
    return json({ removed: true, id });
  }

  /** For whoever holds the review key: what is waiting and what is live, and one decision at a time. */
  async function review(request) {
    if (!reviewKey) return json({ error: 'Photo review is not set up yet: the REVIEW_KEY secret is missing or shorter than 20 characters.' }, 503);
    if (!isReviewer(request)) return json({ error: "That key isn't right." }, 401);
    if (request.method !== 'POST') {
      return json({
        reasons: Object.entries(REASONS).map(([code, text]) => ({ code, text })),
        waiting: votes.photosToCheck('review'),
        live: votes.photosToCheck('active')
      });
    }
    const body = await request.json().catch(() => null);
    const { id, decision, reason } = body ?? {};
    if (typeof id !== 'string' || !/^u_[0-9a-f]{16}$/.test(id)) return json({ error: 'Invalid profile id.' }, 400);
    if (decision === 'approve') {
      if (!votes.approvePhoto(id)) return json({ error: 'This photo is no longer waiting.' }, 404);
      await estimate(id);
      return json({ id, status: 'active' });
    }
    if (decision !== 'reject' || typeof reason !== 'string' || !Object.hasOwn(REASONS, reason)) return json({ error: 'Approve it, or give one of the reasons.' }, 400);
    if (!votes.rejectPhoto(id, reason)) return json({ error: 'This photo is already gone.' }, 404);
    return json({ id, status: 'rejected' });
  }

  async function stripeWebhook(request) {
    if (!stripeWebhookSecret) return json({ error: 'Webhook secret not configured.' }, 503);
    const sig = request.headers.get('Stripe-Signature') ?? '';
    const rawBody = await request.text();
    const event = await verifyStripeWebhook({ rawBody, signatureHeader: sig, secret: stripeWebhookSecret });
    if (!event) return json({ error: 'Invalid Stripe signature.' }, 400);

    const type = event.type;
    const obj = event.data?.object ?? {};
    if (type === 'checkout.session.completed' || type === 'checkout.session.async_payment_succeeded') {
      const refId = obj.client_reference_id;
      const paid = obj.payment_status === 'paid' || type === 'checkout.session.async_payment_succeeded';
      if (paid && typeof refId === 'string' && /^u_[0-9a-f]{16}$/.test(refId)) {
        votes.markPaid({
          id: refId,
          sessionId: obj.id ?? null,
          customerId: typeof obj.customer === 'string' ? obj.customer : null,
          subscriptionId: typeof obj.subscription === 'string' ? obj.subscription : null
        });
      }
    } else if (type === 'customer.subscription.deleted') {
      if (typeof obj.id === 'string') votes.pauseSubscription(obj.id);
    }
    return json({ received: true });
  }

  /** Until a photo is live, only its owner and the reviewer can open it. */
  function servePhoto(request, pathname) {
    const id = pathname.match(/^\/api\/photo\/(u_[0-9a-f]{16})\.jpg$/)?.[1];
    const photo = id && votes.photoAccess(id);
    if (!photo || !(photo.live || keyOf(request) === photo.owner || isReviewer(request))) return json({ error: 'Not found.' }, 404);
    return new Response(votes.photoBytes(id), {
      status: 200,
      headers: {
        'Content-Type': 'image/jpeg',
        'Cache-Control': photo.live ? 'private, max-age=300' : 'no-store',           // shared caches must not keep a photo its owner can delete
        'X-Content-Type-Options': 'nosniff'
      }
    });
  }

  const routes = {
    '/api/people': [['GET', 'HEAD'], listPeople],
    '/api/guess': [['POST'], guess],
    '/api/daily/complete': [['POST'], completeDaily],
    '/api/daily/stats': [['GET', 'HEAD'], dailyStats],
    '/api/profile': [['GET', 'HEAD'], getProfile],
    '/api/profile/draft': [['POST'], createDraft],
    '/api/profile/swap': [['POST'], swapPhoto],
    '/api/profile/consent': [['POST'], updateConsent],
    '/api/profile/remove': [['POST'], removeProfile],
    '/api/review': [['GET', 'HEAD', 'POST'], review],
    '/api/stripe/webhook': [['POST'], stripeWebhook]
  };

  return async request => {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith('/api/photo/')) {
      if (!['GET', 'HEAD'].includes(request.method)) return json({ error: 'GET, HEAD only.' }, 405, { Allow: 'GET, HEAD' });
      const response = servePhoto(request, pathname);
      if (request.method !== 'HEAD') return response;
      await response.body?.cancel();
      return new Response(null, { status: response.status, headers: response.headers });
    }
    const personMatch = pathname.match(/^\/api\/person\/([^/]+)$/);
    if (personMatch) {
      if (!['GET', 'HEAD'].includes(request.method)) return json({ error: 'GET, HEAD only.' }, 405, { Allow: 'GET, HEAD' });
      const response = getPerson(personMatch[1]);
      if (request.method !== 'HEAD') return response;
      await response.body?.cancel();
      return new Response(null, { status: response.status, headers: response.headers });
    }
    const [methods, reply] = routes[pathname] ?? [];
    if (!reply) return json({ error: 'Not found.' }, 404);
    if (!methods.includes(request.method)) return json({ error: `${methods.join(', ')} only.` }, 405, { Allow: methods.join(', ') });
    const response = await reply(request);
    if (request.method !== 'HEAD') return response;
    await response.body?.cancel();
    return new Response(null, { status: response.status, headers: response.headers });
  };
}
