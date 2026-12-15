// 作品集侧栏：项目、发布记录、稿件缩略图入口
import { PRESETS } from './presets.js';
import {
  addRelease,
  createProject,
  createVariantFromRelease,
  duplicateVariant,
  openVariant,
  renameProject,
  renameVariant,
  updateProjectBrand,
  updateProjectPersonal,
} from './persistence.js';

const escapeHtml = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

const presetOptions = (selected) =>
  Object.entries(PRESETS)
    .map(
      ([key, preset]) =>
        `<option value="${escapeHtml(key)}" ${key === selected ? 'selected' : ''}>${escapeHtml(preset.name)}</option>`
    )
    .join('');

let mount = null;
let data = { projects: [], activeProjectId: null, activeVariantId: null };
let expandedProjectId = null;
let lastActiveProjectId = null;
let lastRendered = '';

export function initPortfolioPanel({ root }) {
  mount = root;
  mount.addEventListener('click', onRootClick);
  mount.addEventListener('change', onRootChange);
  return { update };
}

function update(next) {
  data = next || data;
  if (data.activeProjectId && data.activeProjectId !== lastActiveProjectId) {
    expandedProjectId = data.activeProjectId;
    lastActiveProjectId = data.activeProjectId;
  }
  render();
}

function projectOf(projectId) {
  return data.projects.find((p) => p.projectId === projectId) || null;
}

function render() {
  if (!mount) return;
  const active = projectOf(expandedProjectId) || projectOf(data.activeProjectId);
  const signature = JSON.stringify({ projects: data.projects, active: active?.projectId, draft: data.activeVariantId });
  if (signature === lastRendered) return;
  lastRendered = signature;

  const projectItems = data.projects
    .map((project) => {
      const isActive = active?.projectId === project.projectId;
      return `
        <div class="pf-project ${isActive ? 'active' : ''}" data-project="${escapeHtml(project.projectId)}">
          <span class="pf-project-name">${escapeHtml(project.name)}</span>
          <span class="pf-project-count">${project.variants.length} 稿</span>
        </div>`;
    })
    .join('');

  mount.innerHTML = `
    <div class="pf-head">
      <span>作品集</span>
      <button class="btn btn-sm" data-action="new-project">+ 新建项目</button>
    </div>
    <div class="pf-list">${projectItems || '<div class="pf-empty">还没有项目</div>'}</div>
    <div class="pf-detail">${active ? projectDetail(active) : '<div class="pf-empty">选择左侧项目查看发布记录与稿件</div>'}</div>
    <div class="pf-form hidden" id="newProjectForm">
      <div class="pf-form-title">新建项目</div>
      <input type="text" id="newProjectName" placeholder="项目名称，例如：极北雪岛" />
      <select id="newProjectPreset">${presetOptions(Object.keys(PRESETS)[0])}</select>
      <div class="pf-form-actions">
        <button class="btn btn-sm btn-primary" data-action="create-project">创建</button>
        <button class="btn btn-sm" data-action="cancel-project">取消</button>
      </div>
    </div>
  `;
  mount.querySelector('#newProjectForm')?.classList.add('hidden');
}

function projectDetail(project) {
  const activeVariant = data.activeVariantId;
  const brand = project.brand || {};
  const personal = project.personal || {};
  const releases = project.releases || [];
  const releaseRows = releases
    .map(
      (release) => `
      <div class="pf-release">
        <div class="pf-release-main">
          <span class="pf-release-name">${escapeHtml(release.name)}</span>
          <span class="pf-release-preset">${escapeHtml(PRESETS[release.presetKey]?.name || release.presetKey || '自定义')}</span>
        </div>
        <button class="btn btn-sm" data-action="variant-from-release"
          data-project="${escapeHtml(project.projectId)}" data-release="${escapeHtml(release.releaseId)}">新建稿件</button>
      </div>`
    )
    .join('');

  const variantCards = project.variants
    .map((variant) => {
      const isActive = variant.variantId === activeVariant;
      const thumb = variant.thumbUrl
        ? `<img src="${escapeHtml(variant.thumbUrl)}" alt="${escapeHtml(variant.name)}" loading="lazy" />`
        : '<span class="pf-thumb-empty">无缩略图</span>';
      const size = variant.width && variant.height ? `${variant.width}×${variant.height}` : '';
      return `
      <div class="pf-variant ${isActive ? 'active' : ''}" data-project="${escapeHtml(project.projectId)}" data-variant="${escapeHtml(variant.variantId)}">
        <button class="pf-thumb" data-action="open-variant" title="打开继续编辑">${thumb}</button>
        <div class="pf-variant-meta">
          <span class="pf-variant-name">${escapeHtml(variant.name)}</span>
          <span class="pf-variant-sub">R${variant.revision} · ${escapeHtml(variant.activeAspect || '')} ${escapeHtml(size)}</span>
        </div>
        <div class="pf-variant-actions">
          <button class="btn btn-sm" data-action="open-variant" data-project="${escapeHtml(project.projectId)}" data-variant="${escapeHtml(variant.variantId)}" title="继续编辑">打开</button>
          <button class="btn btn-sm" data-action="duplicate-variant" data-project="${escapeHtml(project.projectId)}" data-variant="${escapeHtml(variant.variantId)}" title="复制一份">复制</button>
          <button class="btn btn-sm" data-action="rename-variant" data-project="${escapeHtml(project.projectId)}" data-variant="${escapeHtml(variant.variantId)}" title="重命名">改</button>
        </div>
      </div>`;
    })
    .join('');

  return `
    <div class="pf-section">
      <div class="pf-section-head">
        <span>${escapeHtml(project.name)}</span>
        <button class="btn btn-sm" data-action="rename-project" data-project="${escapeHtml(project.projectId)}">重命名</button>
      </div>
      <div class="pf-field"><label>项目品牌</label>
        <input type="text" data-brand="name" data-project="${escapeHtml(project.projectId)}" value="${escapeHtml(brand.name)}" placeholder="左上标题" />
      </div>
      <div class="pf-field-row">
        <input type="text" data-brand="badge" data-project="${escapeHtml(project.projectId)}" value="${escapeHtml(brand.badge)}" placeholder="角标" />
        <input type="text" data-brand="kicker" data-project="${escapeHtml(project.projectId)}" value="${escapeHtml(brand.kicker)}" placeholder="右上眉标" />
      </div>
      <div class="pf-field-row">
        <input type="text" data-brand="watermark" data-project="${escapeHtml(project.projectId)}" value="${escapeHtml(brand.watermark)}" placeholder="背景大字" />
        <input type="text" data-brand="scanTag" data-project="${escapeHtml(project.projectId)}" value="${escapeHtml(brand.scanTag)}" placeholder="扫描标" />
      </div>
      <div class="pf-hint">项目品牌只影响之后新建的稿件；已有稿件保留自己的文案。</div>
    </div>

    <div class="pf-section">
      <div class="pf-section-head"><span>个人标志</span></div>
      <div class="pf-field-row">
        <input type="text" data-personal="author" data-project="${escapeHtml(project.projectId)}" value="${escapeHtml(personal.author)}" placeholder="作者" />
        <input type="text" data-personal="authorRole" data-project="${escapeHtml(project.projectId)}" value="${escapeHtml(personal.authorRole)}" placeholder="身份" />
      </div>
      <div class="pf-hint">个人标志与项目品牌分开保存，新稿件会带入当前个人署名。</div>
    </div>

    <div class="pf-section">
      <div class="pf-section-head"><span>发布记录</span></div>
      ${releaseRows || '<div class="pf-empty">还没有发布记录</div>'}
      <div class="pf-release-form">
        <input type="text" id="releaseName" placeholder="发布记录名称，例如：首曝" />
        <select id="releasePreset">${presetOptions(Object.keys(PRESETS)[0])}</select>
        <button class="btn btn-sm" data-action="add-release" data-project="${escapeHtml(project.projectId)}">添加发布记录</button>
      </div>
    </div>

    <div class="pf-section">
      <div class="pf-section-head"><span>稿件</span><span class="pf-hint">${project.variants.length} 份</span></div>
      ${variantCards || '<div class="pf-empty">从发布记录新建第一份稿件</div>'}
    </div>
  `;
}

