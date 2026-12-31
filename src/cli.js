// openchamber-rpc command line: setup / start / stop / restart / status / preview /
// private / client / doctor / uninstall. No dependencies.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { loadConfig, ensureConfigFile, updateConfig, configPath, rpcHome } from './config.js';
import { buildActivity, sanitizeActivity, prettyModel } from './presence.js';
import { dbPath, currentSession } from './opencode.js';
import { candidatePaths } from './discord-ipc.js';
import {
  installAutostart, removeAutostart, autostartInstalled, startDaemon, stopDaemon, daemonRunning, VERSION,
  IS_NPX, promoteNpxToGlobal,
} from './install.js';

const HELP = `openchamber-rpc ${VERSION} — Discord Rich Presence for OpenChamber and OpenCode

Usage: openchamber-rpc <command>

  setup            Install (globally when run via npx), write config, add autostart,
                   start the daemon
  start            Start the daemon
  stop             Stop the daemon and clear the Discord card
  restart          Stop, then start
  status           Show daemon, Discord and live session state
  preview          Print the card that would be sent right now
  private [on|off] Hide project names on the card
  client [id]      Show or set the Discord application id used for the card
  doctor           Check everything the daemon needs
  uninstall        Stop the daemon and remove autostart (--purge deletes config/logs too)
  version          Print the version
  help             Show this help
`;

const ok = (s) => `[ok]   ${s}`;
const warn = (s) => `[warn] ${s}`;
const fail = (s) => `[fail] ${s}`;

function statePath() { return path.join(rpcHome(), 'state.json'); }

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

function probeDiscord(timeoutMs = 400) {
  return Promise.all(candidatePaths().map((p) => new Promise((resolve) => {
    const s = net.createConnection(p);
    const t = setTimeout(() => { s.destroy(); resolve(false); }, timeoutMs);
    s.once('connect', () => { clearTimeout(t); s.destroy(); resolve(true); });
    s.once('error', () => { clearTimeout(t); resolve(false); });
  }))).then((r) => r.some(Boolean));
}

// --- commands ---------------------------------------------------------------

async function cmdSetup(args) {
  const noAutostart = args.includes('--no-autostart');
  // Under `npx` the code we're running from lives in npm's evictable cache —
  // promote to a real global install first so autostart survives.
  if (IS_NPX) {
    const promo = promoteNpxToGlobal();
    if (!promo.ok) {
      console.log(fail(`could not install globally${promo.error ? ` (${promo.error})` : ''}`));
      console.log('       run this once, then you are set: npm install -g openchamber-rpc && openchamber-rpc setup');
      process.exitCode = 1;
      return;
    }
    console.log(`installed  openchamber-rpc@${VERSION} (npm global)${promo.installed ? '' : ' — already present'}`);
  }
  const cfgFile = ensureConfigFile();
  console.log(`config     ${cfgFile.path}${cfgFile.created ? ' (created)' : ''}`);
  const db = dbPath();
  console.log(`database   ${db}${fs.existsSync(db) ? '' : ' (not found yet — use OpenCode or OpenChamber once)'}`);
  if (noAutostart) {
    console.log('autostart  skipped (--no-autostart)');
  } else {
    try {
      console.log(`autostart  ${installAutostart()}`);
    } catch (e) {
      console.log(`autostart  could not be installed (${e.message}); run "openchamber-rpc start" yourself`);
    }
  }
  if (daemonRunning()) await stopDaemon(); // restart so it runs from the install we just settled on
  const res = await startDaemon();
  console.log(res.pid ? `daemon     ${res.started ? 'started' : 'already running'} (pid ${res.pid})` : `daemon     failed to start — check ${path.join(rpcHome(), 'daemon.log')}`);
  const { config } = loadConfig();
  console.log('');
  if (!String(config.clientId || '').trim()) {
    console.log('One more step: create a Discord application for the card (see README, "Discord application"),');
    console.log('then run: openchamber-rpc client <applicationId>');
  } else {
    console.log('Open OpenChamber or OpenCode. While a session is working, thinking or idle,');
    console.log('your Discord profile shows "Playing OpenChamber" (or "Playing OpenCode").');
  }
  console.log('');
  console.log('  openchamber-rpc status    what the card says right now');
  console.log('  openchamber-rpc private   hide project names');
  console.log('  openchamber-rpc doctor    if something looks off');
}

