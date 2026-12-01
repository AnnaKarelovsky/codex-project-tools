'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const runtime = require('../desktop/src/lib/seat-runtime');
const { SeatTransactions, guardPath } = require('../desktop/src/lib/seat-transactions');
const { planSeatConnection } = require('../desktop/src/lib/ida-mcp');
const { version } = require('../package.json');
const RECEIPT = '.codex/coldcoffee-cli/installation.json';

function error(code, message) { throw Object.assign(new Error(message), { code }); }
function selectProject(options) {
  if (options.target !== 'codex' || options.home || options['skills-root'] || options.layout) error('USAGE', '--project 仅支持 Codex，不能与其他目录/布局选项混用');
  let selected = options.project;
  if (selected.startsWith('~/')) selected = path.join(os.homedir(), selected.slice(2));
  if (!path.isAbsolute(selected) || /[\x00-\x1f]/.test(selected)) error('INVALID_PROJECT', '项目必须是已存在的绝对目录');
  const root = path.resolve(selected);
  if (root === path.parse(root).root || root === os.homedir()) error('INVALID_PROJECT', '请选择专用项目目录');
  guardPath(root);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) error('INVALID_PROJECT', '项目目录不存在');
  const receiptPath = path.join(root, RECEIPT);
  guardPath(receiptPath);
  let receipt = null;
  if (fs.existsSync(receiptPath)) {
    if (fs.statSync(receiptPath).size > 8192) error('INVALID_STATE', '项目安装记录过大');
    try { receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8')); } catch { error('INVALID_STATE', '项目安装记录无效'); }
    if (receipt.schema !== 1 || receipt.scope !== 'project' || !['AGENTS.md', 'AGENTS.override.md'].includes(receipt.instructions)) error('INVALID_STATE', '项目安装记录结构无效');
    if (receipt.version !== version) error('VERSION_MISMATCH', `项目版本为 ${receipt.version}，当前 CLI 为 ${version}；用已校验的旧包关闭后，再用新版开启`);
  }
  const override = path.join(root, 'AGENTS.override.md');
  guardPath(override);
  if (fs.existsSync(override) && fs.statSync(override).size > 5 * 1024 * 1024) error('INVALID_PROJECT', '项目指令文件过大');
  const effective = fs.existsSync(override) && fs.readFileSync(override, 'utf8').trim() ? 'AGENTS.override.md' : 'AGENTS.md';
  if (receipt && receipt.instructions !== effective && options.command !== 'uninstall') error('INSTRUCTIONS_SHADOWED', '生效的 AGENTS 文件发生变化；先关闭再重新开启');
  // The legacy tool has different scope/contents. Only the verified migration
  // wrapper may disable it; never silently turn an enable into a migration.
  const legacy = path.join(root, '.codex/project-tools/state.json');
  guardPath(legacy);
  if (fs.existsSync(legacy)) {
    if (fs.statSync(legacy).size > 2 * 1024 * 1024) error('LEGACY_STATE', '旧版状态文件过大');
    let old; try { old = JSON.parse(fs.readFileSync(legacy, 'utf8')); } catch { error('LEGACY_STATE', '旧版状态文件无效'); }
    if (old.enabled) error('LEGACY_ENABLED', '此项目仍启用 v0.1.0 工具；通过插件 update 迁移，或先用校验过的旧启动器关闭');
  }
  const instructions = receipt?.instructions || effective;
  const configRoot = path.join(root, '.codex');
  const tx = new SeatTransactions({ plan: () => {
    const spec = runtime.plan('codex', configRoot);
    const toolbox = planSeatConnection('codex', { root: configRoot });
    const writes = [...spec.writes, ...toolbox.writes].map(item => {
      const rel = path.relative(configRoot, item.file);
      if (rel === 'AGENTS.md') return { ...item, file: path.join(root, instructions) };
      if (rel.startsWith('skills' + path.sep)) return { ...item, file: path.join(root, '.agents', rel) };
      return item;
    });
    writes.push({ kind: 'file', file: receiptPath, body: JSON.stringify({ schema: 1, scope: 'project', version, instructions }, null, 2) + '\n' });
    return { ...spec, home: root, writes };
  } });
  tx.select(root);
  return { tx, root, project: root, configRoot, receipt, seat: 'codex', target: 'codex', kind: 'seat', layout: 'project' };
}
module.exports = { selectProject, RECEIPT };
