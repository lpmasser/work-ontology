import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { configPath, currentRuntime, findExecutable } from '../core/runtime.mjs';
import { loadVault } from '../core/vault.mjs';
import { isArchivedPath, isUnfinishedWork } from '../core/engine.js';
import { alive, json, lease, save } from '../sync/git.mjs';

export function pluginApis(plugins, cli, originalPath, repositories) {
  const shared = {
    runtime: Object.freeze({ node: currentRuntime().node, cli }),
    repositories: Object.freeze(repositories.map(({ root }) => Object.freeze({ root }))),
    findExecutable: name => findExecutable(name, originalPath.split(path.delimiter)),
    loadObjects: async root => [...(await loadVault(root)).index.objects.values()],
    isActiveWork: object => isUnfinishedWork(object) && !isArchivedPath(object.path),
    isProcessAlive: alive,
    lease,
    readJson: json,
    writeJson: save,
  };
  const dataRoot = path.join(path.dirname(configPath()), 'plugins');
  return new Map([...plugins.keys()].map(name => [name, Object.freeze({ ...shared, dataDir: path.join(dataRoot, name) })]));
}

export async function loadPlugins(config, builtinCommands) {
  const commands = new Map();
  const plugins = new Map();
  if (config === undefined) return { commands, plugins };
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('配置错误：plugins 必须是插件名到入口绝对路径的映射');
  }
  for (const [name, file] of Object.entries(config)) {
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(name) || typeof file !== 'string' || !path.isAbsolute(file)) {
      throw new Error(`配置错误：plugins.${name} 需要由小写字母、数字、下划线或连字符组成的插件名和入口绝对路径`);
    }
    const { default: plugin } = await import(pathToFileURL(file).href);
    plugins.set(name, plugin);
    for (const [command, definition] of Object.entries(plugin.commands ?? {})) {
      if (builtinCommands.has(command) || commands.has(command)) {
        throw new Error(`配置错误：插件 ${name} 的命令 ${command} 已存在`);
      }
      commands.set(command, { ...definition, pluginName: name });
    }
  }
  return { commands, plugins };
}

export async function onBriefOrCheck(plugins, apis) {
  for (const [name, plugin] of plugins) {
    const api = apis.get(name);
    await plugin.onBriefOrCheck?.({ repositories: api.repositories }, api);
  }
}

export function propertyIssues(plugins, objects, apis) {
  const issues = [];
  for (const { path, type, frontmatter } of objects) {
    for (const [name, properties] of Object.entries(frontmatter.plugins ?? {})) {
      const messages = plugins.get(name)?.validateProperties?.({ path, type, properties }, apis.get(name)) ?? [];
      for (const message of messages) issues.push({ path, message });
    }
  }
  return issues;
}
