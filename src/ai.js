// Server-only calibrated AI agreement engine for Trial 1 (before minVotes human votes exist).
// Uses static ESM JSON import with zero node:fs calls so it runs identically in Node 22+ and Cloudflare Workers.
import { exactKey, isName, looseKey, written } from '../public/names.js';
import priors from './ai-priors.json' with { type: 'json' };

const COHORT_KEYS = [
  'female_young',
  'female_older',
  'female_vintage',
  'male_young',
  'male_older',
  'male_vintage',
  'neutral'
];

const COHORT_SET = new Set(COHORT_KEYS);

const WORKERS_AI_MODELS = [
  '@cf/mistralai/mistral-small-3.1-24b-instruct',
  '@cf/meta/llama-4-scout-17b-16e-instruct'
];

const WORKERS_AI_TIMEOUT_MS = 3800;

// Precomputed lookup tables over priors.names (built once at module initialization).
const exactIndex = new Map();
const looseIndex = new Map();
const bankEntries = priors.names.map((name, idx) => {
  const exact = exactKey(name);
  const loose = looseKey(name);
  if (!exactIndex.has(exact)) exactIndex.set(exact, idx);
  let bucket = looseIndex.get(loose);
  if (!bucket) {
    bucket = [];
    looseIndex.set(loose, bucket);
  }
  bucket.push(idx);
  return { exact, loose, idx };
});

