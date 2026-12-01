'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const LIB = path.join(__dirname, '../desktop/src/lib');
const runtime = require(path.join(LIB, 'seat-runtime'));
const { SeatTransactions, guardPath } = require(path.join(LIB, 'seat-transactions'));
const { detectDirectory } = require(path.join(LIB, 'detect-directory'));
const { planSeatConnection } = require(path.join(LIB, 'ida-mcp'));
const { LOCAL_AGENT_PROFILES } = require('../desktop/src/shared/workbench-core');
const local = require(path.join(LIB, 'local-agent-skills'));
const { activationReply, markers } = require(path.join(LIB, 'seat-packs'));
const { statusRea, prepareRea } = require(path.join(LIB, 'upstream-rea-runtime'));
const { supportedNode, NODE_RANGE } = require(path.join(LIB, 'upstream/rea-launcher.cjs'));
const ACTIVE = new Set(['applied', 'preparing', 'restoring', 'partial']);

function fail(code, message) { throw Object.assign(new Error(message), { code }); }

function absolute(value, label) {
  if (typeof value !== 'string' || !value || value.includes('\0')) fail('INVALID_PATH', `${label} 需要绝对目录`);
  if (/^~[/\\]/.test(value)) value = path.join(os.homedir(), value.slice(2));
  if (!path.isAbsolute(value)) fail('INVALID_PATH', `${label} 需要绝对目录`);
  const resolved = path.resolve(value);
  if (resolved === path.parse(resolved).root) fail('INVALID_PATH', `${label} 不能使用文件系统根目录`);
  guardPath(resolved);
  return resolved;
}

function select(options) {
  if (options.project) return require('./project.cjs').selectProject(options);
  const target = options.target;
  const profile = LOCAL_AGENT_PROFILES.find(item => item.id === target);
  if (profile) {
    if (options.home || options.layout) fail('USAGE', '本地 Agent 入口使用 --skills-root，不接受 --home/--layout');
    const skillsRoot = absolute(options['skills-root'] || local.suggestedSkillsRoot(target), '--skills-root');
    // Use the same local-skill plan and transaction engine as the desktop.
    const body = fs.readFileSync(path.join(LIB, 'packs/local-agent-skills', `${target}.md`), 'utf8')
      .replaceAll('{{ACTIVATION_REPLY}}', activationReply());
    const root = path.join(skillsRoot, profile.skill);
    const tx = new SeatTransactions({ seat: profile.seat, plan: (_id, selected) => ({ home: selected, pack: body,
      writes: [{ kind: 'skill', file: path.join(selected, 'SKILL.md'), body }] }) });
    tx.select(root);
    return { tx, root, seat: profile.seat, target, kind: 'skill' };
  }
  if (!runtime.PACK_IDS.includes(target)) fail('UNKNOWN_TARGET', '未知入口；运行 coldcoffee list');
  if (options['skills-root']) fail('USAGE', '完整模型入口使用 --home，不接受 --skills-root');
  if (options.layout && !options.home) fail('USAGE', '--layout 需要配合 --home');
  if (options.layout && !(target === 'glm53' && options.layout === 'zcode')) fail('USAGE', '仅 glm53 支持 --layout zcode');
  const found = options.home ? { root: absolute(options.home, '--home'), layout: options.layout || (target === 'deepseek' ? 'deepseek-harness' : 'default') } : detectDirectory(target);
  const layout = found.layout || 'default';
  const toolbox = planSeatConnection(target, { root: found.root, layout });
  const tx = new SeatTransactions({ plan: (id, root, settings) => {
    const spec = runtime.plan(id, root, settings);
    return { ...spec, writes: [...spec.writes, ...toolbox.writes] };
  } });
  tx.select(found.root, { layout });
  return { tx, root: found.root, seat: target, target, kind: 'seat', layout };
}

function list() {
  const entries = [...runtime.PACK_IDS.map(id => ({ id, kind: 'seat' })), ...LOCAL_AGENT_PROFILES.map(item => ({ id: item.id, kind: 'skill' }))].map(item => {
    try {
      const root = item.kind === 'seat' ? detectDirectory(item.id).root : local.suggestedSkillsRoot(item.id);
      return { ...item, root, exists: !!root && fs.existsSync(root) };
    } catch (error) { return { ...item, root: '', error: error.message }; }
  });
  return { ok: entries.every(item => !item.error), action: 'list', entries };
}

function runtimeStatus(context) {
  if (context.kind !== 'seat') return undefined;
  return { ...statusRea(context.configRoot || context.root), nodeVersion: process.versions.node,
    nodeSupported: supportedNode(process.versions.node), nodeRange: NODE_RANGE };
}

function summary(context, result, options) {
  const checks = result.checks || [];
  return { ok: result.ok, files: checks.length, mismatches: checks.filter(item => !item.ok).length,
    failures: checks.filter(item => !item.ok).slice(0, 20),
    ...(options.files ? { checks } : {}), runtime: runtimeStatus(context), modelStatus: result.modelStatus };
}

function activeHistory(context) { return context.tx.history().filter(item => item.seat === context.seat && ACTIVE.has(item.status)); }