function onRootClick(event) {
  const target = event.target.closest('[data-action], .pf-project');
  if (!target) return;
  const action = target.dataset.action;

  if (!action && target.classList.contains('pf-project')) {
    expandedProjectId = target.dataset.project;
    render();
    return;
  }

  const projectId = target.dataset.project || target.closest('.pf-variant')?.dataset.project;
  const variantId = target.dataset.variant || target.closest('.pf-variant')?.dataset.variant;

  switch (action) {
    case 'new-project':
      mount.querySelector('#newProjectForm')?.classList.remove('hidden');
      mount.querySelector('#newProjectName')?.focus();
      break;
    case 'cancel-project':
      mount.querySelector('#newProjectForm')?.classList.add('hidden');
      break;
    case 'create-project': {
      const name = (mount.querySelector('#newProjectName')?.value || '').trim();
      const presetKey = mount.querySelector('#newProjectPreset')?.value || Object.keys(PRESETS)[0];
      if (!name) {
        mount.querySelector('#newProjectName')?.focus();
        return;
      }
      createProject({ name, presetKey }).then((project) => {
        if (project) {
          expandedProjectId = project.projectId;
          mount.querySelector('#newProjectForm')?.classList.add('hidden');
        }
      });
      break;
    }
    case 'rename-project': {
      const project = projectOf(projectId);
      const name = window.prompt('项目名称', project?.name || '');
      if (name && name.trim()) renameProject(projectId, name.trim());
      break;
    }
    case 'add-release': {
      const name = (mount.querySelector('#releaseName')?.value || '').trim();
      const presetKey = mount.querySelector('#releasePreset')?.value || Object.keys(PRESETS)[0];
      if (!name) {
        mount.querySelector('#releaseName')?.focus();
        return;
      }
      addRelease(projectId, { name, presetKey }).then(() => {
        const input = mount.querySelector('#releaseName');
        if (input) input.value = '';
      });
      break;
    }
    case 'variant-from-release': {
      const releaseId = target.dataset.release;
      const project = projectOf(projectId);
      const release = (project?.releases || []).find((r) => r.releaseId === releaseId);
      if (release) createVariantFromRelease(projectId, release);
      break;
    }
    case 'open-variant':
      openVariant(projectId, variantId);
      break;
    case 'duplicate-variant':
      duplicateVariant(projectId, variantId);
      break;
    case 'rename-variant': {
      const project = projectOf(projectId);
      const variant = (project?.variants || []).find((v) => v.variantId === variantId);
      const name = window.prompt('稿件名称', variant?.name || '');
      if (name && name.trim()) renameVariant(projectId, variantId, name.trim());
      break;
    }
    default:
      break;
  }
}

function onRootChange(event) {
  const field = event.target;
  const projectId = field.dataset.project;
  if (!projectId) return;
  if (field.dataset.brand) {
    const project = projectOf(projectId);
    const brand = { ...(project?.brand || {}), [field.dataset.brand]: field.value.trim() };
    updateProjectBrand(projectId, brand);
  } else if (field.dataset.personal) {
    const project = projectOf(projectId);
    const personal = { ...(project?.personal || {}), [field.dataset.personal]: field.value.trim() };
    updateProjectPersonal(projectId, personal);
  }
}
