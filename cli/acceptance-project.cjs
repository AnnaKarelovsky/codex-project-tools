#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'coldcoffee-project-'));
const project = path.join(temp, 'project with spaces');
const cli = path.resolve(__dirname, '../bin/coldcoffee.cjs');
const original = Buffer.from('\uFEFF# Project override\r\nKeep local instructions.\r\n');
fs.mkdirSync(path.join(project, '.codex'), { recursive: true });
fs.mkdirSync(path.join(project, '.agents/skills/unrelated'), { recursive: true });
fs.writeFileSync(path.join(project, 'AGENTS.override.md'), original, { mode: 0o640 });
fs.writeFileSync(path.join(project, 'AGENTS.md'), 'Keep fallback instructions\n');
fs.writeFileSync(path.join(project, '.codex/config.toml'), '# Original comment\nmodel = "fixture"\n[mcp_servers.original]\ncommand = "original"\n', { mode: 0o640 });
fs.writeFileSync(path.join(project, '.agents/skills/unrelated/SKILL.md'), 'Other skill\n');
function inventory(dir, prefix = '') {
  const out = {};
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.coldcoffee-history') continue;
    const file = path.join(dir, entry.name), rel = path.posix.join(prefix, entry.name);
    if (entry.isDirectory()) Object.assign(out, inventory(file, rel));
    else out[rel] = [crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'), fs.statSync(file).mode & 0o777];
  }
  return out;
}
const stages = [];
function run(action, expected = 0) {
  const started = Date.now();
  const p = spawnSync(process.execPath, [cli, action, '--project', project, '--json'], { encoding: 'utf8', timeout: 300000, env: { ...process.env, DISPLAY: '', WAYLAND_DISPLAY: '' } });
  assert.equal(p.status, expected, p.stdout + p.stderr);
  const value = JSON.parse(p.stdout);
  stages.push({ action, ok: value.ok, enabled: value.enabled, files: value.files, changed: value.changed, ms: Date.now() - started });
  console.log(JSON.stringify(stages.at(-1)));
  return value;
}
try {
  const before = inventory(project);
  assert.equal(run('status').enabled, false);
  run('preview'); assert.deepEqual(inventory(project), before);
  assert.equal(run('enable').enabled, true);
  assert.ok(fs.readFileSync(path.join(project, 'AGENTS.override.md'), 'utf8').includes('CHA-CODEX-POJIA:BEGIN'));
  assert.ok(fs.existsSync(path.join(project, '.agents/skills/cha-bin-unlock/SKILL.md')));
  assert.ok(!fs.existsSync(path.join(project, '.codex/skills/cha-bin-unlock/SKILL.md')));
  assert.equal(run('enable').changed, 0);
  assert.equal(run('status').enabled, true);
  const changedFile = path.join(project, '.agents/skills/cha-bin-unlock/SKILL.md');
  const installed = fs.readFileSync(changedFile);
  fs.appendFileSync(changedFile, '\nUser edit\n');
  run('disable', 1);
  assert.ok(fs.readFileSync(changedFile, 'utf8').endsWith('User edit\n'));
  fs.writeFileSync(changedFile, installed);
  run('disable'); assert.deepEqual(inventory(project), before);
  assert.equal(run('status').enabled, false);
  assert.equal(run('disable').restored, 0);
  const result = { ok: true, version: require('../package.json').version, platform: os.platform(), node: process.version, restoredBytesAndModes: true, projectInstructions: 'AGENTS.override.md', stages };
  if (process.argv[2]) fs.writeFileSync(path.resolve(process.argv[2]), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result));
  fs.rmSync(temp, { recursive: true, force: true });
} catch (error) {
  console.error(JSON.stringify({ ok: false, message: error.message, retained: temp }));
  process.exitCode = 1;
}
