import { t } from './i18n.js';
import { h, ic, clear } from './util.js';
import { Api } from './api.js';
import { S, on, bindApi, loadStore, loadStats, loadInstalled, updatesCount } from './state.js';
import { renderPair } from './views/pair.js';
import { player } from './audio.js';
import { visibleExtensions, extById, totalUnread, startChatWatcher } from './extensions.js';
import { renderDetail } from './views/app.js';
import * as home from './views/home.js';
import * as store from './views/store.js';
import * as installed from './views/installed.js';
import * as screen from './views/screen.js';
import * as files from './views/files.js';
import * as logs from './views/logs.js';
import * as terminal from './views/terminal.js';
import * as device from './views/device.js';
import * as esp from './views/esp.js';

window.CPZ_VERSION = '0.7.0';

const NAV = [
  { id: 'home', label: t('Início'), icon: 'home', view: home },
  { id: 'store', label: t('Loja'), icon: 'store', view: store },
  { id: 'installed', label: t('Instaladas'), icon: 'installed', view: installed },
  { id: 'screen', label: t('Ecrã'), icon: 'screen', view: screen },
  { id: 'files', label: t('Ficheiros'), icon: 'folder', view: files },
  { id: 'esp', label: 'ESP32', icon: 'chip', view: esp },
  { id: 'terminal', label: t('Terminal'), icon: 'terminal', view: terminal },
  { id: 'logs', label: 'Logs', icon: 'file', view: logs },
  { id: 'device', label: t('Dispositivo'), icon: 'device', view: device },
];
const MOBILE_TABS = ['home', 'store', 'installed', 'screen', 'more'];
const VIEWS = Object.fromEntries(NAV.map((n) => [n.id, n]));

// ───────── tema ─────────
const mqDark = matchMedia('(prefers-color-scheme: dark)');
const getTheme = () => localStorage.getItem('cpz.theme') || 'auto';
function applyTheme() {
  const th = getTheme();
  document.documentElement.dataset.theme = th === 'auto' ? (mqDark.matches ? 'dark' : 'light') : th;
}
function setTheme(th) { localStorage.setItem('cpz.theme', th); applyTheme(); paintThemeBtns(); }
mqDark.addEventListener('change', applyTheme);
applyTheme();

// ───────── layout (desktop / mobile) ─────────
const mqDesk = matchMedia('(min-width: 900px)');
const layout = () => (mqDesk.matches ? 'desktop' : 'mobile');

// ───────── token / ligação ─────────
function takeTokenFromHash() {
  const m = location.hash.match(/[#&]t=([^&]+)/);
  if (m) {
    localStorage.setItem('cpz.token', decodeURIComponent(m[1]));
    history.replaceState(null, '', '#/home');
  }
}

let shell, viewRoot, overlay, cleanup, overlayCleanup, base = null, cameFromInside = false;
const app = document.getElementById('app');

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, qs] = raw.split('?');
  const parts = path.split('/').filter(Boolean);
  return { name: parts[0] || 'home', arg: parts[1] ? decodeURIComponent(parts.slice(1).join('/')) : '', query: new URLSearchParams(qs || '') };
}

// ───────── shell ─────────
function navItem(n, active) {
  const count = n.id === 'installed' ? updatesCount() : n.id === 'chat' ? totalUnread() : 0;
  const badge = count ? h('span', { class: `nav-badge ${n.id === 'chat' ? 'nav-badge-chat' : ''}` }, count > 99 ? '99+' : count) : null;
  const label = typeof n.label === 'function' ? n.label() : n.label;
  return h('a', { class: `nav-item ${active ? 'on' : ''}`, href: `#/${n.id}`, 'data-id': n.id }, ic(n.icon, 19), h('span', null, label), badge);
}

