// Server-only uncalibrated AI heuristic estimate engine for Trial 1 (before minVotes human votes exist).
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

// One model, tried twice at most. Its licence (Apache 2.0) asks nothing of a site that uses it.
export const WORKERS_AI_MODELS = ['@cf/mistralai/mistral-small-3.1-24b-instruct'];

// The call runs after a photo was approved, and no request waits for it.
const WORKERS_AI_TIMEOUT_MS = 20_000;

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
export const NICKNAMES = {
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

function lookupBankScore(scores, exact, loose, groupAccents) {
  if (groupAccents) {
    const idxs = looseIndex.get(loose);
    if (!idxs) return null;
    let best = null;
    for (const idx of idxs) {
      const val = Number(scores[idx]);
      if (Number.isFinite(val) && (best === null || val > best)) best = val;
    }
    return best;
  }
  const idx = exactIndex.get(exact);
  if (idx === undefined) return null;
  const val = Number(scores[idx]);
  return Number.isFinite(val) ? val : null;
}

function normalizeTopList(rawTop) {
  if (!Array.isArray(rawTop) || !rawTop.length) return [];
  const entries = [];
  for (const item of rawTop) {
    if (!item || typeof item.name !== 'string') continue;
    const trimmed = item.name.trim();
    if (!trimmed || !isName(trimmed)) continue;
    const exact = exactKey(trimmed);
    const loose = looseKey(trimmed);
    if (!exact || !loose) continue;
    const hasNumericScore =
      typeof item.score === 'number' ||
      (typeof item.score === 'string' && item.score.trim() !== '');
    if (!hasNumericScore) continue;
    const numeric = Number(item.score);
    if (!Number.isFinite(numeric)) continue;
    entries.push({ exact, loose, score: clampScore(numeric) });
  }
  return entries;
}

function lookupTopList(topList, exact, loose, groupAccents) {
  if (!Array.isArray(topList) || !topList.length) return null;
  let best = null;
  for (const item of topList) {
    const matched = groupAccents ? item.loose === loose : item.exact === exact;
    if (matched && (best === null || item.score > best)) best = item.score;
  }
  return best;
}

/**
 * Pure, synchronous, deterministic Trial-1 uncalibrated AI heuristic assessment.
 * Distinguishes offline portrait priors, Workers AI community priors, and unavailable inference
 * (returning score: null without falling back to static cohort tables or deterministic ID hashes).
 */
export function assessAiAgreement({ person, guess, groupAccents = true }) {
  const portraitScores = person?.id ? priors.portraits?.[person.id]?.scores : null;
  const hasOfflinePortrait = Array.isArray(portraitScores) && portraitScores.length > 0;
  const topList = hasOfflinePortrait ? [] : normalizeTopList(person?.aiPriors?.top);
  const hasWorkersAi = !hasOfflinePortrait && topList.length > 0;

  if (!hasOfflinePortrait && !hasWorkersAi) {
    return { score: null, source: 'unavailable', calibrated: false, origin: null };
  }

  const origin = hasOfflinePortrait ? 'offline_portrait' : 'workers_ai';

  if (typeof guess !== 'string' || !guess.trim()) {
    return { score: 0, source: 'ai_estimate', calibrated: false, origin };
  }
  const exact = exactKey(guess);
  const loose = looseKey(guess);
  if (!exact && !loose) {
    return { score: 0, source: 'ai_estimate', calibrated: false, origin };
  }

  // 1. Direct match against offline portrait scores or Workers AI top predictions
  const direct = hasOfflinePortrait
    ? lookupBankScore(portraitScores, exact, loose, groupAccents)
    : lookupTopList(topList, exact, loose, groupAccents);
  if (direct !== null) {
    return { score: clampScore(direct), source: 'ai_estimate', calibrated: false, origin };
  }

  // 2. Curated nickname / diminutive inheritance (60% of canonical score)
  const nickCandidates = NICKNAMES[loose] ?? NICKNAMES[exact];
  if (nickCandidates) {
    let bestCanon = null;
    for (const canon of nickCandidates) {
      const ce = exactKey(canon);
      const cl = looseKey(canon);
      const val = hasOfflinePortrait
        ? lookupBankScore(portraitScores, ce, cl, groupAccents)
        : lookupTopList(topList, ce, cl, groupAccents);
      if (val !== null && (bestCanon === null || val > bestCanon)) bestCanon = val;
    }
    if (bestCanon !== null) {
      return { score: clampScore(bestCanon * 0.6), source: 'ai_estimate', calibrated: false, origin };
    }
  }

  // 3. Strict Jaro-Winkler >= 0.90 ONLY for normalized keys of length >= 5 (blocks short 2-4 letter collisions)
  const searchKey = groupAccents ? loose : exact;
  if (searchKey.length >= 5) {
    let bestSim = 0;
    let bestScore = 0;

    if (hasOfflinePortrait) {
      for (const entry of bankEntries) {
        const targetKey = groupAccents ? entry.loose : entry.exact;
        if (targetKey.length < 5) continue;
        const sim = jaroWinkler(searchKey, targetKey);
        if (sim >= 0.90) {
          const s = Number(portraitScores[entry.idx]);
          if (Number.isFinite(s) && (sim > bestSim || (sim === bestSim && s > bestScore))) {
            bestSim = sim;
            bestScore = s;
          }
        }
      }
    } else {
      for (const item of topList) {
        const targetKey = groupAccents ? item.loose : item.exact;
        if (targetKey.length < 5) continue;
        const sim = jaroWinkler(searchKey, targetKey);
        if (sim >= 0.90) {
          const s = item.score;
          if (sim > bestSim || (sim === bestSim && s > bestScore)) {
            bestSim = sim;
            bestScore = s;
          }
        }
      }
    }

    if (bestSim >= 0.90) {
      return { score: clampScore(bestScore * 0.5), source: 'ai_estimate', calibrated: false, origin };
    }
  }

  // 4. Unmatched novel / rare / ultra-short non-bank names land at 0%
  return { score: 0, source: 'ai_estimate', calibrated: false, origin };
}

/**
 * Pure, synchronous, deterministic Trial-1 uncalibrated AI heuristic score in [0, 99],
 * or null when portrait-specific AI priors are unavailable.
 */
export function predictAiAgreement({ person, guess, groupAccents = true }) {
  return assessAiAgreement({ person, guess, groupAccents }).score;
}

/**
 * Returns the top `limit` AI-estimated name guesses (strictly score > 0, deduplicated by looseKey/exactKey).
 */
export function topAiGuesses({ person, groupAccents = true, limit = 5 }) {
  if (!Number.isInteger(limit) || limit <= 0) return [];
  const portraitScores = person?.id ? priors.portraits?.[person.id]?.scores : null;
  const hasOfflinePortrait = Array.isArray(portraitScores) && portraitScores.length > 0;
  const byKey = new Map();

  const consider = (rawName, rawScore) => {
    if (typeof rawName !== 'string') return;
    const trimmed = rawName.trim();
    if (!trimmed || !isName(trimmed)) return;
    const hasNumeric =
      typeof rawScore === 'number' ||
      (typeof rawScore === 'string' && rawScore.trim() !== '');
    if (!hasNumeric) return;
    const numeric = Number(rawScore);
    if (!Number.isFinite(numeric) || numeric <= 0) return;

    const name = written(trimmed);
    const key = groupAccents ? looseKey(name) : exactKey(name);
    if (!key) return;
    const prev = byKey.get(key);
    if (!prev || numeric > prev.score || (numeric === prev.score && name.localeCompare(prev.name) < 0)) {
      byKey.set(key, { name, score: numeric });
    }
  };

  if (hasOfflinePortrait) {
    const len = Math.min(priors.names.length, portraitScores.length);
    for (let i = 0; i < len; i++) {
      consider(priors.names[i], portraitScores[i]);
    }
  } else if (Array.isArray(person?.aiPriors?.top)) {
    for (const item of person.aiPriors.top) {
      if (item) consider(item.name, item.score);
    }
  }

  return [...byKey.values()]
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map(entry => ({
      name: entry.name,
      percent: entry.score >= 100 ? 100 : Math.min(99, Math.max(1, Math.round(entry.score))),
      count: null
    }));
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
    const hasNumericScore =
      typeof entry.score === 'number' ||
      (typeof entry.score === 'string' && entry.score.trim() !== '');
    if (!hasNumericScore) continue;
    const num = Number(entry.score);
    if (!Number.isFinite(num)) continue;
    seen.add(key);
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
 * Asks the name model which first names strangers would guess for a submitted photo, via Cloudflare Workers AI.
 * It gets the cropped photo and whose names to give, women's for 'f' and men's for 'm', which is what the photo's owner
 * answered. It never gets a name, an id or a key, and nothing about the request is logged. Gives the names with the
 * share of strangers the model expects for each, or null when there is no model, no answer in time, or no usable one.
 */
export async function ensureProfileAiPriors({ ai, imageBytes, gender }) {
  if (!ai || typeof ai.run !== 'function') return null;
  if (!(imageBytes instanceof Uint8Array) || imageBytes.length < 64) return null;
  if (gender !== 'f' && gender !== 'm') return null;

  const [who, she, her, whose] = gender === 'f' ? ['a woman', 'she', 'her', "women's names"] : ['a man', 'he', 'him', "men's names"];
  const base64 = bytesToBase64(imageBytes);
  // The age only makes the model look at the face before it picks names. It is never kept.
  const prompt = [
    `This is a portrait of ${who}. Look closely and first judge how old ${she} looks.`,
    `Then list the first names that strangers would be most likely to guess for ${her}.`,
    `Choose only ${whose}, and ones that were common for people born when ${she} was born, not the baby names of today.`,
    'Return ONLY strict JSON: {"age":<number>,"top":[{"name":"<FirstName>","score":<number>}]} with 8 to 12 single first names.',
    'Each score is the percentage of strangers you expect to guess that name: whole numbers between 1 and 35 that add up to at most 100.'
  ].join(' ');

  for (const modelId of WORKERS_AI_MODELS) {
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
        WORKERS_AI_TIMEOUT_MS
      );
      const top = parseWorkersAiJson(response)?.top;
      if (!top) continue;
      // Shares of the same players can't add up to more than all of them: scaled down, rounded down, and a name that falls below 1 is left out.
      const total = top.reduce((sum, { score }) => sum + score, 0), shrink = total > 100 ? 100 / total : 1;
      return { top: top.map(({ name, score }) => ({ name, score: Math.floor(score * shrink) })).filter(({ score }) => score >= 1) };
    } catch {
      // No answer, no estimate from the photo.
    }
  }
  return null;
}
