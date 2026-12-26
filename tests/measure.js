// In-page layout and contrast audits run inside headless Chromium across 24 desktop, tablet and mobile viewports.

/** Everything wrong with the current screen geometry or legibility; an empty array means clean fit. */
export function faults() {
  const found = [], say = (bad, what) => { if (bad) found.push(what); };
  const unseen = element => { for (let at = element; at; at = at.parentElement) if (getComputedStyle(at).clipPath === 'inset(50%)') return true; return false; };
  const visible = element => element?.checkVisibility() && !unseen(element);
  const place = element => {
    const { left, top, right, bottom, width, height } = element.getBoundingClientRect();
    return { left, top, right, bottom, width, height };
  };
  const inside = (a, b, slack = 0.8) =>
    a.left >= b.left - slack && a.right <= b.right + slack && a.top >= b.top - slack && a.bottom <= b.bottom + slack;
  const round = ({ left, top, right, bottom }) => [left, top, right, bottom].map(Math.round).join(',');

  const { width: wide, height: high, pageLeft, pageTop } = visualViewport;
  const left = pageLeft - scrollX, top = pageTop - scrollY;
  const screen = { left, top, right: left + wide, bottom: top + high }, tiny = high < 226;

  const image = document.querySelector('#photo img');
  const play = document.getElementById('play');
  const topbar = document.getElementById('topbar');
  const tag = document.getElementById('tag');
  const next = document.getElementById('next');
  const skip = document.getElementById('skip');
  const tabs = document.querySelector('.tabs');

  const topLevel = [topbar, tabs, image, tag, next, skip].filter(visible);
  const name = part => part.id || (part === tabs ? 'tabs' : 'face');

  for (const part of topLevel) {
    say(!inside(place(part), screen), `${name(part)} is not on the screen (${round(place(part))} vs ${round(screen)})`);
  }

  topLevel.forEach((one, i) => topLevel.slice(i + 1).forEach(other => {
    const a = place(one), b = place(other);
    say(
      a.left < b.right - 0.8 && b.left < a.right - 0.8 && a.top < b.bottom - 0.8 && b.top < a.bottom - 0.8,
      `${name(one)} (${round(a)}) and ${name(other)} (${round(b)}) overlap`
    );
  }));

  const shape = place(image);
  say(getComputedStyle(image).objectFit !== 'cover', 'the face is out of shape');
  // After a guess the votes take some of the room on a phone.
  const least = document.getElementById('tag').dataset.mode === 'guess' ? (visible(document.getElementById('note')) ? 120 : 159.5) : 100;
  say(!tiny && shape.height < least, `the face is only ${shape.height} high`);
  say(!tiny && shape.width < 159.5, `the face is only ${shape.width} wide`);
  say(play.scrollWidth > play.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth + 1, 'it scrolls sideways');

  for (const button of document.querySelectorAll('button')) if (visible(button)) {
    const { width, height } = place(button);
    say(width < 44 || height < (button.id === 'next' ? 48 : 44), `${button.id} is only ${width} x ${height}`);
  }

  const field = document.getElementById('guess');
  if (visible(field)) {
    const size = parseFloat(getComputedStyle(field).fontSize);
    say(size < 16 || (field.scrollWidth > field.clientWidth + 1 && size > 16), `the name does not fit in the field (${size} px)`);
  }

  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const text = texts.currentNode, element = text.parentElement;
    if (!text.textContent.trim() || !visible(element)) continue;
    const range = document.createRange();
    range.selectNodeContents(text);
    const minPx = element.closest('.keycap, .tabs, .top-who, .sticker-hello, .status-chip, .foot-link, .card, .credits-line') ? 12.5 : 15;
    say(parseFloat(getComputedStyle(element).fontSize) < minPx, `"${text.textContent}" is smaller than ${minPx} px`);
    const box = element.closest('button, #tag, .sticker, .card, #end, #trouble');
    // What a panel can scroll to is only measured across.
    const words = place(range), frame = box && place(box);
    if (box && element.closest('#reveal, .end-facts')) Object.assign(frame, { top: -Infinity, bottom: Infinity });
    say(box && !inside(words, frame, box.id === 'sticker' ? 6 : 1.5), `"${text.textContent}" (${round(place(range))}) sticks out of ${box?.id || box?.className} (${box && round(place(box))})`);
  }

  return found;
}

/** Computes WCAG contrast ratios for every visible piece of text and SVG icon against its composited background. */
export function colours() {
  const numbers = colour => (colour.match(/[\d.]+/g) ?? [0, 0, 0, 1]).map(Number);
  const blend = (fg, bg) => {
    const [fr, fgC, fb, fa = 1] = fg;
    const [br, bgC, bb] = bg;
    return [fr * fa + br * (1 - fa), fgC * fa + bgC * (1 - fa), fb * fa + bb * (1 - fa), 1];
  };
  const effectiveBg = element => {
    const layers = [];
    for (let at = element; at; at = at.parentElement) {
      const parsed = numbers(getComputedStyle(at).backgroundColor);
      const alpha = parsed[3] ?? 1;
      if (alpha > 0) {
        layers.push(parsed);
        if (alpha === 1) break;
      }
    }
    let rgb = [255, 255, 255, 1];
    for (const layer of layers.reverse()) rgb = blend(layer, rgb);
    return rgb;
  };
  const luminance = ([r, g, b]) => {
    const [rl, gl, bl] = [r, g, b].map(v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * rl + 0.7152 * gl + 0.0722 * bl;
  };

  const visible = [...document.querySelectorAll('html, body, body *')].filter(
    element => element.checkVisibility() && !element.closest('.unseen') && !element.classList.contains('keycap')
  );
  const contrast = {};
  for (const element of visible) {
    const style = getComputedStyle(element);
    const hasText = [...element.childNodes].some(node => node.nodeType === 3 && node.textContent.trim());
    if (hasText || element.id === 'guess' || element.tagName === 'path') {
      const bg = effectiveBg(element);
      const fgRaw = numbers(element.tagName === 'path' ? style.stroke : style.color);
      const fg = (fgRaw[3] ?? 1) < 1 ? blend(fgRaw, bg) : fgRaw;
      const [a, b] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
      const key = element.textContent.trim() || element.id || 'arrow';
      contrast[key] = Math.round((a + 0.05) / (b + 0.05) * 10) / 10;
    }
  }
  return { contrast };
}
