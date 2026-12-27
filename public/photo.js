// What the pages about submitted photos share: the owner's dashboard, the results page and the review page.

/** The words and the colour for each stage a photo can be in. */
export const STAGES = {
  active: { label: '● Live in rotation', tone: 'right' },
  review: { label: 'Friend link live · Public review', tone: 'agree' },
  pending: { label: 'Awaiting Stripe checkout', tone: 'agree' },
  paused: { label: 'Paused', tone: 'skip' },
  quarantined: { label: 'Paused for review', tone: 'skip' }
};

/** Loads a photo with its owner's key or the review key, because nobody else can open one that isn't live. */
export async function showPhoto(image, address, key) {
  const response = await fetch(address, { headers: { Authorization: `Bearer ${key}` } }).catch(() => null);
  if (!response?.ok) return;
  image.addEventListener('load', () => URL.revokeObjectURL(image.src), { once: true });
  image.src = URL.createObjectURL(await response.blob());
}

export const dayOf = time => new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });

/** Tells an owner why a photo of theirs is gone. */
export const whyGone = ({ at, reason, wasLive, replacement }) =>
  `${wasLive ? 'Your photo was taken down' : "Your photo wasn't approved"} because ${reason}. We deleted it on ${dayOf(at)}.${replacement ? ' You can send another one without paying again.' : ''}`;
