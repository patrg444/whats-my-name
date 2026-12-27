// A small remote control for a headless Chrome. It talks over two pipes, so nothing has to be installed and no port is opened.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const ENTER = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }, TAB = { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 };

export async function openChrome() {
  const folder = mkdtempSync(join(tmpdir(), 'chrome-'));
  // tools/run.sh has already shut everything in, and Chrome's own walls cannot go up inside those.
  const chrome = spawn(process.env.CHROME, ['--headless', '--no-sandbox', '--remote-debugging-pipe', `--user-data-dir=${folder}`, '--no-first-run', '--hide-scrollbars', '--disable-background-networking', '--disable-component-update'],
    { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  const waiting = new Map(), listeners = new Map();
  let count = 0, unread = '', log = '';
  chrome.stderr.on('data', text => { log += text; });
  chrome.once('exit', () => { for (const { no } of waiting.values()) no(new Error(`Chrome stopped. ${log.slice(-600)}`)); waiting.clear(); });
  chrome.stdio[4].setEncoding('utf8').on('data', text => {
    const messages = (unread + text).split('\0');
    unread = messages.pop();
    for (const { id, sessionId, method, params, result, error } of messages.map(message => JSON.parse(message))) {
      if (!id) { listeners.get(sessionId)?.(method, params); continue; }
      const { yes, no, asked } = waiting.get(id);
      waiting.delete(id);
      if (error) no(new Error(`${asked}: ${error.message}`)); else yes(result);
    }
  });
  const ask = (method, params = {}, sessionId) => new Promise((yes, no) => {
    waiting.set(++count, { yes, no, asked: method });
    chrome.stdio[3].write(`${JSON.stringify({ id: count, method, params, sessionId })}\0`);
  });

  return {
    async open(url, look = {}) {
      const { browserContextId } = await ask('Target.createBrowserContext');
      const { targetId } = await ask('Target.createTarget', { url: 'about:blank', browserContextId });
      const { sessionId } = await ask('Target.attachToTarget', { targetId, flatten: true });
      const page = remote((method, params) => ask(method, params, sessionId), listener => listeners.set(sessionId, listener));
      await page.ask('Emulation.setFocusEmulationEnabled', { enabled: true });  // so that several pages can be tested at once
      await page.look({ width: 1280, height: 800, touch: false, dark: false, forced: false, ...look });
      page.close = () => ask('Target.disposeBrowserContext', { browserContextId });
      await page.go(url);
      return page;
    },
    async close() {
      const gone = new Promise(done => chrome.once('exit', done));
      chrome.kill('SIGKILL');
      await gone;
      rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  };
}

function remote(ask, listen) {
  const sent = [], errors = [];                            // every request the page made, and everything that went wrong in it
  let now = {}, root;
  listen((method, params) => {
    if (method === 'Network.requestWillBeSent') sent.push({ method: params.request.method, path: new URL(params.request.url).pathname, body: params.request.postData });
    if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
    if (method === 'Log.entryAdded' && params.entry.level === 'error') errors.push(`${params.entry.text} ${params.entry.url ?? ''}`);
  });

  async function run(script, ...values) {
    const { result, exceptionDetails } = await ask('Runtime.evaluate', { expression: `(${script})(...${JSON.stringify(values)})`, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }
  async function until(script, ...values) {
    for (const last = Date.now() + 5_000; ; await wait(10)) {
      const value = await run(script, ...values);
      if (value) return value;
      if (Date.now() > last) throw new Error(`Still waiting after 5 seconds for ${script} ${JSON.stringify(values)}. On screen: ${await run(() => document.body.innerText)}`);
    }
  }
  /** Where to press to hit something. Something hidden or covered cannot be pressed, here or by a person. */
  async function middle(selector) {
    const [x, y, hit] = await run(css => {
      const element = document.querySelector(css), box = element.getBoundingClientRect(), x = box.x + box.width / 2, y = box.y + box.height / 2;
      return [x, y, element.contains(document.elementFromPoint(x, y))];
    }, selector);
    if (!hit) throw new Error(`${selector} cannot be pressed`);
    return { x, y };
  }
  const key = (type, which, more = {}) => ask('Input.dispatchKeyEvent', { type, ...which, ...(type === 'keyDown' && which === ENTER && { text: '\r' }), ...more });

  const page = {
    sent, errors, ask, run, until, wait,
    async look(change) {
      now = { ...now, ...change };
      const { width, height, touch, dark, forced, calm } = now;
      await ask('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: touch ? 2 : 1, mobile: touch });
      await ask('Emulation.setTouchEmulationEnabled', { enabled: touch, maxTouchPoints: touch ? 5 : 1 });
      await ask('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }, { name: 'forced-colors', value: forced ? 'active' : 'none' }, { name: 'prefers-reduced-motion', value: calm ? 'reduce' : 'no-preference' }] });
      // A page of the site follows its window in the next moment. Nothing is pressed or measured before that.
      await until((wide, high) => {
        const height = document.documentElement.style.getPropertyValue('--h');
        return !height || (innerWidth === wide && Math.abs(parseFloat(height) - high) < 1.5);
      }, width, height);
    },
    async go(url) {
      await Promise.all(['Page', 'Runtime', 'Network', 'Log'].map(part => ask(`${part}.enable`)));
      const { errorText } = await ask('Page.navigate', { url });
      if (errorText) throw new Error(errorText);
      // The upload page shows itself once it knows whether its visitor has photos. Nobody can read or press anything before that.
      await until(() => document.readyState === 'complete' && !document.body?.classList.contains('loading'));
    },
    type: text => ask('Input.insertText', { text }),
    async enter({ held = 0 } = {}) {
      await key('keyDown', ENTER);
      for (let i = 0; i < held; i++) await key('keyDown', ENTER, { autoRepeat: true });
      await key('keyUp', ENTER);
    },
    async tab() { await key('keyDown', TAB); await key('keyUp', TAB); },
    async click(selector, { times = 1, apart = 0 } = {}) {
      const at = await middle(selector);
      await ask('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
      for (let clickCount = 1; clickCount <= times; clickCount++) {
        for (const type of ['mousePressed', 'mouseReleased']) await ask('Input.dispatchMouseEvent', { type, ...at, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount });
        await wait(apart);
      }
    },
    async tap(selector) {
      const at = await middle(selector);
      await ask('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
      await ask('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    },
    async picture(file) { writeFileSync(file, Buffer.from((await ask('Page.captureScreenshot', { format: 'png' })).data, 'base64')); },
    /** Makes requests to these addresses fail. With none, everything works again. */
    cut: (...urls) => ask('Network.setBlockedURLs', { urls }),
    /** Shows an element as if a finger were on it. */
    async hold(selector, held = true) {
      if (!root) {
        await ask('DOM.enable');
        await ask('CSS.enable');
        ({ root } = await ask('DOM.getDocument'));
      }
      const { nodeId } = await ask('DOM.querySelector', { nodeId: root.nodeId, selector });
      await ask('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: held ? ['active'] : [] });
    },
    /** Makes every request take this much longer. */
    slow: latency => ask('Network.emulateNetworkConditions', { offline: false, latency, downloadThroughput: -1, uploadThroughput: -1 }),
    /** The words a person can see, piece by piece. */
    words: () => run(() => {
      const pieces = [], texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) {
        const { parentElement, textContent } = texts.currentNode;
        if (textContent.trim() && parentElement.checkVisibility() && !parentElement.closest('.unseen')) pieces.push(textContent.trim());
      }
      return pieces;
    }),
    /** What a screen reader is told about every control and picture: its kind, its name and its description. */
    async spoken() {
      const { nodes } = await ask('Accessibility.getFullAXTree');
      return nodes.filter(({ ignored, role }) => !ignored && ['button', 'textbox', 'image', 'img', 'heading'].includes(role?.value))
        .map(({ role, name, description }) => [role.value, name?.value ?? '', description?.value ?? ''].filter(Boolean).join(' | '));
    },
    /** Which part of the page is up. */
    screen: () => run(() => ['play', 'end', 'trouble'].find(id => document.getElementById(id).checkVisibility())),
    focused: () => run(() => document.activeElement.id || document.activeElement.tagName)
  };
  return page;
}
