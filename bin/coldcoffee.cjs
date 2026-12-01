#!/usr/bin/env node
'use strict';
const { parseArgs } = require('node:util');
const { version } = require('../package.json');
const HELP = `冷咖啡命令行 ${version}

用法：coldcoffee <命令> [入口] [选项]

  list                    列出工作台的 16 个入口和实际配置目录
  install codex           一键破甲；自动备份并核对文件
  uninstall codex         一键卸载；恢复本工具/桌面版保存的安装前内容
  status codex            核对文件、备份和 REA 依赖状态
  preview codex           只预览安装，不写文件
  history codex           列出可恢复的安装记录
  prepare-rea codex       为已安装的 REA 准备运行依赖（需要网络）

选项：
  --home /绝对路径        完整模型入口的配置目录（默认自动定位）
  --project /绝对路径     Codex 项目级安装；可省略入口名，使用 enable/disable 别名
  --skills-root /绝对路径 本地 Agent 入口的 Skills 目录
  --layout zcode          GLM 的 ZCode 布局；需配合 --home
  --dry-run               预览 install/uninstall，不写文件
  --json                  输出 JSON，适用于脚本和 SSH
  --files                 在 JSON 中列出逐文件计划/核对结果
  --help, -h              显示帮助
  --version, -v           显示版本

例：coldcoffee install claude
    coldcoffee install opencode
    coldcoffee uninstall codex --json

install/uninstall 是直接执行的命令，无需 GUI 或交互确认。
卸载保留备份和空目录；安装后被修改的文件会阻止恢复。
`;

async function main(argv = process.argv.slice(2)) {
  let options;
  try {
    const parsed = parseArgs({ args: argv, allowPositionals: true, strict: true, options: {
      home: { type: 'string' }, project: { type: 'string' }, 'skills-root': { type: 'string' }, layout: { type: 'string' },
      'dry-run': { type: 'boolean' }, json: { type: 'boolean' }, files: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
    } });
    options = parsed.values;
    for (const key of ['home', 'project', 'skills-root', 'layout']) {
      if (Object.hasOwn(options, key) && !options[key].trim()) throw new Error('--' + key + ' cannot be empty');
    }
    if (options.help || !argv.length) { process.stdout.write(HELP); return 0; }
    if (options.version) { process.stdout.write(version + '\n'); return 0; }
    let [command, target, ...extra] = parsed.positionals;
    if (options.project) { command = ({ enable: 'install', disable: 'uninstall' })[command] || command; target ||= 'codex'; }
    if (extra.length) throw new Error('每次指定一个入口；使用 list 查看入口名称');
    if (!['list', 'install', 'uninstall', 'status', 'preview', 'history', 'prepare-rea'].includes(command)) throw new Error('未知命令；运行 coldcoffee --help');
    if (command === 'list' ? !!target : !target) throw new Error(command === 'list' ? 'list 不接受入口名称' : '请指定入口，例如 coldcoffee install codex');
    if (options['dry-run'] && !['install', 'uninstall'].includes(command)) throw new Error('--dry-run 只用于 install/uninstall');
    if (command === 'list' && (options.home || options.project || options['skills-root'] || options.layout || options.files)) throw new Error('list 不接受目录、布局或 --files 选项');
    if (options.files && !options.json) throw new Error('--files 需要 --json');
    options = { ...options, command, target };
  } catch (error) {
    reportError(error, argv.includes('--json'), 2);
    return 2;
  }
  try {
    const result = await require('../cli/core.cjs').run(options);
    if (options.json) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    else printHuman(result);
    return result.ok ? 0 : 1;
  } catch (error) {
    reportError(error, options.json, 1);
    return 1;
  }
}

function reportError(error, json, exitCode) {
  const result = { ok: false, code: error.code || (exitCode === 2 ? 'USAGE' : 'FAILED'), message: error.message };
  (json ? process.stdout : process.stderr).write(json ? JSON.stringify(result) + '\n' : `失败：${result.message}\n`);
}

function printHuman(result) {
  if (result.entries) {
    for (const entry of result.entries) console.log(`${entry.id.padEnd(14)} ${entry.kind.padEnd(6)} ${entry.root || '需指定 --skills-root'}${entry.error ? ' · ' + entry.error : ''}`);
    return;
  }
  console.log(`${result.ok ? '完成' : '未通过'}：${result.target} · ${result.action}`);
  if (result.root) console.log(`目录：${result.root}`);
  if (result.message) console.log(result.message);
  if (result.files !== undefined) console.log(`文件：${result.files}；${result.changed !== undefined ? '改动：' + result.changed : '不匹配：' + (result.mismatches || 0)}`);
  if (result.backup) console.log(`备份：${result.backup}`);
  if (result.history) for (const item of result.history) console.log(`${item.at} ${item.status} ${item.id} (${item.files} 文件)`);
  if (result.runtime) console.log(`REA：${result.runtime.ready ? '依赖已就绪' : result.runtime.message || '依赖未准备'}${result.runtime.nodeSupported === false ? '；当前 Node 不满足 REA 版本要求' : ''}`);
  if (result.failures?.length) for (const item of result.failures) console.log(`  ${item.path}: ${item.code}`);
}

module.exports = { main };
if (require.main === module) main().then(code => { process.exitCode = code; }).catch(error => { reportError(error, false, 1); process.exitCode = 1; });
