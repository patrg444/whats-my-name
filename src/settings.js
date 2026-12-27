// Everything that can be configured via environment variables.
export function readSettings(env = {}) {
  const pick = (name, ...choices) => {
    const value = env[name] || choices[0];
    if (!choices.includes(value)) throw new Error(`${name} has to be ${choices.join(' or ')}.`);
    return value;
  };
  const minVotes = env.MIN_VOTES || '1';
  if (!/^[1-9]\d{0,5}$/.test(minVotes)) throw new Error('MIN_VOTES has to be a whole number, 1 or more.');
  return {
    minVotes: Number(minVotes),
    groupAccents: pick('GROUP_ACCENTS', 'yes', 'no') === 'yes',
    guessesBy: pick('GUESSES_BY', 'player', 'owner', 'ai', 'test'),
    people: pick('PEOPLE', 'made-up', 'live', 'none'),
    stripeSingleUrl: env.STRIPE_SINGLE_LINK || 'https://buy.stripe.com/28EdR8frs5J21Dx9uF2881X',
    stripeMonthlyUrl: env.STRIPE_MONTHLY_LINK || 'https://buy.stripe.com/6oU6oGfrs6N62HBdKV2881Y',
    // Stripe's customer portal, where a monthly pass is cancelled. The pass is not sold without it.
    stripePortalUrl: /^https:\/\//.test(env.STRIPE_PORTAL_LINK ?? '') ? env.STRIPE_PORTAL_LINK : '',
    stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET || '',
    // Opens /review.html, where submitted photos are approved. Without one that is hard to guess, no photos are taken at all.
    reviewKey: (env.REVIEW_KEY ?? '').length >= 20 ? env.REVIEW_KEY : '',
    reviewWebhookUrl: /^https?:\/\//.test(env.REVIEW_WEBHOOK_URL ?? '') ? env.REVIEW_WEBHOOK_URL : '',
    reviewEmailFrom: /^[^\s@<>\r\n]+@[^\s@<>\r\n]+\.[^\s@<>\r\n]+$/.test(env.REVIEW_EMAIL_FROM ?? '') ? env.REVIEW_EMAIL_FROM : 'alerts@namemyface.com',
    reviewEmailTo: /^[^\s@<>\r\n]+@[^\s@<>\r\n]+\.[^\s@<>\r\n]+$/.test(env.REVIEW_EMAIL_TO ?? '') ? env.REVIEW_EMAIL_TO : ''
  };
}