async function cmdStart() {
  const res = await startDaemon();
  if (!res.pid) {
    console.log(fail('daemon did not start; see ' + path.join(rpcHome(), 'daemon.log')));
    process.exitCode = 1;
    return;
  }
  console.log(res.started ? ok(`daemon started (pid ${res.pid})`) : ok(`daemon already running (pid ${res.pid})`));
}

async function cmdStop() {
  const res = await stopDaemon();
  if (!res.pid) { console.log(ok('daemon was not running')); return; }
  if (res.stopped) console.log(ok(`daemon stopped (pid ${res.pid})${res.forced ? ' — forced, card may need a moment to clear' : ', Discord card cleared'}`));
  else { console.log(fail(`could not stop pid ${res.pid}`)); process.exitCode = 1; }
}

async function cmdRestart() {
  await stopDaemon();
  await cmdStart();
}

function cmdStatus() {
  const pid = daemonRunning();
  console.log(`daemon     ${pid ? `running (pid ${pid})` : 'not running'}`);
  const snap = pid ? readJson(statePath()) : null;
  if (!pid) return;
  if (!snap || snap.pid !== pid) { console.log('state      no snapshot yet (daemon just started?)'); return; }
  console.log(`discord    ${snap.connected ? `connected as ${snap.discordUser || '?'}` : 'not connected (is Discord desktop running? is a clientId set?)'}`);
  if (snap.session) {
    const s = snap.session;
    const bits = [s.active ? 'active' : 'idle', s.client, s.project && `project ${s.project}`, s.model && prettyModel(s.model), s.variant && `${s.variant} effort`, s.tool].filter(Boolean);
    console.log(`session    ${bits.join(' · ')}`);
  } else {
    console.log('session    no OpenChamber/OpenCode session in the last window');
  }
  if (snap.activity) {
    console.log(`card       ${snap.activity.details || ''} — ${snap.activity.state || ''}`);
    console.log(`image      ${snap.activity.largeImageKey || '-'}`);
  } else {
    console.log('card       (cleared)');
  }
  console.log(`updated    ${new Date(snap.updatedAt).toLocaleTimeString()}`);
}

async function cmdPreview() {
  const { config, error } = loadConfig();
  if (error) console.log(warn(`config.json: ${error}`));
  let res;
  try {
    res = currentSession({ staleMin: config.staleMin });
  } catch (e) {
    console.log(fail(`could not read ${dbPath()}: ${e.message}`));
    process.exitCode = 1;
    return;
  }
  if (!res) { console.log(`Database not found: ${dbPath()}\n(use OpenCode or OpenChamber once, or point OPENCODE_DB at opencode.db)`); return; }
  if (!res.state) { console.log(`No OpenChamber/OpenCode session in the last ${config.staleMin || 10} minutes.`); return; }
  const activity = sanitizeActivity(buildActivity(res.state, config, Date.now()));
  console.log(JSON.stringify(activity, null, 2));
}

function cmdPrivate(args) {
  const arg = (args[0] || '').toLowerCase();
  const { config } = loadConfig();
  if (!arg) {
    console.log(`private is ${config.private ? 'on — project names hidden' : 'off — project names shown'}`);
    return;
  }
  if (arg !== 'on' && arg !== 'off') { console.log('usage: openchamber-rpc private [on|off]'); process.exitCode = 1; return; }
  updateConfig({ private: arg === 'on' });
  console.log(arg === 'on' ? ok('private on — project names hidden from the card') : ok('private off — project names shown again'));
}

function cmdClient(args) {
  const id = (args[0] || '').trim();
  const { config } = loadConfig();
  if (!id) {
    console.log(config.clientId ? `clientId is ${config.clientId}` : 'clientId is not set — create a Discord application (see README) and run: openchamber-rpc client <applicationId>');
    return;
  }
  if (!/^\d{5,25}$/.test(id)) { console.log('usage: openchamber-rpc client <discord application id>'); process.exitCode = 1; return; }
  updateConfig({ clientId: id });
  console.log(ok(`clientId set to ${id} — run "openchamber-rpc restart" to reconnect`));
}

