import { toApp } from './catalog.js';
import { toast, h, ic, dialog } from './util.js';
import { t } from './i18n.js';

// Estado global da app + pequeno barramento de eventos
export const S = {
  api: null,
  apps: [],                 // apps da loja (normalizadas)
  byPkg: new Map(),
  storeState: 'idle',       // idle | loading | ready | error
  installed: new Map(),     // pkg -> {version, update, latest, name, size}
  progress: new Map(),      // pkg -> {stage, pct, msg}
  espJob: null,             // trabalho ESP32 em curso (descarregar, flashar, backup)
  sys: null,
  cpuHist: [],
  layout: 'desktop',
};

const bus = new EventTarget();
export const on = (name, fn) => {
  const f = (e) => fn(e.detail);
  bus.addEventListener(name, f);
  return () => bus.removeEventListener(name, f);
};
export const emit = (name, detail) => bus.dispatchEvent(new CustomEvent(name, { detail }));

// ── cache local (IndexedDB) para o catálogo ──
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('cpz-companion', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function kvGet(k) {
  try {
    const db = await idb();
    return await new Promise((res) => {
      const q = db.transaction('kv').objectStore('kv').get(k);
      q.onsuccess = () => res(q.result);
      q.onerror = () => res(undefined);
    });
  } catch { return undefined; }
}
async function kvSet(k, v) {
  try {
    const db = await idb();
    db.transaction('kv', 'readwrite').objectStore('kv').put(v, k);
  } catch { /* sem cache */ }
}

function setApps(list) {
  S.apps = list.map(toApp).filter((a) => a.pkg);
  S.byPkg = new Map(S.apps.map((a) => [a.pkg, a]));
  applyStats();
  S.storeState = 'ready';
  emit('store');
}

export async function loadStore(force = false) {
  if (S.storeState === 'loading') return;
  const cached = await kvGet('registry');
  if (cached && !S.apps.length) setApps(cached.apps);
  S.storeState = S.apps.length ? 'ready' : 'loading';
  emit('store');
  try {
    if (force) await S.api.call('store.refresh', {}, 60000).catch(() => {});
    const headers = cached?.etag && !force ? { 'If-None-Match': cached.etag } : {};
    const r = await fetch(S.api.url('/api/registry'), { headers, cache: 'no-store' });
    if (r.status === 304) { S.storeState = 'ready'; emit('store'); return; }
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();
    setApps(data.apps || []);
    kvSet('registry', { etag: r.headers.get('ETag'), apps: data.apps || [] });
  } catch (e) {
    if (!S.apps.length) { S.storeState = 'error'; emit('store'); }
    console.warn('loja', e);
  }
}

// Downloads por app (GitHub Releases), calculados no CPZ
S.stats = null;
function applyStats() {
  const m = S.stats?.apps || {};
  for (const a of S.apps) {
    const v = m[a.pkg];
    a.dl = v ? v[0] : null;
    a.week = v ? v[1] : null;
  }
}
export async function loadStats() {
  try {
    if (!S.stats) {
      const cached = await kvGet('stats');
      if (cached) { S.stats = cached; applyStats(); emit('store'); }
    }
    const st = await S.api.call('store.stats');
    S.stats = st;
    kvSet('stats', st);
    applyStats();
    emit('store');
  } catch (e) { console.warn('estatísticas', e); }
}
export const hasStats = () => S.apps.some((a) => a.dl != null);
export const hasTrend = () => S.apps.some((a) => a.week != null);

export async function loadInstalled() {
  try {
    const list = await S.api.call('apps.list');
    S.installed = new Map(list.map((x) => [x.package, x]));
    emit('installed');
  } catch (e) { console.warn('instaladas', e); }
}

export function updatesCount() {
  let n = 0;
  for (const v of S.installed.values()) if (v.update) n++;
  return n;
}

export function bindApi(api) {
  S.api = api;
  api.on('apps.progress', (p) => {
    const app = S.byPkg.get(p.package);
    const name = app?.title || p.package;
    if (p.stage === 'done' || p.stage === 'removed') {
      S.progress.delete(p.package);
      loadInstalled();
      toast(p.stage === 'done' ? t('{name} instalada', { name }) : t('{name} removida', { name }), 'ok');
    } else if (p.stage === 'error') {
      S.progress.delete(p.package);
      import('./bugreport.js').then((m) => m.errorToast(`${name}: ${p.msg}`, `Install failed: ${p.package}`));
    } else {
      S.progress.set(p.package, p);
    }
    emit('progress', p);
  });
  api.on('esp.progress', (p) => {
    const end = ['done', 'error', 'cancelled'].includes(p.stage);
    S.espJob = end ? null : p;
    if (p.stage === 'done') {
      const msg = { download: t('{label}: descarregado'), flash: t('{label}: flashado com sucesso'), backup: t('Backup guardado'), restore: t('Backup restaurado'), sdsend: t('{label}: enviado para o cartão SD') }[p.kind];
      if (msg) toast(msg.replace('{label}', p.label || '') + (p.kind === 'download' && p.msg ? ` → ${p.msg}` : ''), 'ok', p.kind === 'download' ? 9000 : 5000);
    } else if (p.stage === 'error') {
      import('./bugreport.js').then((m) => m.errorToast(`${p.label || 'ESP32'}: ${p.msg}`, `ESP32 ${p.kind} failed`));
    }
    emit('espjob', p);
  });
  api.on('sys.info', (info) => {
    S.sys = info;
    if (info.cpu != null) {
      S.cpuHist.push(info.cpu);
      if (S.cpuHist.length > 60) S.cpuHist.shift();
    }
    emit('sys');
  });
}

// Operações que precisam de root (instalar/remover apps, Wi-Fi, energia).
// O CPZ usa o sudo normal do sistema: se pedir palavra-passe, perguntamos
// aqui. Fica só na memória do CPZ durante 10 minutos, nunca no disco.
export class Cancelled extends Error {}
async function askPassword(bad) {
  const input = h('input', { class: 'input', type: 'password', autocomplete: 'current-password', 'aria-label': t('Palavra-passe') });
  const user = S.sys?.user || 'cpz';
  const body = h('div', { class: 'stack' },
    h('p', { class: 'muted' }, t('Para instalar apps, mudar de Wi-Fi ou desligar, o CPZ pede a palavra-passe do utilizador {user}.', { user })),
    h('label', { class: 'field' }, h('span', null, t('Palavra-passe')), input),
    bad ? h('p', { class: 'form-err' }, t('Palavra-passe errada. Tenta outra vez.')) : null,
    h('p', { class: 'muted small' }, ic('lock', 13), ' ', t('Fica só na memória do CPZ durante 10 minutos e nunca é gravada.')));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') body.closest('.dialog').querySelector('.btn.primary').click(); });
  const ok = await dialog({ title: t('Palavra-passe do CPZ'), body, actions: [{ label: t('Cancelar'), value: false }, { label: t('Confirmar'), kind: 'primary', value: true }] });
  return ok ? input.value : null;
}
export async function privCall(m, p = {}, timeout) {
  try { return await S.api.call(m, p, timeout); }
  catch (e) {
    if (e.message !== 'need_password' && e.message !== 'bad_password') throw e;
    let bad = e.message === 'bad_password';
    for (;;) {
      const pw = await askPassword(bad);
      if (pw == null) throw new Cancelled(t('Cancelado'));
      try { return await S.api.call(m, { ...p, sudo_pw: pw }, timeout); }
      catch (e2) { if (e2.message !== 'bad_password') throw e2; bad = true; }
    }
  }
}

// O que o CPZ tem de hardware (câmara…). Pedido uma vez e guardado.
let capsP = null;
export function hwCaps() {
  if (!capsP) capsP = S.api.call('hw.caps').catch(() => { capsP = null; return null; });
  return capsP;
}

// Avisa se a app pede hardware que este CPZ não tem. Devolve false se o utilizador desistir.
async function confirmHardware(pkg) {
  const app = S.byPkg.get(pkg);
  if (!app?.perms?.camera || S.installed.has(pkg)) return true;      // só em instalações novas
  const caps = await hwCaps();
  if (!caps || caps.camera) return true;
  const body = h('div', { class: 'stack' },
    h('p', null, t('Esta app usa a câmara e este CPZ não tem nenhuma (não encontrei uma câmara no sistema).')),
    h('p', { class: 'muted small' }, t('Vai instalar na mesma, mas as funções que dependem da câmara não vão funcionar.')));
  return !!(await dialog({ title: t('{name} precisa de câmara', { name: app.title }), body,
    actions: [{ label: t('Cancelar'), value: false }, { label: t('Instalar mesmo assim'), kind: 'primary', value: true }] }));
}

export async function installApp(pkg) {
  if (S.progress.has(pkg)) return;
  if (!(await confirmHardware(pkg))) return;
  S.progress.set(pkg, { package: pkg, stage: 'queued', pct: 0, msg: 'A preparar…' });
  emit('progress', { package: pkg });
  try { await privCall('apps.install', { package: pkg }); }
  catch (e) { S.progress.delete(pkg); emit('progress', { package: pkg }); if (!(e instanceof Cancelled)) import('./bugreport.js').then((m) => m.errorToast(e.message, `Install failed: ${pkg}`)); }
}

export async function removeApp(pkg) {
  if (S.progress.has(pkg)) return;                 // já há uma operação em curso: ignora cliques repetidos
  S.progress.set(pkg, { package: pkg, stage: 'remove', pct: 0, msg: 'A remover…' });
  emit('progress', { package: pkg });
  try { await privCall('apps.remove', { package: pkg }, 300000); }
  catch (e) {
    S.progress.delete(pkg); emit('progress', { package: pkg });
    if (!(e instanceof Cancelled)) import('./bugreport.js').then((m) => m.errorToast(e.message, `Remove failed: ${pkg}`));
  }
}
