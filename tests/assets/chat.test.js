// assets/chat.js in a DOM: a refresh leaves an unchanged region alone.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';

const script = readFileSync(new URL('../../assets/chat.js', import.meta.url), 'utf8');

const page = (region) => `<!DOCTYPE html><html><body><main>${region}</main></body></html>`;
const room = (messages) =>
  page(`<div class="chat-log" id="chat-log" data-live="chat-log" data-refresh="20"><div class="chat-log__in">
    <a class="chat-more" href="/chat/pot?before=a"><vk-icon name="arrow_up" size="14"></vk-icon>Older messages</a>
    ${messages}</div></div>`);

const FIRST = room('<vk-room-message id="m-a" author="kuba" time="14:02" datetime="2026-12-05T14:02:00Z" day="Saturday 5 December">Hello</vk-room-message>');
// The same answer again: the server prints attributes in random order.
const REORDERED = room('<vk-room-message day="Saturday 5 December" datetime="2026-12-05T14:02:00Z" id="m-a" time="14:02" author="kuba">Hello</vk-room-message>');
const LONGER = room(`<vk-room-message id="m-a" author="kuba" time="14:02" datetime="2026-12-05T14:02:00Z" day="Saturday 5 December">Hello</vk-room-message>
  <vk-room-message datetime="2026-12-05T14:03:00Z" id="m-b" time="14:03" author="devlin">Hi</vk-room-message>`);

const feed = (item) => page(`<div id="chat-feed" data-live="chat-feed" data-refresh="60"><ul class="feed">${item}</ul></div>`);
const FEED = feed('<li><vk-avatar size="sm" src="/a.png" alt="" initials="K"></vk-avatar><time class="mono feed__time" datetime="2026-12-05T14:02:00Z">14:02</time></li>');
const FEED_REORDERED = feed('<li><vk-avatar size="sm" initials="K" alt="" src="/a.png"></vk-avatar><time class="mono feed__time" datetime="2026-12-05T14:02:00Z">14:02</time></li>');

// Opens `html` with chat.js running; `refresh(answer)` is one timer tick.
function open(html) {
  const { window } = new JSDOM(html, { url: 'http://localhost/chat/pot', runScripts: 'outside-only', pretendToBeVisual: true });
  let answer;
  const ticks = [];
  window.fetch = async () => ({ ok: true, text: async () => answer });
  window.setInterval = (tick) => ticks.push(tick);
  // What the real vk-icon and vk-avatar do to their own element.
  window.eval(`
    customElements.define('vk-icon', class extends HTMLElement {
      connectedCallback() { this.setAttribute('aria-hidden', 'true'); this.style.setProperty('--size', '14px'); }
    });
    customElements.define('vk-avatar', class extends HTMLElement {
      connectedCallback() { this.setAttribute('role', 'img'); this.setAttribute('aria-label', 'K'); }
    });`);
  window.eval(script);
  return {
    document: window.document,
    refresh: async (html) => {
      answer = html;
      await Promise.all(ticks.map((tick) => tick()));
    },
  };
}

test('the same messages in another attribute order stay in place', async () => {
  const { document, refresh } = open(FIRST);
  const message = document.getElementById('m-a');
  for (const answer of [REORDERED, FIRST, REORDERED]) await refresh(answer);
  assert.equal(document.getElementById('m-a'), message);
});

test('the same feed in another attribute order stays in place', async () => {
  const { document, refresh } = open(FEED);
  const item = document.querySelector('li');
  for (const answer of [FEED_REORDERED, FEED, FEED_REORDERED]) await refresh(answer);
  assert.equal(document.querySelector('li'), item);
});

test('a new message shows, also on the first refresh', async () => {
  for (const before of [[], [REORDERED]]) {
    const { document, refresh } = open(FIRST);
    for (const answer of before) await refresh(answer);
    await refresh(LONGER);
    const message = document.getElementById('m-b');
    assert.equal(message.textContent, 'Hi');
    // In the reader's time zone, like the messages the page came with.
    const local = new Date('2026-12-05T14:03:00Z').toTimeString().slice(0, 5);
    assert.equal(message.getAttribute('time'), local);
    await refresh(LONGER);
    assert.equal(document.getElementById('m-b'), message);
  }
});