// Curated nickname / diminutive equivalence map -> canonical bank keys (60% inheritance when not directly in bank).
const NICKNAMES = {
  abby: ['abigail'],
  al: ['albert', 'alan', 'alexander', 'alfred'],
  alec: ['alexander'],
  alex: ['alexander', 'alexandra'],
  alfie: ['alfred'],
  allie: ['alice', 'allison', 'alison'],
  andy: ['andrew'],
  angie: ['angela'],
  annie: ['anna', 'anne'],
  archie: ['archibald', 'arthur'],
  arnie: ['arnold'],
  art: ['arthur'],
  artie: ['arthur'],
  ash: ['ashley'],
  babs: ['barbara'],
  barb: ['barbara'],
  barney: ['bernard'],
  bart: ['bartholomew'],
  bea: ['beatrice'],
  becky: ['rebecca'],
  ben: ['benjamin'],
  benny: ['benjamin'],
  bernie: ['bernard'],
  bert: ['albert', 'robert', 'herbert'],
  bess: ['elizabeth'],
  beth: ['elizabeth'],
  bette: ['elizabeth', 'betty'],
  betty: ['elizabeth'],
  bill: ['william'],
  billy: ['william'],
  bob: ['robert'],
  bobby: ['robert'],
  brad: ['bradley'],
  brie: ['brianna'],
  cammie: ['camille', 'camila'],
  carrie: ['caroline', 'carolyn'],
  cassie: ['cassandra'],
  cathy: ['catherine', 'katherine'],
  cece: ['cecilia', 'celine'],
  charlie: ['charles', 'charlotte'],
  chet: ['chester'],
  chris: ['christopher', 'christine', 'christian'],
  chrissy: ['christine'],
  chuck: ['charles'],
  cindy: ['cynthia'],
  clairey: ['claire'],
  cliff: ['clifford'],
  connie: ['constance'],
  dan: ['daniel'],
  danny: ['daniel'],
  dave: ['david'],
  davey: ['david'],
  deb: ['deborah'],
  debbie: ['deborah'],
  debra: ['deborah'],
  del: ['delbert'],
  denny: ['dennis'],
  dick: ['richard'],
  dima: ['dmitri'],
  dolly: ['dorothy'],
  don: ['donald'],
  donnie: ['donald'],
  dot: ['dorothy'],
  dottie: ['dorothy'],
  doug: ['douglas'],
  drew: ['andrew'],
  ed: ['edward'],
  eddie: ['edward'],
  eli: ['elijah', 'elias'],
  eliza: ['elizabeth'],
  ella: ['eleanor'],
  ellie: ['eleanor', 'elizabeth'],
  em: ['emily', 'emma'],
  emmy: ['emily', 'emma'],
  ernie: ['ernest'],
  evie: ['evelyn'],
  flo: ['florence'],
  fran: ['frances', 'francis'],
  frank: ['francis', 'franklin'],
  frankie: ['francis', 'franklin'],
  fred: ['frederick', 'alfred'],
  freddie: ['frederick', 'alfred'],
  gabby: ['gabriela', 'gabriel'],
  gale: ['abigail'],
  gene: ['eugene'],
  geoff: ['geoffrey'],
  gerry: ['gerald', 'gerard'],
  gil: ['gilbert'],
  ginny: ['virginia'],
  greg: ['gregory'],
  gus: ['augustus', 'constantine'],
  hal: ['harold', 'henry'],
  hank: ['henry'],
  harry: ['henry', 'harold'],
  hattie: ['harriet'],
  herb: ['herbert'],
  howie: ['howard'],
  izzy: ['isabella', 'isabelle', 'isaac'],
  jack: ['john', 'jackson'],
  jackie: ['jacqueline'],
  jake: ['jacob'],
  jan: ['janet', 'janice'],
  jay: ['jason', 'james'],
  jeff: ['jeffrey'],
  jen: ['jennifer'],
  jenny: ['jennifer'],
  jerry: ['gerald', 'jerome'],
  jess: ['jessica', 'jesse'],
  jessie: ['jessica', 'jesse'],
  jill: ['jillian'],
  jim: ['james'],
  jimmy: ['james'],
  jo: ['joanna', 'joanne', 'josephine'],
  jody: ['judith'],
  joe: ['joseph'],
  joey: ['joseph'],
  johnny: ['john', 'jonathan'],
  jon: ['jonathan', 'john'],
  jonny: ['john', 'jonathan'],
  josh: ['joshua'],
  josie: ['josephine'],
  judy: ['judith'],
  jules: ['julian', 'julia', 'juliet'],
  kate: ['katherine', 'catherine'],
  kathy: ['katherine', 'catherine'],
  katie: ['katherine', 'catherine'],
  katya: ['ekaterina', 'katerina'],
  ken: ['kenneth'],
  kenny: ['kenneth'],
  kim: ['kimberly'],
  kitty: ['katherine', 'catherine'],
  kolya: ['nikolai'],
  larry: ['lawrence'],
  lenny: ['leonard'],
  leo: ['leonard', 'leopold'],
  les: ['leslie', 'lester'],
  libby: ['elizabeth'],
  lilly: ['lillian'],
  lily: ['lillian'],
  liz: ['elizabeth'],
  lizzie: ['elizabeth'],
  lola: ['dolores'],
  lou: ['louis', 'louise'],
  louie: ['louis'],
  lottie: ['charlotte'],
  lucy: ['lucille', 'lucia'],
  lyn: ['lynn'],
  maddie: ['madeleine', 'madison'],
  maggie: ['margaret'],
  mandy: ['amanda'],
  marc: ['mark', 'marcus'],
  margie: ['margaret'],
  marty: ['martin'],
  matt: ['matthew'],
  matty: ['matthew'],
  max: ['maxim', 'maxwell', 'maxine'],
  meg: ['margaret', 'megan'],
  mel: ['melanie', 'melissa'],
  mick: ['michael'],
  mickey: ['michael'],
  mike: ['michael'],
  mikey: ['michael'],
  millie: ['mildred', 'camille'],
  misha: ['mikhail'],
  mo: ['maureen', 'morris'],
  molly: ['mary', 'margaret'],
  mona: ['ramona'],
  nate: ['nathan', 'nathaniel'],
  nat: ['natalie', 'nathan'],
  ned: ['edward'],
  nell: ['eleanor', 'helen'],
  nellie: ['eleanor', 'helen'],
  nick: ['nicholas'],
  nicky: ['nicholas', 'nicole'],
  nikki: ['nicole'],
  nina: ['anna', 'christina'],
  norm: ['norman'],
  ollie: ['oliver', 'olivia'],
  paco: ['francisco'],
  paddy: ['patrick'],
  pam: ['pamela'],
  pat: ['patrick', 'patricia'],
  patty: ['patricia'],
  peggy: ['margaret'],
  pepe: ['jose', 'josé'],
  pete: ['peter'],
  petya: ['peter'],
  phil: ['philip'],
  pip: ['philip'],
  polly: ['mary'],
  randy: ['randall'],
  ray: ['raymond'],
  reg: ['reginald'],
  reggie: ['reginald'],
  rich: ['richard'],
  richie: ['richard'],
  rick: ['richard'],
  ricky: ['richard'],
  rob: ['robert'],
  robbie: ['robert'],
  rod: ['rodney', 'roderick'],
  ron: ['ronald'],
  ronnie: ['ronald', 'veronica'],
  rosie: ['rose'],
  russ: ['russell'],
  sal: ['salvatore', 'sally'],
  sally: ['sarah'],
  sam: ['samuel', 'samantha'],
  sammy: ['samuel', 'samantha'],
  sandy: ['sandra', 'alexander'],
  sasha: ['alexander', 'alexandra'],
  scotty: ['scott'],
  seth: ['seth'],
  sid: ['sidney'],
  steph: ['stephanie'],
  steve: ['stephen', 'steven'],
  stevie: ['stephen', 'steven'],
  stu: ['stuart'],
  sue: ['susan'],
  susie: ['susan'],
  suzy: ['susan'],
  syd: ['sidney', 'sydney'],
  tasha: ['natasha'],
  ted: ['edward', 'theodore'],
  teddy: ['edward', 'theodore'],
  terry: ['terence', 'theresa'],
  theo: ['theodore'],
  tim: ['timothy'],
  timmy: ['timothy'],
  tina: ['christina', 'martina'],
  toby: ['tobias'],
  tom: ['thomas'],
  tommy: ['thomas'],
  tony: ['anthony'],
  topher: ['christopher'],
  tori: ['victoria'],
  trish: ['patricia'],
  val: ['valerie'],
  vanya: ['ivan'],
  vic: ['victor', 'victoria'],
  vicky: ['victoria'],
  vinnie: ['vincent'],
  walt: ['walter'],
  wally: ['walter', 'wallace'],
  will: ['william'],
  willy: ['william'],
  willie: ['william'],
  zach: ['zachary'],
  zack: ['zachary']
};