// Lista do menu: as vistas fixas + as extensões disponíveis (depois do Ecrã)
function desktopNav() {
  const ext = visibleExtensions();
  const i = NAV.findIndex((n) => n.id === 'screen') + 1;
  return [...NAV.slice(0, i), ...ext, ...NAV.slice(i)];
}
function mobileTabs() {
  const chat = visibleExtensions().find((e) => e.id === 'chat');
  return chat ? ['home', 'store', 'chat', 'screen', 'more'] : MOBILE_TABS;
}
const MORE_PAGE = () => (mobileTabs().includes('installed') ? ['files', 'esp', 'terminal', 'logs', 'device'] : ['installed', 'files', 'esp', 'terminal', 'logs', 'device']);
function navDef(id) {
  return VIEWS[id] || extById(id) || { id: 'more', label: t('Mais'), icon: 'more' };
}

function themeBtn() {
  const th = getTheme();
  const next = { auto: 'light', light: 'dark', dark: 'auto' }[th];
  const labels = { auto: t('Tema automático'), light: t('Tema claro'), dark: t('Tema escuro') };
  return h('button', { class: 'btn icon-btn theme-btn', title: labels[th], 'aria-label': labels[th], onclick: () => setTheme(next) }, ic({ auto: 'auto', light: 'sun', dark: 'moon' }[th], 18));
}
function paintThemeBtns() { document.querySelectorAll('.theme-btn').forEach((b) => b.replaceWith(themeBtn())); }

function statusPill() {
  const st = S.api?.state || 'offline';
  const label = { online: t('Ligado'), connecting: t('A ligar…'), offline: t('Sem ligação'), unauthorized: t('Código inválido') }[st];
  return h('div', { class: `dev-pill st-${st}` },
    h('i', { class: 'dot' }),
    h('div', null, h('strong', null, S.sys?.hostname || t('CardputerZero')), h('span', null, st === 'online' ? (S.sys?.ip || location.hostname) : label)));
}

function buildShell() {
  const L = layout();
  S.layout = L;
  document.documentElement.dataset.layout = L;
  clear(app);
  viewRoot = h('main', { class: 'main', id: 'view' });
  overlay = h('div', { class: 'overlay', hidden: true });
  const banner = h('div', { class: 'conn-banner', hidden: true }, ic('wifi', 16), h('span', null, t('Sem ligação ao CPZ — a tentar de novo…')));
  if (L === 'desktop') {
    shell = h('div', { class: 'shell shell-d' },
      h('aside', { class: 'side' },
        h('div', { class: 'brand' }, h('span', { class: 'brand-mark' }, h('i'), h('b')), h('span', null, 'Black', h('b', null, 'Light'))),
        h('div', { class: 'pill-slot' }, statusPill()),
        h('nav', { class: 'nav' }, desktopNav().map((n) => navItem(n, false))),
        h('div', { class: 'side-foot' }, themeBtn(),
          h('a', { class: 'btn icon-btn support-btn', href: 'https://ko-fi.com/rwr0n1n', target: '_blank', rel: 'noopener', title: t('Apoiar o projeto'), 'aria-label': t('Apoiar o projeto') }, ic('heart', 18)),
          h('span', { class: 'spacer' }),
          h('span', { class: 'muted small mono' }, `v${window.CPZ_VERSION}`))),
      h('div', { class: 'main-wrap' }, banner, viewRoot),
      overlay);
  } else {
    shell = h('div', { class: 'shell shell-m' },
      h('header', { class: 'topbar' },
        h('div', { class: 'brand' }, h('span', { class: 'brand-mark' }, h('i'), h('b')), h('span', null, 'Black', h('b', null, 'Light'))),
        h('span', { class: 'spacer' }),
        h('div', { class: 'pill-slot' }, statusPill()),
        themeBtn()),
      banner,
      viewRoot,
      h('nav', { class: 'tabbar' }, mobileTabs().map((id) => navItem(navDef(id), false))),
      overlay);
  }
  app.append(shell);
  base = null;
}

