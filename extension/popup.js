'use strict';

const $ = (id) => document.getElementById(id);

const LABELS = {
  connected: ['ok', 'connected'],
  disconnected: ['warn', 'disconnected'],
  unconfigured: ['bad', 'no token'],
  idle: ['', 'idle']
};

function paint(status) {
  const [cls, text] = LABELS[status.state] || ['', status.state];
  $('dot').className = `dot ${cls}`;
  $('state').textContent = text;

  const suffix = status.state === 'connected' && status.tabs ? ` · ${status.tabs} tab(s)` : '';
  if (suffix) $('state').textContent += suffix;
}

async function load() {
  const stored = await chrome.storage.local.get(['url', 'token']);
  $('url').value = stored.url || 'ws://127.0.0.1:47821';
  $('token').value = stored.token || '';
  refresh();
}

function refresh() {
  chrome.runtime.sendMessage({ op: 'status' }, (status) => {
    if (!chrome.runtime.lastError && status) paint(status);
  });
}

async function save() {
  await chrome.storage.local.set({
    url: $('url').value.trim() || 'ws://127.0.0.1:47821',
    token: $('token').value.trim()
  });
  $('save').textContent = 'Saved';
  setTimeout(() => { $('save').textContent = 'Save'; }, 1200);
}

$('save').addEventListener('click', save);

$('connect').addEventListener('click', async () => {
  await save();
  $('connect').textContent = 'Connecting…';
  chrome.runtime.sendMessage({ op: 'connect' }, () => {
    setTimeout(() => {
      $('connect').textContent = 'Connect';
      refresh();
    }, 600);
  });
});

setInterval(refresh, 1000);
load();
