#!/usr/bin/env node
'use strict';
// Runs the packaged executable against real files in a dedicated temporary home.
// It never changes the account's actual client configuration or sends model calls.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const CLI = path.join(__dirname, '../bin/coldcoffee.cjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coldcoffee-acceptance-'));
const home = path.join(root, 'codex home');
const stages = [];
fs.mkdirSync(path.join(home, 'skills/unrelated'), { recursive: true });
fs.writeFileSync(path.join(home, 'config.toml'), '# preserve comments\r\nmodel = "fixture"\r\n\r\n[mcp_servers.existing]\r\ncommand = "keep-this"\r\n', { mode: 0o640 });
fs.writeFileSync(path.join(home, 'AGENTS.md'), '\uFEFF# Local instructions\r\nPreserve exact bytes.\r\n', { mode: 0o600 });
fs.writeFileSync(path.join(home, 'auth.json'), '{"fixture":"not-a-real-credential"}\n', { mode: 0o600 });
fs.writeFileSync(path.join(home, 'skills/unrelated/SKILL.md'), 'unrelated skill\n');

function inventory(directory, relative = '') {
  const out = {};
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === '.coldcoffee-history') continue;
    const file = path.join(directory, entry.name), rel = path.posix.join(relative, entry.name);
    if (entry.isDirectory()) Object.assign(out, inventory(file, rel));
    else out[rel] = { hash: crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'), mode: fs.statSync(file).mode & 0o777 };
  }
  return out;
}
function command(action, expected = 0, extra = []) {
  const started = Date.now();
  const result = spawnSync(process.execPath, [CLI, action, 'codex', '--home', home, '--json', ...extra], {
    encoding: 'utf8', timeout: 240000, maxBuffer: 2 * 1024 * 1024,
    env: { ...process.env, DISPLAY: '', WAYLAND_DISPLAY: '' },
  });
  assert.equal(result.status, expected, result.stdout + result.stderr + String(result.error || ''));
  assert.equal(result.stderr, '');
  const data = JSON.parse(result.stdout);
  const stage = { action, flags: extra, exitCode: result.status, elapsedMs: Date.now() - started, files: data.files, changed: data.changed, restored: data.restored };
  stages.push(stage); console.log(JSON.stringify(stage));
  return data;
}

try {
  const before = inventory(home);
  command('preview'); assert.deepEqual(inventory(home), before);
  assert.equal(fs.existsSync(path.join(home, '.coldcoffee-history')), false);
  const installed = command('install');
  assert.ok(installed.changed > 100);
  const config = require('smol-toml').parse(fs.readFileSync(path.join(home, 'config.toml'), 'utf8'));
  assert.equal(config.mcp_servers.existing.command, 'keep-this');
  assert.ok(config.mcp_servers['coldcoffee-rea']);
  assert.ok(config.mcp_servers['ida-pro-mcp']);
  assert.ok(fs.existsSync(path.join(home, '.coldcoffee-upstream/INDEX.md')));
  assert.ok(fs.existsSync(path.join(home, 'skills/cha-bin-unlock/SKILL.md')));
  const status = command('status'); assert.equal(status.mismatches, 0);
  assert.equal(command('install').changed, 0);
  const history = command('history').history; assert.equal(history.length, 1);
  command('uninstall', 0, ['--dry-run']);
  assert.deepEqual(command('history').history, history);
  assert.ok(command('uninstall').restored > 0);
  assert.deepEqual(inventory(home), before);
  command('status', 1);
  assert.equal(command('uninstall').restored, 0);
  const report = { ok: true, testedAt: new Date().toISOString(), host: os.hostname(), platform: os.platform(), arch: os.arch(), node: process.version,
    display: 'disabled in all subprocesses', scope: 'dedicated temporary client home', verifiedOriginalBytesAndModes: true,
    upstreamFiles: installed.files, reaNodeSupported: installed.runtime.nodeSupported, stages };
  if (process.argv[2]) {
    const destination = path.resolve(process.argv[2]);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    const temporary = destination + '.' + crypto.randomUUID() + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(report, null, 2) + '\n');
    fs.renameSync(temporary, destination);
  }
  console.log(JSON.stringify(report));
  fs.rmSync(root, { recursive: true, force: true });
} catch (error) {
  console.error(JSON.stringify({ ok: false, message: error.message, retainedTestDirectory: root, stages }));
  process.exitCode = 1;
}
