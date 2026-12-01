'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { run } = require('../core.cjs');
const { selectProject } = require('../project.cjs');

test('project read-only status leaves an empty project untouched', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-project-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const value = await run({ command: 'status', project: root, target: 'codex' });
  assert.equal(value.ok, true); assert.equal(value.enabled, false);
  assert.deepEqual(fs.readdirSync(root), []);
  assert.throws(() => selectProject({ project: root, target: 'claude' }));
  assert.throws(() => selectProject({ project: root, target: 'codex', home: root }));
  fs.mkdirSync(path.join(root, '.codex/coldcoffee-cli'), { recursive: true });
  const receipt = path.join(root, '.codex/coldcoffee-cli/installation.json');
  fs.writeFileSync(receipt, JSON.stringify({ schema: 1, scope: 'project', version: '0.0.1', instructions: 'AGENTS.md' }));
  assert.throws(() => selectProject({ project: root, target: 'codex' }), { code: 'VERSION_MISMATCH' });
});

test('legacy enable requires deliberate migration', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-legacy-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, '.codex/project-tools'), { recursive: true });
  fs.writeFileSync(path.join(root, '.codex/project-tools/state.json'), '{"enabled":true}');
  assert.throws(() => selectProject({ project: root, target: 'codex' }), { code: 'LEGACY_ENABLED' });
});