async function cmdDoctor() {
  const { config, error, exists } = loadConfig();
  let bad = 0;
  const report = (line) => { console.log(line); if (line.startsWith('[fail]')) bad++; };

  const [major, minor] = process.versions.node.split('.').map(Number);
  const nodeOk = major > 22 || (major === 22 && minor >= 5);
  report(nodeOk ? ok(`node ${process.version}`) : fail(`node ${process.version} (need 22.5 or newer for node:sqlite)`));

  const autostartHow = process.platform === 'win32' ? 'Registry Run key' : process.platform === 'darwin' ? 'LaunchAgent' : 'systemd user unit';
  report(ok(`platform ${process.platform} ${process.arch} (autostart: ${autostartHow})`));

  if (!exists) report(warn(`config: ${configPath()} does not exist yet (defaults are in use; run setup)`));
  else if (error) report(fail(`config: ${configPath()} is not valid JSON (${error}) — defaults are in use`));
  else report(ok(`config: ${configPath()}`));

  const db = dbPath();
  if (!fs.existsSync(db)) {
    report(fail(`database: ${db} not found (use OpenCode or OpenChamber once, or set OPENCODE_DB)`));
  } else {
    try {
      const res = currentSession({ staleMin: 24 * 60 });
      const n = res && res.sessions ? res.sessions.length : 0;
      if (!res || !res.state) report(warn(`database: ${db} — no session touched in the last 24h (start a chat to test)`));
      else {
        const s = res.state;
        report(ok(`database: ${db} — ${n} session(s) touched in the last 24h, newest ${s.client} ("${s.title || s.project}")`));
      }
    } catch (e) {
      report(fail(`database: ${db} — could not be read (${e.message})`));
    }
  }

  const custom = typeof config.appName === 'string' ? config.appName.trim() : '';
  const nameRule = custom && custom.toLowerCase() !== 'auto' ? `card name fixed to "${custom}"` : 'card name follows the detected client';
  report(String(config.clientId || '').trim()
    ? ok(`client id: ${config.clientId} (${nameRule})`)
    : fail('client id: not set — create a Discord application (see README) and run: openchamber-rpc client <applicationId>'));

  const discord = await probeDiscord();
  report(discord ? ok('discord: desktop client IPC reachable') : warn('discord: desktop client not reachable (open Discord desktop; the browser version cannot show Rich Presence)'));

  const pid = daemonRunning();
  report(pid ? ok(`daemon: running (pid ${pid})`) : warn('daemon: not running (run "openchamber-rpc start")'));

  let auto = false;
  try { auto = autostartInstalled(); } catch { auto = false; }
  report(auto ? ok('autostart: installed') : warn('autostart: not installed (run "openchamber-rpc setup")'));

  for (const brand of ['openchamber', 'opencode']) {
    const im = (config.images && config.images[brand]) || {};
    report(ok(`images.${brand}: idle=${im.idle || '-'} thinking=${im.thinking || '-'} working=${im.working || '-'}`));
  }

  if (bad) process.exitCode = 1;
}

async function cmdUninstall(args) {
  const res = await stopDaemon();
  console.log(res.pid ? ok(`daemon stopped (pid ${res.pid})`) : ok('daemon was not running'));
  let removed = false;
  try { removed = removeAutostart(); } catch { removed = false; }
  console.log(removed ? ok('autostart removed') : ok('autostart was not installed'));
  if (args.includes('--purge')) {
    try { fs.rmSync(rpcHome(), { recursive: true, force: true }); console.log(ok(`deleted ${rpcHome()}`)); } catch (e) { console.log(warn(`could not delete ${rpcHome()}: ${e.message}`)); }
  } else {
    console.log(`kept ${rpcHome()} (config, logs, state) — pass --purge to delete it`);
  }
}

async function main() {
  const [cmd = 'help', ...rest] = process.argv.slice(2);
  switch (cmd) {
    case 'setup': return cmdSetup(rest);
    case 'start': return cmdStart();
    case 'stop': return cmdStop();
    case 'restart': return cmdRestart();
    case 'status': return cmdStatus();
    case 'preview': return cmdPreview();
    case 'private': return cmdPrivate(rest);
    case 'client': return cmdClient(rest);
    case 'doctor': return cmdDoctor();
    case 'uninstall': return cmdUninstall(rest);
    case 'version': case '--version': case '-v': console.log(VERSION); return;
    case 'help': case '--help': case '-h': console.log(HELP); return;
    default:
      console.log(`unknown command: ${cmd}\n`);
      console.log(HELP);
      process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error(e && e.stack ? e.stack : e);
  process.exitCode = 1;
});