const clampScore = value => {
  if (!Number.isFinite(value)) return 0;
  return Math.min(99, Math.max(0, Math.round(value)));
};

function jaroWinkler(a, b) {
  if (a === b) return 1;
  const la = a.length;
  const lb = b.length;
  if (!la || !lb) return 0;

  const matchDistance = Math.max(0, Math.floor(Math.max(la, lb) / 2) - 1);
  const aMatched = new Array(la).fill(false);
  const bMatched = new Array(lb).fill(false);
  let matches = 0;

  for (let i = 0; i < la; i++) {
    const start = Math.max(0, i - matchDistance);
    const end = Math.min(i + matchDistance + 1, lb);
    for (let j = start; j < end; j++) {
      if (bMatched[j] || a[i] !== b[j]) continue;
      aMatched[i] = true;
      bMatched[j] = true;
      matches++;
      break;
    }
  }
  if (!matches) return 0;

  let transpositions = 0;
  let k = 0;
  for (let i = 0; i < la; i++) {
    if (!aMatched[i]) continue;
    while (!bMatched[k]) k++;
    if (a[i] !== b[k]) transpositions++;
    k++;
  }

  const jaro = (matches / la + matches / lb + (matches - transpositions / 2) / matches) / 3;
  let prefix = 0;
  const maxPrefix = Math.min(4, la, lb);
  while (prefix < maxPrefix && a[prefix] === b[prefix]) prefix++;
  return jaro + prefix * 0.1 * (1 - jaro);
}

function deterministicCohortForId(personId) {
  const id = typeof personId === 'string' ? personId : '';
  if (!id) return 'neutral';
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return COHORT_KEYS[(hash >>> 0) % COHORT_KEYS.length];
}

function lookupBankScore(scores, exact, loose, groupAccents) {
  if (groupAccents) {
    const idxs = looseIndex.get(loose);
    if (!idxs) return null;
    let best = 0;
    for (const idx of idxs) {
      if (scores[idx] > best) best = scores[idx];
    }
    return best;
  }
  const idx = exactIndex.get(exact);
  return idx === undefined ? null : scores[idx];
}