function paintChrome() {
  const r = parseHash();
  const active = r.name === 'app' ? 'store' : ([...MORE_PAGE(), 'more'].includes(r.name) && S.layout === 'mobile') ? 'more' : r.name;
  const nav = shell?.querySelector('.nav, .tabbar');
  if (nav) {
    const ids = S.layout === 'desktop' ? desktopNav().map((n) => n.id) : mobileTabs();
    nav.replaceChildren(...ids.map((id) => navItem(navDef(id), id === active)));
  }
  shell?.querySelectorAll('.pill-slot').forEach((s) => s.replaceChildren(statusPill()));
  const banner = shell?.querySelector('.conn-banner');
  if (banner) banner.hidden = !(S.api && S.api.state === 'offline');
  paintAudioPill(r.name);
}

// ───────── som a tocar noutras páginas ─────────
function paintAudioPill(routeName = parseHash().name) {
  let pill = document.querySelector('.audio-pill');
  const show = player.on && routeName !== 'screen';
  if (!show) { pill?.remove(); return; }
  if (pill) return;
  pill = h('div', { class: 'audio-pill' },
    h('span', { class: 'eq' }, h('i'), h('i'), h('i')),
    h('span', null, t('Som do CPZ')),
    h('button', { class: 'btn btn-sm', onclick: () => { player.stop(); paintAudioPill(); } }, t('Parar')));
  document.body.append(pill);
}

// ───────── página "Mais" (mobile) ─────────
const more = {
  render(root) {
    const off = on('store', () => { if (base === 'more') more.paint(root); });
    more.paint(root);
    return off;
  },
  paint(root) {
    clear(root);
    root.append(h('div', { class: 'page' },
      h('div', { class: 'page-head' }, h('h1', null, t('Mais'))),
      h('div', { class: 'more-list' }, MORE_PAGE().map((id) => {
        const n = VIEWS[id];
        const sub = { installed: t('Apps no CPZ e atualizações'), files: t('Enviar e descarregar ficheiros'), terminal: t('Comandos no CPZ, com resultado que podes copiar'), logs: t('Mensagens do sistema em direto'), device: t('Wi-Fi, energia e aparência') }[id];
        return h('a', { class: 'more-item', href: `#/${id}` }, h('span', { class: 'more-ic' }, ic(n.icon, 20)),
          h('span', null, h('strong', null, n.label), h('small', { class: 'muted' }, sub)), ic('right', 18));
      }), h('button', { class: 'more-item', onclick: () => import('./bugreport.js').then((m) => m.openBugReport()) }, h('span', { class: 'more-ic' }, ic('bug', 20)),
        h('span', null, h('strong', null, t('Reportar um problema')), h('small', { class: 'muted' }, t('Vai para a lista de correções'))), ic('right', 18)),
      h('a', { class: 'more-item', href: 'https://ko-fi.com/rwr0n1n', target: '_blank', rel: 'noopener' }, h('span', { class: 'more-ic more-ic-heart' }, ic('heart', 20)),
        h('span', null, h('strong', null, t('Apoiar o projeto')), h('small', { class: 'muted' }, t('Pagar-me um café no Ko-fi'))), ic('link', 18)))));
  },
};

// ───────── router ─────────
function closeOverlay() {
  overlayCleanup?.(); overlayCleanup = null;
  overlay.hidden = true;
  overlay.classList.remove('in');
  clear(overlay);
  document.body.classList.remove('noscroll');
}

let renderSeq = 0;
function renderBase(name, query) {
  cleanup?.(); cleanup = null;
  viewRoot.scrollTop = 0;
  base = name;
  const ctx = { query, layout: S.layout, setTheme, getTheme, forget };
  const ext = extById(name);
  if (ext) {
    const seq = ++renderSeq;
    ext.load().then((mod) => { if (seq === renderSeq) cleanup = mod.render(viewRoot, ctx) || null; });
    return;
  }
  renderSeq++;
  const v = name === 'more' ? more : VIEWS[name]?.view || home;
  cleanup = v.render(viewRoot, ctx) || null;
}

