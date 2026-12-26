// Keeps the app inside the part of the window that can be seen, also while an on-screen keyboard is open.
export const touch = matchMedia('(pointer: coarse)');

/** Follows the visible part of the window, and calls back after every change. */
export function followScreen(changed = () => {}) {
  const fill = () => {
    const { height, offsetTop, scale } = visualViewport;
    if (scale > 1.01) return;                              // somebody is zooming in
    document.documentElement.style.setProperty('--h', `${height}px`);
    document.documentElement.style.setProperty('--y', `${offsetTop}px`);
    document.body.classList.toggle('typing', touch.matches && height < screen.height * 0.6);
    changed();
  };
  visualViewport.addEventListener('resize', fill);
  visualViewport.addEventListener('scroll', fill);
  fill();
}

/** Copies a text, also where the browser has no clipboard for pages. Gives back whether it worked. */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch { /* the older way below */ }
  const helper = document.createElement('textarea');
  helper.value = text;
  helper.className = 'unseen';
  helper.setAttribute('readonly', '');
  document.body.append(helper);
  helper.select();
  let done = false;
  try { done = document.execCommand('copy'); } catch { /* not allowed */ }
  helper.remove();
  return done;
}