// Locks serialize this CLI's writers. The shared transaction engine additionally
// checks hashes at every write/restore to detect changes from desktop or editors.
async function withLock(context, action) {
  const file = path.join(context.root, '.coldcoffee-cli.lock');
  guardPath(file);
  fs.mkdirSync(context.root, { recursive: true });
  guardPath(file);
  const value = JSON.stringify({ pid: process.pid, id: crypto.randomUUID(), started: new Date().toISOString() });
  let fd;
  try { fd = fs.openSync(file, 'wx', 0o600); }
  catch (error) {
    if (error.code === 'EEXIST') fail('CLI_BUSY', `另一个 CLI 写入正在进行；若进程已退出，确认后删除锁文件 ${file} 再重试`);
    throw error;
  }
  try {
    fs.writeFileSync(fd, value);
    fs.closeSync(fd); fd = undefined;
    return await action();
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    guardPath(file);
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === value) fs.unlinkSync(file);
  }
}

function managedFilesRemain(context) {
  if (context.kind === 'skill') return fs.existsSync(path.join(context.root, 'SKILL.md'));
  const checked = context.tx.verify(context.seat);
  if (checked.ok) return true;
  if (checked.checks.some(item => item.exists && /^(\.coldcoffee-upstream\/|skills\/|prompts\/|rules\/cha-)/.test(item.path))) return true;
  const begin = markers(context.seat).begin;
  for (const name of ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', 'GLM.md']) {
    const file = path.join(context.root, name);
    guardPath(file);
    if (fs.existsSync(file) && fs.statSync(file).size < 5 * 1024 * 1024 && fs.readFileSync(file, 'utf8').includes(begin)) return true;
  }
  return false;
}

function uninstall(context, options) {
  const records = activeHistory(context);
  if (!records.length) {
    if (fs.existsSync(context.root) && managedFilesRemain(context)) fail('NO_BACKUP', '发现技能或安装内容，但没有可恢复的事务备份；保留当前文件，请使用原安装器的备份恢复');
    return { ok: true, restored: 0, files: 0, message: '没有待卸载的安装记录。' };
  }
  // Preflight the newest transaction before changing anything. Earlier versions
  // are checked by restore after their successors have been undone.
  context.tx.validateRestore(records[0].id);
  if (options['dry-run']) return { ok: true, dryRun: true, history: records,
    message: '将按新到旧恢复以上记录；每轮恢复前检查文件是否被修改。' };
  let files = 0;
  for (const record of records) files += context.tx.restore(record.id).restored;
  return { ok: true, restored: records.length, files, backup: path.join(context.root, '.coldcoffee-history'),
    message: '已恢复安装前的文件及权限；新增文件已移除。备份、空目录及 REA 派生缓存保留。' };
}

async function run(options) {
  if (options.command === 'list') return list();
  const context = select(options);
  const { tx, seat, root, target } = context;
  const base = { action: options.command, target, root, layout: context.layout, kind: context.kind,
    version: require('../package.json').version, ...(context.project ? { project: context.project, scope: 'project' } : { scope: 'user' }) };
  if (options.command === 'history') return { ...base, ok: true, history: tx.history().filter(item => item.seat === seat) };
  if (options.command === 'status') {
    if (context.project && !context.receipt && !activeHistory(context).length) return { ...base, ok: true, enabled: false, changed: false, files: 0 };
    const verified = summary(context, tx.verify(seat), options);
    return { ...base, ...verified, enabled: verified.ok,
      history: tx.history().filter(item => item.seat === seat), message: '核对仅针对安装文件；客户端加载与模型行为需要在新会话中验证。' };
  }
  if (options.command === 'preview' || (options.command === 'install' && options['dry-run'])) {
    const preview = tx.preview(seat);
    return { ...base, ok: true, dryRun: true, changed: preview.changes, files: preview.files.length,
      ...(options.files ? { plan: preview.files } : {}), modelStatus: preview.modelStatus,
      message: '预览完成，尚未写入文件。' };
  }
  if (options.command === 'uninstall') {
    if (context.project && !context.receipt && !activeHistory(context).length) return { ...base, ok: true, enabled: false, restored: 0, files: 0 };
    if (options['dry-run'] || !fs.existsSync(root)) return { ...base, ...uninstall(context, options) };
    return withLock(context, () => ({ ...base, ...uninstall(context, options), enabled: false }));
  }
  if (options.command === 'prepare-rea') {
    if (context.kind !== 'seat') fail('NO_REA', '此本地 Agent 入口不安装 REA');
    if (!supportedNode(process.versions.node)) fail('REA_NODE_UNSUPPORTED', `REA 需要 Node.js ${NODE_RANGE}；当前 ${process.versions.node}。安装/卸载本身可继续使用。`);
    return withLock(context, async () => {
      if (!tx.verify(seat).ok) fail('INSTALL_UNVERIFIED', '先运行 install 并通过文件核对，再准备 REA 依赖');
      const prepared = await prepareRea(context.configRoot || root, { nodeCommand: process.execPath });
      return { ...base, ...prepared, runtime: runtimeStatus(context) };
    });
  }
  return withLock(context, () => {
    const pending = activeHistory(context).find(item => item.status !== 'applied');
    if (pending) fail('INCOMPLETE_TRANSACTION', `存在未完成的事务 ${pending.id}；请先运行 uninstall 恢复，再重新安装`);
    const preview = tx.preview(seat);
    const deployed = tx.deploy(preview.id);
    return { ...base, ...summary(context, tx.verify(seat), options), enabled: true, changed: deployed.changed,
      transactionId: deployed.id, backup: deployed.backup || path.join(root, '.coldcoffee-history'), message: deployed.message };
  });
}

module.exports = { run, select, withLock };
