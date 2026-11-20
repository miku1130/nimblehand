'use strict';

const $ = (id) => document.getElementById(id);

const LABELS = {
  connected: ['ok', 'connected'],
  disconnected: ['warn', 'disconnected'],
  unconfigured: ['warn', 'waiting for daemon'],
  idle: ['', 'idle']
};

const NOTES = {
  connected: 'Ready. An agent can now drive the tabs in this browser.',
  disconnected: 'Daemon not reachable. It starts on the first nimblehand command — run that, and this reconnects on its own.',
  unconfigured: 'Daemon not running yet. Run any nimblehand command to start it; pairing then completes automatically.',
  idle: 'Starting…'
};

function paint(status) {
  const [cls, text] = LABELS[status.state] || ['', status.state];
  $('dot').className = `dot ${cls}`;
  $('state').textContent = text +
    (status.state === 'connected' && status.tabs ? ` · ${status.tabs} tab(s)` : '');
  $('note').textContent = NOTES[status.state] || NOTES.idle;
}

async function load() {
  const stored = await chrome.storage.local.get(['url', 'token']);
  $('url').value = stored.url || '';
  $('token').value = stored.token || '';
  refresh();
}

function refresh() {
  chrome.runtime.sendMessage({ op: 'status' }, (status) => {
    if (!chrome.runtime.lastError && status) paint(status);
  });
}

function flash(text) {
  $('reconnect').textContent = text;
  setTimeout(() => { $('reconnect').textContent = 'Reconnect'; }, 1400);
}

$('reconnect').addEventListener('click', () => {
  flash('Connecting…');
  chrome.runtime.sendMessage({ op: 'reconnect' }, () => setTimeout(refresh, 700));
});

$('save').addEventListener('click', async () => {
  const token = $('token').value.trim();
  const url = $('url').value.trim();
  if (!token) {
    flash('Token required');
    return;
  }
  await chrome.storage.local.set({ url, token });
  chrome.runtime.sendMessage({ op: 'reconnect' }, () => setTimeout(refresh, 700));
});

setInterval(refresh, 1000);
load();
