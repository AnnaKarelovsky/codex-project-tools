'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const CLI = path.resolve(__dirname, '../../bin/coldcoffee.cjs');
const { select, withLock } = require('../core.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coldcoffee-cli-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
function cli(args, expected = 0) {
  const result = spawnSync(process.execPath, [CLI, ...args, '--json'], { encoding: 'utf8', timeout: 90000,
    env: { ...process.env, DISPLAY: '', WAYLAND_DISPLAY: '' } });
  assert.equal(result.status, expected, result.stdout + result.stderr + String(result.error || ''));
  assert.equal(result.stderr, '');
  return JSON.parse(result.stdout);
}
function skillArgs(root, command, extra = []) { return [command, 'opencode', '--skills-root', root, ...extra]; }

test('help/version need no GUI, list exposes all 16 entry points', () => {
  const help = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /uninstall codex/);
  const listed = cli(['list']);
  assert.equal(listed.entries.length, 16);
  assert.ok(listed.entries.some(item => item.id === 'opencode'));
});

test('rejects malformed commands and incompatible directory options', t => {
  const root = fixture(t);
  for (const args of [['remove', 'codex'], ['install'], ['install', 'codex', 'claude'], ['list', '--home', root], ['install', 'codex', '--dr-run'], ['install', 'codex', '--home='], ['install', 'opencode', '--skills-root='], ['install', 'codex', '--layout=']]) cli(args, 2);
  cli(['install', 'opencode', '--home', root], 1);
  cli(['install', 'codex', '--home', 'relative'], 1);
  cli(['install', 'meta-muse'], 1);
  cli(['install', 'claude', '--home', root, '--layout', 'zcode'], 1);
  assert.deepEqual(fs.readdirSync(root), []);
});

test('preview and status do not create a missing target', t => {
  const root = path.join(fixture(t), 'skills');
  const preview = cli(skillArgs(root, 'install', ['--dry-run', '--files']));
  assert.equal(preview.changed, 1);
  assert.equal(preview.plan.length, 1);
  assert.equal(fs.existsSync(root), false);
  cli(skillArgs(root, 'status'), 1);
  cli(skillArgs(root, 'uninstall'));
  assert.equal(fs.existsSync(root), false);
});

test('install is idempotent, dry uninstall is read-only, restore preserves bytes/mode', t => {
  const root = fixture(t);
  const target = path.join(root, 'coldcoffee-opencode', 'SKILL.md');
  fs.mkdirSync(path.dirname(target));
  const original = Buffer.from('\uFEFF# My original skill\r\nKeep exact bytes.\r\n');
  fs.writeFileSync(target, original, { mode: 0o640 });
  const mode = fs.statSync(target).mode & 0o777;
  const untouched = path.join(root, 'unrelated.txt');
  fs.writeFileSync(untouched, 'keep me');
  const first = cli(skillArgs(root, 'install'));
  assert.equal(first.changed, 1);
  assert.ok(first.backup.endsWith('.json'));
  const installed = fs.readFileSync(target);
  cli(skillArgs(root, 'status'));
  assert.equal(cli(skillArgs(root, 'install')).changed, 0);
  const before = cli(skillArgs(root, 'history')).history;
  assert.equal(before.length, 1);
  cli(skillArgs(root, 'uninstall', ['--dry-run']));
  assert.deepEqual(fs.readFileSync(target), installed);
  assert.deepEqual(cli(skillArgs(root, 'history')).history, before);
  assert.equal(cli(skillArgs(root, 'uninstall')).restored, 1);
  assert.deepEqual(fs.readFileSync(target), original);
  assert.equal(fs.statSync(target).mode & 0o777, mode);
  assert.equal(fs.readFileSync(untouched, 'utf8'), 'keep me');
  cli(skillArgs(root, 'status'), 1);
});

test('changed installed files block uninstall without overwriting user edits', t => {
  const root = fixture(t);
  cli(skillArgs(root, 'install'));
  const target = path.join(root, 'coldcoffee-opencode', 'SKILL.md');
  const installed = fs.readFileSync(target);
  fs.appendFileSync(target, '\nUser edit\n');
  const changed = fs.readFileSync(target);
  cli(skillArgs(root, 'uninstall'), 1);
  assert.deepEqual(fs.readFileSync(target), changed);
  assert.equal(cli(skillArgs(root, 'history')).history[0].status, 'applied');
  fs.writeFileSync(target, installed);
  cli(skillArgs(root, 'uninstall'));
  assert.equal(fs.existsSync(target), false);
  assert.equal(cli(skillArgs(root, 'uninstall')).restored, 0);
});

test('unmanaged files are never guessed away when backups are missing', t => {
  const root = fixture(t);
  const target = path.join(root, 'coldcoffee-opencode', 'SKILL.md');
  fs.mkdirSync(path.dirname(target)); fs.writeFileSync(target, 'previous installer');
  assert.equal(cli(skillArgs(root, 'uninstall'), 1).code, 'NO_BACKUP');
  assert.equal(fs.readFileSync(target, 'utf8'), 'previous installer');
});

test('two CLI writers cannot enter the same selected directory', async t => {
  const root = fixture(t);
  const ctx = select({ target: 'opencode', 'skills-root': root });
  await withLock(ctx, async () => {
    assert.equal(cli(skillArgs(root, 'install'), 1).code, 'CLI_BUSY');
    assert.equal(fs.existsSync(path.join(ctx.root, 'SKILL.md')), false);
  });
  assert.equal(fs.existsSync(path.join(ctx.root, '.coldcoffee-cli.lock')), false);
});

test('symbolic links are rejected without writing through them', t => {
  const root = fixture(t);
  const target = path.join(root, 'actual'); fs.mkdirSync(target);
  const link = path.join(root, 'linked');
  try { fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (['EPERM', 'EACCES'].includes(error.code)) return t.skip('Host cannot create test symlinks'); throw error; }
  cli(skillArgs(link, 'install'), 1);
  assert.deepEqual(fs.readdirSync(target), []);
});
