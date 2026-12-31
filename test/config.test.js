import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_CONFIG, ICONS_BASE, mergeConfig, loadConfig, ensureConfigFile, updateConfig, rpcHome, configPath } from '../src/config.js';

function tempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openchamber-rpc-cfg-'));
  return { env: { ...process.env, OPENCHAMBER_RPC_HOME: dir }, dir };
}

test('mergeConfig merges both icon brands key by key and keeps unknown keys', () => {
  const merged = mergeConfig({
    private: true,
    unknownKey: 1,
    images: { openchamber: { idle: 'https://me/idle.png' }, opencode: { working: 'https://me/w.gif' } },
  });
  assert.equal(merged.private, true);
  assert.equal(merged.images.openchamber.idle, 'https://me/idle.png');
  assert.equal(merged.images.openchamber.thinking, DEFAULT_CONFIG.images.openchamber.thinking);
  assert.equal(merged.images.opencode.working, 'https://me/w.gif');
  assert.equal(merged.images.opencode.idle, DEFAULT_CONFIG.images.opencode.idle);
  assert.equal(merged.appName, 'auto');
  assert.equal(merged.clientId, DEFAULT_CONFIG.clientId);
  assert.equal(mergeConfig({ clientId: '' }).clientId, '1587975464658673707');
  assert.equal(mergeConfig({ clientId: '  ' }).clientId, '1587975464658673707');
  assert.equal(mergeConfig({ clientId: '999' }).clientId, '999');
  assert.equal(merged.unknownKey, 1);
  assert.deepEqual(mergeConfig({ buttons: [] }).buttons, []);
  assert.deepEqual(mergeConfig({ buttons: 'nope' }).buttons, DEFAULT_CONFIG.buttons);
  assert.equal(mergeConfig({ images: { openchamber: 'oops' } }).images.openchamber.idle, DEFAULT_CONFIG.images.openchamber.idle);
  assert.equal(rpcHome({ OPENCHAMBER_RPC_HOME: '/x/y' }), '/x/y');
  assert.ok(rpcHome({}).endsWith('.openchamber-rpc'));
});

test('default icons: six distinct URLs on the openchamber-rpc repo, clientId is the OpenChamber app', () => {
  assert.equal(DEFAULT_CONFIG.clientId, '1587975464658673707');
  const urls = [
    ...Object.values(DEFAULT_CONFIG.images.openchamber),
    ...Object.values(DEFAULT_CONFIG.images.opencode),
  ];
  assert.equal(urls.length, 6);
  assert.equal(new Set(urls).size, 6);
  for (const u of urls) assert.ok(u.startsWith(ICONS_BASE + '/'), u);
  assert.ok(ICONS_BASE.includes('Doozyed/openchamber-rpc'));
  for (const u of Object.values(DEFAULT_CONFIG.images.openchamber)) assert.ok(u.includes('/openchamber-'));
  for (const u of Object.values(DEFAULT_CONFIG.images.opencode)) assert.ok(u.includes('/opencode-'));
});

test('ensureConfigFile + loadConfig round-trip', () => {
  const { env, dir } = tempEnv();
  try {
    assert.equal(loadConfig(env).exists, false);
    assert.equal(loadConfig(env).config.appName, 'auto');
    const first = ensureConfigFile(env);
    assert.equal(first.created, true);
    assert.equal(first.path, path.join(dir, 'config.json'));
    assert.equal(ensureConfigFile(env).created, false);
    const loaded = loadConfig(env);
    assert.equal(loaded.exists, true);
    assert.equal(loaded.error, null);
    assert.equal(loaded.config.images.opencode.working, DEFAULT_CONFIG.images.opencode.working);
    assert.equal(loaded.config.clientId, '1587975464658673707');

    const next = updateConfig({ private: true }, env);
    assert.equal(next.private, true);
    assert.equal(loadConfig(env).config.private, true);
    assert.equal(loadConfig(env).config.appName, 'auto');
    assert.equal(loadConfig(env).config.images.openchamber.idle, DEFAULT_CONFIG.images.openchamber.idle);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a broken config file falls back to defaults and reports the error', () => {
  const { env, dir } = tempEnv();
  try {
    fs.writeFileSync(configPath(env), '{ not json');
    const res = loadConfig(env);
    assert.equal(res.exists, true);
    assert.ok(res.error);
    assert.equal(res.config.appName, 'auto');
    assert.equal(configPath(env), path.join(dir, 'config.json'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
