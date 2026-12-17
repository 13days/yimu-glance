// 入口：视图切换 + 全局搜索分发 + 存储变更广播

import { $, closeMenu, toast } from './ui-common.js';
import { STORAGE_KEY, ALIAS_KEY, VISITS_KEY, KEEP_KEY, SETTINGS_KEY, loadSettings, saveSettings } from './shared.js';
import { initTabsView, setTabsQuery, onAliasChanged, onKeepChanged, navigateTabs } from './view-tabs.js';
import { initCollectionView, setCollectionQuery, onCollectionStorageChanged } from './view-collection.js';
import { initRecentView, setRecentQuery, onRecentAliasChanged, onVisitsChanged } from './view-recent.js';

let view = 'tabs';
const searchEl = $('#search');
const defaultBrand = $('#brand').textContent;

init();

async function init() {
  const picker = $('#theme');
  const header = $('header');
  const foldButton = $('#header-fold');
  const searchButton = $('#header-search');
  function showFoldedSearch(open) {
    header.classList.toggle('search-open', open);
    searchButton.setAttribute('aria-expanded', String(open));
  }
  function focusSearch() {
    if (header.classList.contains('header-collapsed')) showFoldedSearch(true);
    searchEl.focus();
    searchEl.select();
  }
  function applyHeaderCollapsed(collapsed) {
    if (collapsed === header.classList.contains('header-collapsed')) return;
    header.classList.toggle('header-collapsed', collapsed);
    showFoldedSearch(false);
    foldButton.setAttribute('aria-expanded', String(!collapsed));
    foldButton.title = collapsed ? '展开顶部' : '向上收起顶部';
    foldButton.setAttribute('aria-label', foldButton.title);
  }
  foldButton.addEventListener('click', () => {
    const collapsed = !header.classList.contains('header-collapsed');
    applyHeaderCollapsed(collapsed);
    saveSettings({ headerCollapsed: collapsed }).catch(() => toast('未能保存顶部收起状态'));
  });
  searchButton.addEventListener('click', () => {
    if (header.classList.contains('search-open')) showFoldedSearch(false);
    else focusSearch();
  });
  function applyTheme(theme) {
    picker.value = theme || 'system';
    if (picker.selectedIndex < 0) picker.value = 'system';
    document.documentElement.dataset.theme = picker.value;
    picker.parentElement.title = `外观主题：${picker.selectedOptions[0].textContent}`;
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[SETTINGS_KEY]) return;
    const settings = changes[SETTINGS_KEY].newValue || {};
    applyTheme(settings.theme);
    applyHeaderCollapsed(settings.headerCollapsed === true);
  });
  picker.addEventListener('change', () => {
    applyTheme(picker.value);
    saveSettings({ theme: picker.value }).catch(() => toast('未能保存外观，下次打开后请重新选择'));
  });
  $('#nav-tabs').addEventListener('click', () => switchView('tabs'));
  $('#nav-recent').addEventListener('click', () => switchView('recent'));
  $('#nav-coll').addEventListener('click', () => switchView('coll'));

  let timer;
  searchEl.addEventListener('input', () => {
    updateOpenHint();
    clearTimeout(timer);
    timer = setTimeout(() => dispatchQuery(searchEl.value.trim()), 120);
  });
  searchEl.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return; // 输入法组合态按键忽略
    if (e.key === 'Escape') {
      searchEl.value = '';
      updateOpenHint();
      dispatchQuery('');
      if (header.classList.contains('search-open')) {
        showFoldedSearch(false);
        searchButton.focus();
      }
    } else if (e.key === 'Enter') {
      const url = urlFromInput(searchEl.value);
      if (url) {
        e.preventDefault();
        openFromSearch(url);
      }
    } else if (e.key === 'ArrowDown' && view === 'tabs') {
      e.preventDefault();
      $('#t-list').focus();
    }
  });
  $('#open-hint').addEventListener('click', () => {
    const url = $('#open-hint').dataset.url;
    if (url) openFromSearch(url);
  });

  // IDE 习惯：/ 或 Cmd/Ctrl+F 聚焦搜索；Alt+← / Alt+→ 按访问顺序跨标签页后退 / 前进
  document.addEventListener('keydown', (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
    if ((e.key === '/' && !typing && !e.metaKey && !e.ctrlKey)
      || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f')) {
      e.preventDefault();
      focusSearch();
    } else if (e.altKey && !e.metaKey && !e.ctrlKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !typing) {
      e.preventDefault();
      navigateTabs(e.key === 'ArrowLeft' ? -1 : 1);
    }
  });

  const settings = await loadSettings();
  applyTheme(settings.theme);
  applyHeaderCollapsed(settings.headerCollapsed === true);
  await Promise.all([initTabsView(), initCollectionView(), initRecentView(), initBrand(settings)]);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[STORAGE_KEY]) onCollectionStorageChanged();
    if (changes[ALIAS_KEY]) {
      onAliasChanged();
      onRecentAliasChanged();
    }
    if (changes[VISITS_KEY]) onVisitsChanged();
    if (changes[KEEP_KEY]) onKeepChanged();
  });
}