function lookupTopList(top, exact, loose, groupAccents) {
  if (!Array.isArray(top) || !top.length) return null;
  let best = null;
  for (const item of top) {
    if (!item || typeof item.name !== 'string') continue;
    const matched = groupAccents
      ? looseKey(item.name) === loose
      : exactKey(item.name) === exact;
    if (matched) {
      const val = clampScore(item.score);
      if (best === null || val > best) best = val;
    }
  }
  return best;
}

function resolveForKeys(baseScores, topList, exact, loose, groupAccents) {
  const topHit = lookupTopList(topList, exact, loose, groupAccents);
  const bankHit = lookupBankScore(baseScores, exact, loose, groupAccents);
  if (topHit !== null && bankHit !== null) {
    return Math.round(Math.max(topHit, 0.7 * topHit + 0.3 * bankHit));
  }
  if (topHit !== null) return topHit;
  if (bankHit !== null) return bankHit;
  return null;
}

/**
 * Pure, synchronous, deterministic Trial-1 AI agreement prediction in [0, 99].
 * Uses SigLIP-2 precomputed priors (or community person.aiPriors / cohort fallback),
 * curated nickname inheritance (60%), and strict Jaro-Winkler >= 0.90 ONLY for keys >= 5 chars.
 */
export function predictAiAgreement({ person, guess, groupAccents = true }) {
  if (typeof guess !== 'string' || !guess.trim()) return 0;
  const exact = exactKey(guess);
  const loose = looseKey(guess);
  if (!exact && !loose) return 0;

  let baseScores = priors.cohorts.neutral;
  let topList = null;

  const portraitEntry = person?.id ? priors.portraits?.[person.id] : null;
  if (portraitEntry?.scores) {
    baseScores = portraitEntry.scores;
  } else if (person?.aiPriors) {
    const cohort = COHORT_SET.has(person.aiPriors.cohort) ? person.aiPriors.cohort : deterministicCohortForId(person.id);
    baseScores = priors.cohorts[cohort] ?? priors.cohorts.neutral;
    topList = person.aiPriors.top ?? null;
  } else {
    const cohort = deterministicCohortForId(person?.id);
    baseScores = priors.cohorts[cohort] ?? priors.cohorts.neutral;
  }

  // 1. Direct match against bank / Workers AI top predictions
  const direct = resolveForKeys(baseScores, topList, exact, loose, groupAccents);
  if (direct !== null) return clampScore(direct);

  // 2. Curated nickname / diminutive inheritance (60% of canonical score)
  const nickCandidates = NICKNAMES[loose] ?? NICKNAMES[exact];
  if (nickCandidates) {
    let bestCanon = null;
    for (const canon of nickCandidates) {
      const ce = exactKey(canon);
      const cl = looseKey(canon);
      const val = resolveForKeys(baseScores, topList, ce, cl, groupAccents);
      if (val !== null && (bestCanon === null || val > bestCanon)) bestCanon = val;
    }
    if (bestCanon !== null) return clampScore(bestCanon * 0.6);
  }

  // 3. Strict Jaro-Winkler >= 0.90 ONLY for normalized keys of length >= 5 (blocks short 2-4 letter collisions)
  const searchKey = groupAccents ? loose : exact;
  if (searchKey.length >= 5) {
    let bestSim = 0;
    let bestScore = 0;

    for (const entry of bankEntries) {
      const targetKey = groupAccents ? entry.loose : entry.exact;
      if (targetKey.length < 5) continue;
      const sim = jaroWinkler(searchKey, targetKey);
      if (sim >= 0.90) {
        const s = baseScores[entry.idx];
        if (sim > bestSim || (sim === bestSim && s > bestScore)) {
          bestSim = sim;
          bestScore = s;
        }
      }
    }

    if (Array.isArray(topList)) {
      for (const item of topList) {
        if (!item || typeof item.name !== 'string') continue;
        const targetKey = groupAccents ? looseKey(item.name) : exactKey(item.name);
        if (targetKey.length < 5) continue;
        const sim = jaroWinkler(searchKey, targetKey);
        if (sim >= 0.90) {
          const s = clampScore(item.score);
          if (sim > bestSim || (sim === bestSim && s > bestScore)) {
            bestSim = sim;
            bestScore = s;
          }
        }
      }
    }

    if (bestSim >= 0.90) return clampScore(bestScore * 0.5);
  }

  // 4. Unmatched novel / rare / ultra-short non-bank names land at 0%
  return 0;
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function parseWorkersAiJson(raw) {
  if (!raw) return null;
  let candidate = raw;
  if (typeof candidate === 'object' && candidate !== null) {
    if ('cohort' in candidate || 'top' in candidate) return validateAiPriors(candidate);
    if ('response' in candidate) candidate = candidate.response;
    else if (Array.isArray(candidate.choices) && candidate.choices[0]?.message?.content) {
      candidate = candidate.choices[0].message.content;
    }
  }
  if (typeof candidate === 'object' && candidate !== null) return validateAiPriors(candidate);
  if (typeof candidate !== 'string') return null;

  const cleaned = candidate.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  const slice = firstBrace !== -1 && lastBrace > firstBrace ? cleaned.slice(firstBrace, lastBrace + 1) : cleaned;
  try {
    return validateAiPriors(JSON.parse(slice));
  } catch {
    return null;
  }
}

function validateAiPriors(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const cohort = COHORT_SET.has(obj.cohort) ? obj.cohort : 'neutral';
  if (!Array.isArray(obj.top)) return null;

  const seen = new Set();
  const top = [];
  for (const entry of obj.top) {
    if (!entry || typeof entry.name !== 'string') continue;
    const trimmed = entry.name.trim();
    if (!trimmed || trimmed.length > 40 || !isName(trimmed)) continue;
    const key = exactKey(trimmed);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const num = Number(entry.score);
    if (!Number.isFinite(num)) continue;
    const clamped = Math.min(35, Math.max(1, Math.round(num)));
    top.push({ name: written(trimmed), score: clamped });
    if (top.length >= 15) break;
  }

  if (!top.length) return null;
  return { cohort, top };
}

async function runWithTimeout(promise, ms) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Workers AI timeout')), ms);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Computes AI name-prior metadata for a newly uploaded or uncached community portrait
 * via Cloudflare Workers AI (Mistral Small 3.1 primary, Llama 4 Scout fallback).
 * Fails safe to null on missing binding, timeout (<= 4000ms), or invalid model output.
 */
export async function ensureProfileAiPriors({ ai, imageBytes, personId }) {
  if (!ai || typeof ai.run !== 'function') return null;
  if (!(imageBytes instanceof Uint8Array) || imageBytes.length < 64) return null;

  const base64 = bytesToBase64(imageBytes);
  const prompt = [
    'Look at this portrait photo and estimate what first names strangers playing a "What\'s My Name?" game are most likely to guess for this face.',
    `Classify the portrait into exactly one cohort from: ${COHORT_KEYS.join(', ')}.`,
    'Return ONLY strict JSON with this exact shape:',
    '{"cohort":"<one cohort key>","top":[{"name":"<FirstName>","score":22},{"name":"<FirstName2>","score":16}]}',
    'Include 8 to 12 realistic single first names with integer agreement scores between 1 and 35 (no 100s, no commentary).'
  ].join(' ');

  const deadline = Date.now() + WORKERS_AI_TIMEOUT_MS;
  for (const modelId of WORKERS_AI_MODELS) {
    const remaining = deadline - Date.now();
    if (remaining <= 150) break;
    try {
      const response = await runWithTimeout(
        ai.run(modelId, {
          messages: [{
            role: 'user',
            content: [
              { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${base64}` } },
              { type: 'text', text: prompt }
            ]
          }],
          response_format: { type: 'json_object' },
          temperature: 0.2,
          max_tokens: 300
        }),
        remaining
      );
      const parsed = parseWorkersAiJson(response);
      if (parsed) return parsed;
    } catch {
      // Try secondary fallback model or fail safe to null (personId kept for tracing/interface compatibility)
      void personId;
    }
  }
  return null;
}
