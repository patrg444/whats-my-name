// Zero-dependency Stripe webhook signature verification using Web Standard SubtleCrypto (works in Node 22+ and Cloudflare Workers).

const MAX_WEBHOOK_AGE_SECONDS = 300;
const encoder = new TextEncoder();

function hexToBytes(hex) {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function timingSafeEqualBytes(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** Whether two secrets are the same, without its timing telling how much of a wrong one was right. */
export const sameSecret = (a, b) => timingSafeEqualBytes(encoder.encode(a), encoder.encode(b));

export async function computeStripeHmacHex(secret, timestamp, rawBody) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(`${timestamp}.${rawBody}`)));
  return [...mac].map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function verifyStripeWebhook({ rawBody, signatureHeader, secret, nowSeconds = Math.floor(Date.now() / 1000) }) {
  if (!secret || typeof signatureHeader !== 'string' || typeof rawBody !== 'string') return null;
  let timestamp = null;
  const signatures = [];
  for (const part of signatureHeader.split(',')) {
    const [k, v] = part.trim().split('=');
    if (k === 't' && /^\d+$/.test(v)) timestamp = Number(v);
    if (k === 'v1' && v) signatures.push(v);
  }
  if (!timestamp || !signatures.length) return null;
  if (Math.abs(nowSeconds - timestamp) > MAX_WEBHOOK_AGE_SECONDS) return null;

  const expectedHex = await computeStripeHmacHex(secret, timestamp, rawBody);
  const expectedBytes = hexToBytes(expectedHex);
  const valid = signatures.some(sig => timingSafeEqualBytes(hexToBytes(sig), expectedBytes));
  if (!valid) return null;

  try {
    return JSON.parse(rawBody);
  } catch {
    return null;
  }
}