function switchView(v) {
  view = v;
  closeMenu();
  $('#nav-tabs').classList.toggle('active', v === 'tabs');
  $('#nav-recent').classList.toggle('active', v === 'recent');
  $('#nav-coll').classList.toggle('active', v === 'coll');
  $('#view-tabs').classList.toggle('hidden', v !== 'tabs');
  $('#t-compact').classList.toggle('hidden', v !== 'tabs'); // 收缩按钮只在标签页视图显示
  $('#view-recent').classList.toggle('hidden', v !== 'recent');
  $('#view-coll').classList.toggle('hidden', v !== 'coll');
  dispatchQuery(searchEl.value.trim());
}

function dispatchQuery(q) {
  if (view === 'tabs') setTabsQuery(q);
  else if (view === 'recent') setRecentQuery(q);
  else setCollectionQuery(q);
}

/* ------- 搜索框直接打开链接（omnibox 风格） ------- */

// 输入内容长得像 URL 时返回可打开的完整地址，否则 null
function urlFromInput(q) {
  q = q.trim();
  if (!q || /\s/.test(q)) return null;
  try {
    if (/^https?:\/\/\S+$/i.test(q)) return new URL(q).href;
    const bare = /^localhost(:\d+)?(\/\S*)?$/i.test(q)
      || /^(\d{1,3}\.){3}\d{1,3}(:\d+)?(\/\S*)?$/.test(q)
      || /^[\w-]+(\.[\w-]+)*\.[a-z]{2,}(:\d+)?(\/\S*)?$/i.test(q);
    if (bare) return new URL('https://' + q).href;
  } catch { /* 非法 URL */ }
  return null;
}

function updateOpenHint() {
  const hint = $('#open-hint');
  const url = urlFromInput(searchEl.value);
  if (url) {
    hint.textContent = `↗ 回车在新标签页打开：${url.replace(/^https?:\/\//i, '')}`;
    hint.dataset.url = url;
    hint.classList.remove('hidden');
  } else {
    hint.classList.add('hidden');
    delete hint.dataset.url;
  }
}

async function openFromSearch(url) {
  await chrome.tabs.create({ url });
  searchEl.value = '';
  updateOpenHint();
  dispatchQuery('');
  toast('已在新标签页打开');
}

function initBrand(settings) {
  applyBrand(settings.brandName);
  $('#brand').addEventListener('dblclick', startBrandEdit);
}

function applyBrand(name) {
  document.title = name || defaultBrand;
  $('#brand').textContent = document.title;
}

function startBrandEdit() {
  const brand = $('#brand');
  if (brand.querySelector('input')) return;
  const brandName = brand.textContent;
  const input = document.createElement('input');
  input.className = 'brand-input';
  input.maxLength = 12;
  input.value = brandName;
  brand.textContent = '';
  brand.appendChild(input);
  input.focus();
  input.select();
  let done = false;
  const commit = async () => {
    if (done) return;
    done = true;
    const name = input.value.trim();
    applyBrand(name);
    try {
      await saveSettings({ brandName: name });
      toast(`已改名「${name || defaultBrand}」`);
    } catch {
      applyBrand(brandName);
      toast('保存失败，已恢复原名称');
    }
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') commit();
    else if (e.key === 'Escape') {
      done = true;
      applyBrand(brandName);
    }
  });
  input.addEventListener('blur', commit);
}