function route() {
  if (!S.api || S.api.state === 'unauthorized') return;
  const r = parseHash();
  if (r.name === 'app') {
    if (S.layout === 'desktop') {
      if (!base) renderBase('store', new URLSearchParams());
      overlayCleanup?.();
      clear(overlay);
      const panel = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true' });
      const closeBtn = h('button', { class: 'btn icon-btn sheet-close', 'aria-label': t('Fechar'), onclick: leaveDetail }, ic('x', 20));
      overlay.append(h('div', { class: 'sheet-backdrop', onclick: leaveDetail }), h('div', { class: 'sheet-wrap' }, closeBtn, panel));
      overlay.hidden = false;
      requestAnimationFrame(() => overlay.classList.add('in'));
      document.body.classList.add('noscroll');
      overlayCleanup = renderDetail(panel, r.arg, { layout: 'desktop', onClose: leaveDetail });
      panel.scrollTop = 0;
      overlay.querySelector('.sheet-wrap').scrollTop = 0;
    } else {
      closeOverlay();
      cleanup?.();
      viewRoot.scrollTop = 0;
      window.scrollTo(0, 0);
      cleanup = renderDetail(viewRoot, r.arg, { layout: 'mobile', onClose: leaveDetail });
      base = 'app';
    }
  } else {
    const wasOverlay = !overlay.hidden;
    closeOverlay();
    if (!(wasOverlay && base === r.name)) renderBase(r.name, r.query);
  }
  paintChrome();
}

function leaveDetail() {
  if (cameFromInside) history.back();
  else location.hash = '#/store';
}

addEventListener('hashchange', (e) => {
  cameFromInside = !!e.oldURL && e.oldURL.includes('#/') && !e.oldURL.includes('#/app/');
  if (parseHash().name !== 'app') cameFromInside = false;
  route();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !overlay?.hidden && !document.querySelector('.lightbox, .dialog-wrap')) leaveDetail();
});

function forget() {
  localStorage.removeItem('cpz.token');
  location.hash = '';
  location.reload();
}

// ───────── arranque ─────────
function start() {
  takeTokenFromHash();
  const token = localStorage.getItem('cpz.token');
  if (!token) {
    renderPair(app, { onToken: (tok) => { localStorage.setItem('cpz.token', tok); history.replaceState(null, '', '#/home'); location.reload(); } });
    return;
  }
  const api = new Api(location.origin, token);
  bindApi(api);
  buildShell();
  let first = true;
  api.addEventListener('state', async (e) => {
    if (e.detail === 'unauthorized') {
      cleanup?.(); closeOverlay();
      renderPair(app, { reason: 'unauthorized', onToken: (tok) => { localStorage.setItem('cpz.token', tok); location.reload(); } });
      return;
    }
    paintChrome();
    if (e.detail === 'online') {
      api.call('sys.info').then((i) => { S.sys = i; paintChrome(); }).catch(() => {});
      loadInstalled();
      if (first) { first = false; loadStore().then(loadStats); setInterval(loadStats, 30 * 60e3); route(); }
    }
  });
  on('installed', paintChrome);
  on('store', paintChrome);
  on('chat-unread', paintChrome);
  on('installed', () => startChatWatcher());
  on('audio', () => paintAudioPill());
  on('sys', () => shell?.querySelectorAll('.pill-slot').forEach((s) => s.replaceChildren(statusPill())));
  mqDesk.addEventListener('change', () => { buildShell(); route(); });
  if (!location.hash || location.hash === '#') history.replaceState(null, '', '#/home');
  api.connect();
  // Mostra já a vista (com dados em cache) enquanto liga
  setTimeout(() => { if (first) route(); }, 2500);
}

if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

start();
