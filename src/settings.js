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
    // Where people can support the site, for example its Buy Me a Coffee page. Without one there is no button for it.
    supportUrl: /^https:\/\//.test(env.SUPPORT_LINK ?? '') ? env.SUPPORT_LINK : '',
    stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET || '',
    // Opens /review.html, where submitted photos are approved. Without one that is hard to guess, no photos are taken at all.
    reviewKey: (env.REVIEW_KEY ?? '').length >= 20 ? env.REVIEW_KEY : '',
    reviewWebhookUrl: /^https?:\/\//.test(env.REVIEW_WEBHOOK_URL ?? '') ? env.REVIEW_WEBHOOK_URL : '',
    reviewEmailFrom: /^[^\s@<>\r\n]+@[^\s@<>\r\n]+\.[^\s@<>\r\n]+$/.test(env.REVIEW_EMAIL_FROM ?? '') ? env.REVIEW_EMAIL_FROM : 'alerts@namemyface.com',
    reviewEmailTo: /^[^\s@<>\r\n]+@[^\s@<>\r\n]+\.[^\s@<>\r\n]+$/.test(env.REVIEW_EMAIL_TO ?? '') ? env.REVIEW_EMAIL_TO : ''
  };
}
