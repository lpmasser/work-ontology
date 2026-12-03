import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { currentRuntime, findExecutable } from '../core/runtime.mjs';
import { loadVault } from '../core/vault.mjs';
import { isArchivedPath, isUnfinishedWork } from '../core/engine.js';
import { alive, json, lease, save } from '../sync/git.mjs';

export function pluginApi(cli, originalPath) {
  return Object.freeze({
    runtime: Object.freeze({ node: currentRuntime().node, cli }),
    findExecutable: name => findExecutable(name, originalPath.split(path.delimiter)),
    loadObjects: async root => [...(await loadVault(root)).index.objects.values()],
    isActiveWork: object => isUnfinishedWork(object) && !isArchivedPath(object.path),
    isProcessAlive: alive,
    lease,
    readJson: json,
    writeJson: save,
  });
}

export async function loadPlugins(config, builtinCommands) {
  const commands = new Map();
  const plugins = new Map();
  if (config === undefined) return { commands, plugins };
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('配置错误：plugins 必须是插件名到入口绝对路径的映射');
  }
  for (const [name, file] of Object.entries(config)) {
    if (!name.trim() || typeof file !== 'string' || !path.isAbsolute(file)) {
      throw new Error(`配置错误：plugins.${name} 需要插件名和入口绝对路径`);
    }
    const { default: plugin } = await import(pathToFileURL(file).href);
    plugins.set(name, plugin);
    for (const [command, definition] of Object.entries(plugin.commands ?? {})) {
      if (builtinCommands.has(command) || commands.has(command)) {
        throw new Error(`配置错误：插件 ${name} 的命令 ${command} 已存在`);
      }
      commands.set(command, definition);
    }
  }
  return { commands, plugins };
}

export async function onBriefOrCheck(plugins, { root, personal = false }, api) {
  for (const plugin of plugins.values()) {
    await plugin.onBriefOrCheck?.({ root, personal }, api);
  }
}

export function propertyIssues(plugins, objects, api) {
  const issues = [];
  for (const { path, type, frontmatter } of objects) {
    for (const [name, properties] of Object.entries(frontmatter.plugins ?? {})) {
      const messages = plugins.get(name)?.validateProperties?.({ path, type, properties }, api) ?? [];
      for (const message of messages) issues.push({ path, message });
    }
  }
  return issues;
}
