// What people agree to when they send a photo. The server stores the version with each photo, so a change to either text needs a new version.
export const CONSENT = {
  version: '2026-12-26',
  photo: "This is a photo of me, I'm 18 or older, and I agree to it being shown to players who guess my first name. I can remove it anytime.",
  ai: "Also show an AI estimate until enough people have guessed (optional). This sends my photo to Cloudflare's AI service."
};
