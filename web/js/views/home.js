import { t } from '../i18n.js';
import { h, ic, clear, fmtBytes, fmtUptime, fmtNum, confirmDialog, toast } from '../util.js';
import { S, on, updatesCount, installApp } from '../state.js';
import { appIcon, bar } from '../components.js';

function ring(pct, label, sub, kind = '') {
  const r = 42, c = 2 * Math.PI * r;
  const p = Math.max(0, Math.min(100, pct ?? 0));
  return h('div', { class: `ring ${kind}`, html: `
    <svg viewBox="0 0 100 100" width="112" height="112" aria-hidden="true">
      <circle cx="50" cy="50" r="${r}" class="ring-bg"/>
      <circle cx="50" cy="50" r="${r}" class="ring-fg" stroke-dasharray="${(c * p) / 100} ${c}" transform="rotate(-90 50 50)"/>
    </svg>
    <div class="ring-text"><strong>${label}</strong><span>${sub}</span></div>` });
}

function spark(values) {
  const w = 220, hgt = 48;
  if (values.length < 2) return h('div', { class: 'spark-empty muted small' }, t('a recolher…'));
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * w},${hgt - (Math.min(100, v) / 100) * (hgt - 4) - 2}`).join(' ');
  return h('div', { class: 'spark', html: `<svg viewBox="0 0 ${w} ${hgt}" preserveAspectRatio="none" aria-hidden="true">
    <polyline points="0,${hgt} ${pts} ${w},${hgt}" class="spark-area"/><polyline points="${pts}" class="spark-line"/></svg>` });
}

function wifiBars(signal) {
  const n = signal == null ? 0 : signal > 75 ? 4 : signal > 50 ? 3 : signal > 25 ? 2 : 1;
  return h('span', { class: 'wbars', 'aria-label': `signal ${signal ?? 0}%` }, [1, 2, 3, 4].map((k) => h('i', { class: k <= n ? 'on' : '' })));
}

function tile(title, iconName, body, cls = '') {
  return h('section', { class: `tile ${cls}` }, h('header', null, ic(iconName, 16), h('span', null, title)), body);
}

export function render(root, { layout }) {
  const mobile = layout === 'mobile';
  const offs = [];
  const tiles = h('div', { class: 'dash' });

  function paint() {
    const s = S.sys;
    clear(tiles);
    if (!s) { tiles.append(h('div', { class: 'muted' }, t('A ler o estado do CPZ…'))); return; }
    const bat = s.battery;
    const memUsed = s.mem.total - s.mem.available;
    const diskUsed = s.disk.total - s.disk.free;
    const ups = [...S.installed.values()].filter((x) => x.update);

    tiles.append(
      h('section', { class: 'tile tile-device' },
        h('div', { class: 'device-art' }, h('div', { class: 'device-screen' }, h('span', { class: 'mono' }, '>_'))),
        h('div', { class: 'device-meta' },
          h('h2', null, s.hostname),
          h('p', { class: 'muted' }, s.os),
          h('div', { class: 'kv' },
            h('span', null, ic('globe', 14), h('span', { class: 'mono' }, s.ip || t('—'))),
            h('span', null, ic('clock', 14), t('Ligado há {t}', { t: fmtUptime(s.uptime) })),
            h('span', null, ic('hash', 14), h('span', { class: 'mono' }, `${s.arch} · ${s.kernel}`))))),
      tile(t('Bateria'), 'battery', bat ? ring(bat.percent, `${bat.percent ?? t('—')}%`,
        bat.status === 'Charging' ? t('a carregar') : bat.status === 'Full' ? t('cheia') : bat.voltage ? `${fmtNum(bat.voltage, 2)} V` : '',
        bat.percent != null && bat.percent < 20 ? 'bad' : bat.status === 'Charging' ? 'ok' : '') : h('p', { class: 'muted' }, t('Não detetada'))),
      tile(t('Processador'), 'cpu', h('div', null,
        h('div', { class: 'big-num' }, s.cpu == null ? t('—') : `${Math.round(s.cpu)}`, h('small', null, '%')),
        spark(S.cpuHist),
        h('p', { class: 'muted small' }, t('carga {n}', { n: fmtNum(s.load, 2) })))),
      tile(t('Temperatura'), 'thermo', h('div', null,
        h('div', { class: `big-num ${s.temp > 70 ? 'bad' : s.temp > 60 ? 'warn' : ''}` }, s.temp == null ? '—' : fmtNum(s.temp, 1), h('small', null, '°C')),
        bar(((s.temp || 0) / 85) * 100, s.temp > 70 ? 'bad' : s.temp > 60 ? 'warn' : ''))),
      tile(t('Memória'), 'memory', h('div', null,
        h('div', { class: 'big-num' }, fmtBytes(memUsed).split(' ')[0], h('small', null, ' ' + t('{u} de {total}', { u: fmtBytes(memUsed).split(' ')[1], total: fmtBytes(s.mem.total) }))),
        bar((memUsed / s.mem.total) * 100, memUsed / s.mem.total > 0.85 ? 'bad' : ''))),
      tile(t('Armazenamento'), 'disk', h('div', null,
        h('div', { class: 'big-num' }, fmtBytes(s.disk.free).split(' ')[0], h('small', null, ' ' + t('{u} livres', { u: fmtBytes(s.disk.free).split(' ')[1] }))),
        bar((diskUsed / s.disk.total) * 100, s.disk.free < 1e9 ? 'bad' : ''),
        h('p', { class: 'muted small' }, t('{a} usados de {b}', { a: fmtBytes(diskUsed), b: fmtBytes(s.disk.total) })))),
      tile('Wi-Fi', 'wifi', h('div', null,
        h('div', { class: 'wifi-row' }, wifiBars(s.wifi?.signal), h('strong', null, s.wifi?.ssid || t('Sem rede'))),
        h('p', { class: 'muted small' }, s.wifi?.signal != null ? `signal ${s.wifi.signal}%` : ''),
        h('button', { class: 'link', onclick: () => (location.hash = '#/device') }, t('Gerir redes'), ic('right', 14)))),
      h('section', { class: 'tile tile-updates' },
        h('header', null, ic('refresh', 16), h('span', null, t('Atualizações')), h('span', { class: 'spacer' }),
          ups.length > 1 ? h('button', { class: 'btn btn-sm primary', onclick: () => ups.forEach((u) => installApp(u.package)) }, `Atualizar ${ups.length}`) : null),
        ups.length ? h('ul', { class: 'mini-list' }, ups.slice(0, 5).map((u) => {
          const app = S.byPkg.get(u.package) || { pkg: u.package, title: u.name, icon: '' };
          return h('li', { onclick: () => (location.hash = `#/app/${encodeURIComponent(u.package)}`) }, appIcon(app, 28),
            h('span', { class: 'clamp1' }, app.title), h('span', { class: 'mono muted small' }, `${u.version} → ${u.latest}`));
        })) : h('p', { class: 'muted ok-line' }, ic('check', 16), t('Tudo em dia · {n} apps instaladas', { n: S.installed.size }))),
      h('section', { class: 'tile tile-actions' },
        h('header', null, ic('bolt', 16), h('span', null, t('Ações rápidas'))),
        h('div', { class: 'quick' },
          h('button', { class: 'quick-btn', onclick: () => (location.hash = '#/screen') }, ic('screen', 20), t('Ecrã remoto')),
          h('button', { class: 'quick-btn', onclick: () => (location.hash = '#/store') }, ic('store', 20), t('Loja')),
          h('button', { class: 'quick-btn', onclick: () => (location.hash = '#/files') }, ic('folder', 20), t('Ficheiros')),
          h('button', {
            class: 'quick-btn', onclick: async () => {
              if (!(await confirmDialog(t('Reiniciar o launcher?'), t('O APPLaunch volta ao menu inicial. Apps abertas fecham.'), t('Reiniciar')))) return;
              try { await S.api.call('sys.restart_launcher'); toast(t('Launcher reiniciado'), 'ok'); } catch (e) { toast(e.message, 'error'); }
            },
          }, ic('refresh', 20), t('Reiniciar launcher')))),
    );
  }

  clear(root);
  root.append(h('div', { class: 'page' },
    mobile ? null : h('div', { class: 'page-head' }, h('h1', null, t('Início')), h('p', { class: 'muted' }, t('Estado do teu CardputerZero em tempo real'))),
    tiles));
  paint();
  S.api.keep('sys.watch', { on: true, every: 2 });
  offs.push(on('sys', paint), on('installed', paint), on('store', paint));
  offs.push(() => S.api.drop('sys.watch', 'sys.watch', { on: false }));
  return () => offs.forEach((f) => f());
}

export { updatesCount };
