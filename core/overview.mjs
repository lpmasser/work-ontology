import { isISODate } from './annotations.mjs';
import { isArchivedPath } from './engine.js';
import { withObjectUrl } from './links.mjs';

const CLOSED_STATUSES = new Set(['已满足', '不做']);
const DEFAULT_STATUSES = ['待澄清', '待决策', '已明确', '搁置'];
const PROJECT_LEVEL_MODULE_TITLE = '跨模块（项目级）';

function openStatuses(model) {
  const values = model?.objectTypes?.requirement?.properties?.status?.values;
  return Array.isArray(values) ? values.filter(status => !CLOSED_STATUSES.has(status)) : DEFAULT_STATUSES;
}

function dirOf(filePath) {
  const slash = filePath.lastIndexOf('/');
  return slash < 0 ? '' : filePath.slice(0, slash);
}

function moduleOf(requirementPath, project) {
  const reqDir = dirOf(requirementPath);
  const projectDir = project ? dirOf(project.path) : '';
  const relDir = projectDir && reqDir === projectDir
    ? ''
    : projectDir && reqDir.startsWith(`${projectDir}/`)
      ? reqDir.slice(projectDir.length + 1)
      : reqDir;
  const key = relDir === '需求'
    ? ''
    : relDir.endsWith('/需求')
      ? relDir.slice(0, -'/需求'.length)
      : relDir;
  return { key, title: key || PROJECT_LEVEL_MODULE_TITLE };
}

function updatedValue(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function updatedTime(value) {
  return isISODate(value) ? Date.parse(value) : -Infinity;
}

function compareRequirements(statusOrder) {
  return (a, b) => {
    const statusDiff = (statusOrder.get(a.status) ?? statusOrder.size)
      - (statusOrder.get(b.status) ?? statusOrder.size);
    if (statusDiff !== 0) return statusDiff;
    const timeA = updatedTime(a.updated);
    const timeB = updatedTime(b.updated);
    if (timeA !== timeB) return timeB - timeA;
    return a.title.localeCompare(b.title, 'zh-CN') || a.id.localeCompare(b.id);
  };
}

function compareModules(a, b) {
  if (!a.key && b.key) return 1;
  if (a.key && !b.key) return -1;
  return a.key.localeCompare(b.key, 'zh-CN');
}

function createProjectEntry(id, title, statuses) {
  return {
    id,
    title,
    totalCount: 0,
    statusCounts: Object.fromEntries(statuses.map(status => [status, 0])),
    modules: new Map(),
  };
}

export function buildOverview(index, { model, webUrl } = {}) {
  const statuses = openStatuses(model);
  const statusOrder = new Map(statuses.map((status, i) => [status, i]));
  const objectsById = new Map();
  for (const object of index.objects.values()) {
    objectsById.set(object.id, withObjectUrl(object, webUrl));
  }
  const objects = [...objectsById.values()];
  const projects = new Map(
    objects
      .filter(object => object.type === 'project')
      .map(project => [project.id, createProjectEntry(project.id, project.title, statuses)]),
  );

  for (const object of objects) {
    if (object.type !== 'requirement' || isArchivedPath(object.path)) continue;
    const status = object.frontmatter.status;
    if (CLOSED_STATUSES.has(status)) continue;

    const projectId = object.frontmatter.project_id;
    const projectObject = objectsById.get(projectId);
    // Keep requirements with an unresolved project visible; the index reports the broken reference in issues.
    if (!projects.has(projectId)) projects.set(projectId, createProjectEntry(projectId, projectId, statuses));
    const project = projects.get(projectId);

    const seenCapabilities = new Set();
    const capabilities = [];
    for (const targetId of Array.isArray(object.frontmatter.targets) ? object.frontmatter.targets : []) {
      if (seenCapabilities.has(targetId)) continue;
      const target = objectsById.get(targetId);
      if (!target || target.type !== 'capability') continue;
      seenCapabilities.add(targetId);
      capabilities.push({
        id: target.id,
        title: target.title,
        path: target.path,
        ...(target.url ? { url: target.url } : {}),
      });
    }

    const { key, title } = moduleOf(object.path, projectObject?.type === 'project' ? projectObject : null);
    if (!project.modules.has(key)) project.modules.set(key, { key, title, requirements: [] });
    project.modules.get(key).requirements.push({
      id: object.id,
      title: object.title,
      status,
      updated: updatedValue(object.frontmatter.updated),
      path: object.path,
      ...(object.url ? { url: object.url } : {}),
      capabilities,
    });
    project.totalCount++;
    project.statusCounts[status] = (project.statusCounts[status] ?? 0) + 1;
  }

  return {
    version: 4,
    references: Object.fromEntries(objects.map(({ id, title, path, url }) => [id, { title, path, ...(url ? { url } : {}) }])),
    projects: [...projects.values()]
      .sort((a, b) => a.title.localeCompare(b.title, 'zh-CN') || a.id.localeCompare(b.id))
      .map(({ modules, ...project }) => ({
        ...project,
        modules: [...modules.values()]
          .sort(compareModules)
          .map(group => ({
            ...group,
            requirements: group.requirements.sort(compareRequirements(statusOrder)),
          })),
      })),
    issues: index.issues,
  };
}
