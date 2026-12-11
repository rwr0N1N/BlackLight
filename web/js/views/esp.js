import { t } from '../i18n.js';
import { h, ic, clear, toast, confirmDialog, dialog, fmtCompact, fmtBytes, debounce } from '../util.js';
import { S, on } from '../state.js';
import { emptyState } from '../components.js';
import { hueFor } from '../catalog.js';

const PAGE = 24;
const NICE = { 'cardputer-adv': 'Cardputer ADV', cardputer: 'Cardputer', 't-deck': 'T-Deck' };
const jobText = (j) => (j.stage === 'detect' ? t('A procurar…')
  : j.stage === 'download' ? t('A descarregar')
  : j.stage === 'send' ? t('A enviar para o SD')
  : j.kind === 'backup' ? t('A ler a flash')
  : j.kind === 'restore' ? t('A restaurar')
  : j.stage === 'flash' ? t('A escrever') : t('A preparar…'));

function cover(f, size = 56) {
  const tile = () => h('span', { class: 'fw-tile', style: { width: `${size}px`, height: `${size}px`, '--h': hueFor(f.fid), fontSize: `${Math.round(size * 0.42)}px` } }, (f.name || '?').trim().charAt(0).toUpperCase());
  if (!f.cover) return tile();
  const img = h('img', { class: 'fw-cover', src: f.cover, width: size, height: size, alt: '', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' });
  img.addEventListener('error', () => img.replaceWith(tile()), { once: true });
  return img;
}

export function render(root, { layout }) {
  const mobile = layout === 'mobile';
  const st = { status: null, cats: [], items: [], total: 0, hidden: 0, loading: false, error: '', cat: '', q: '', sort: 'downloads', sec: false, onlyChip: true, backups: [], sd: null };
  const devBox = h('section', { class: 'panel' });
  const jobBox = h('section', { class: 'panel esp-job', hidden: true });
  const filters = h('div', { class: 'esp-filters' });
  const grid = h('div', { class: 'grid esp-grid' });
  const more = h('div', { class: 'row center' });
  const backupBox = h('section', { class: 'panel', hidden: true });
  const device = () => st.status?.device || null;
  const busy = () => !!S.espJob;

  // ───────── dispositivo ─────────
  async function detect() {
    paintDevice(true);
    try {
      const r = await S.api.call('esp.detect', {}, 90000);
      st.status = { ...(st.status || {}), device: r.device };
    } catch (e) { toast(e.message, 'error', 7000); }
    paintDevice();
    if (device() && st.onlyChip) load(true);
  }

  async function backup() {
    const mb = device()?.flash_mb || 8;
    const ok = await confirmDialog(t('Fazer backup'), t('O backup lê toda a flash do ESP32 ({mb} MB) e demora cerca de {min} minutos. Fica guardado só no CPZ e pode conter dados guardados no dispositivo (como palavras-passe de Wi-Fi).', { mb, min: Math.ceil(mb * 1.2) }), t('Fazer backup'));
    if (!ok) return;
    try { await S.api.call('esp.backup'); } catch (e) { toast(e.message, 'error', 7000); }
  }

  function paintDevice(searching = false) {
    clear(devBox);
    const d = device();
    const detectBtn = h('button', { class: 'btn', disabled: searching || busy(), onclick: detect },
      searching ? h('i', { class: 'spin' }) : ic('refresh', 16), searching ? t('A procurar…') : t('Procurar'));
    devBox.append(h('div', { class: 'panel-head' }, h('h2', null, ic('chip', 18), t('Dispositivo ESP32')), h('span', { class: 'spacer' }), detectBtn));
    if (st.status && st.status.esptool === false) {
      devBox.append(h('p', { class: 'form-err' }, ic('x', 14), ' ', t('Falta o esptool. No CPZ: sudo apt install esptool')));
    }
    if (d) {
      devBox.append(h('div', { class: 'dev-row' },
        h('div', { class: 'dev-chip' }, ic('chip', 26)),
        h('div', { class: 'grow' }, h('strong', null, `${d.chip}${d.flash_mb ? ` · ${t('Flash {mb} MB', { mb: d.flash_mb })}` : ''}`), h('span', { class: 'muted small' }, d.port)),
        h('button', { class: 'btn', disabled: busy() || !d.flash_mb, onclick: backup }, ic('download', 16), t('Fazer backup'))));
    } else if (!searching) {
      devBox.append(h('p', { class: 'muted' }, t('Nenhum ESP32 encontrado. Liga-o por USB ao CPZ (por exemplo, no Cardputer, mantém G0 premido ao ligar para o modo download) e carrega em Procurar.')));
    }
  }

  // ───────── Launcher: enviar para o cartão SD por WebUI ─────────
  async function loadSd() {
    try { st.sd = await S.api.call('esp.sd_get'); } catch { st.sd = null; }
  }

  // Pede (só à primeira vez) o endereço e o login da WebUI do Launcher; nas seguintes só avisa para a abrir.
  async function webuiSetup(c) {
    for (;;) {
      const host = h('input', { class: 'input', value: c.host, placeholder: '192.168.1.50', inputmode: 'url', 'aria-label': t('Endereço (IP) do ADV') });
      const user = h('input', { class: 'input', value: c.user || 'admin', 'aria-label': t('Utilizador') });
      const pass = h('input', { class: 'input', type: 'password', value: '', placeholder: c.has_pass ? t('(guardada)') : '', autocomplete: 'off', 'aria-label': t('Palavra-passe') });
      const folder = h('input', { class: 'input', value: c.folder || '/downloads', 'aria-label': t('Pasta no cartão') });
      const body = h('div', { class: 'stack' },
        h('p', { class: 'muted' }, t('No Cardputer, abre a WebUI do Launcher. O endereço aparece no ecrã. O CPZ e o Cardputer têm de estar no mesmo Wi-Fi.')),
        h('label', { class: 'field' }, h('span', null, t('Endereço (IP) do ADV')), host),
        h('div', { class: 'row gap' },
          h('label', { class: 'field grow' }, h('span', null, t('Utilizador')), user),
          h('label', { class: 'field grow' }, h('span', null, t('Palavra-passe')), pass)),
        h('label', { class: 'field' }, h('span', null, t('Pasta no cartão')), folder),
        h('p', { class: 'muted small' }, ic('lock', 13), ' ', t('A palavra-passe fica só no CPZ.')));
      const ok = await dialog({ title: t('Ligar à WebUI do Launcher'), body, actions: [{ label: t('Cancelar'), value: false }, { label: t('Guardar e enviar'), kind: 'primary', value: true }] });
      if (!ok) return false;
      try {
        st.sd = await S.api.call('esp.sd_set', { host: host.value, user: user.value, pass: pass.value, folder: folder.value });
        if (!st.sd.host) throw new Error(t('Indica o endereço (IP) do ADV'));
        return true;
      } catch (e) { toast(e.message, 'error', 6000); c = { ...c, host: host.value, user: user.value, folder: folder.value }; }
    }
  }

  async function webuiReady() {
    const c = st.sd || { host: '', user: 'admin', has_pass: false, folder: '/downloads' };
    if (!c.host || !c.has_pass) return webuiSetup(c);
    const act = await dialog({
      title: t('Abre a WebUI no Cardputer'),
      body: h('div', { class: 'stack' },
        h('p', { class: 'muted' }, t('No Cardputer, abre a WebUI do Launcher e deixa-a aberta durante o envio.')),
        h('p', { class: 'muted small mono' }, `${c.host} · ${c.folder}`)),
      actions: [{ label: t('Cancelar'), value: 'no' }, { label: t('Alterar dados'), value: 'edit' }, { label: t('Continuar'), kind: 'primary', value: 'go' }] });
    if (act === 'go') return true;
    return act === 'edit' ? webuiSetup(c) : false;
  }

  // ───────── trabalho em curso ─────────
  function paintJob() {
    const j = S.espJob;
    const wasHidden = jobBox.hidden;
    jobBox.hidden = !j;
    if (!j) return;
    // ao começar uma operação, sobe até ao progresso (as transferências são rápidas e o utilizador podia nem ver)
    if (wasHidden) requestAnimationFrame(() => jobBox.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    const pct = Math.max(0, Math.min(100, j.pct || 0));
    clear(jobBox).append(
      h('div', { class: 'panel-head' }, h('i', { class: 'spin' }), h('strong', null, `${jobText(j)} ${j.label || ''}`.trim()), h('span', { class: 'spacer' }),
        h('span', { class: 'muted small' }, `${pct}%${j.msg && j.stage === 'download' ? ` · ${j.msg}` : ''}`),
        (j.kind === 'download' || j.kind === 'backup' || j.kind === 'sdsend') ? h('button', { class: 'btn btn-sm', onclick: () => S.api.call('esp.cancel').catch((e) => toast(e.message, 'error')) }, t('Cancelar')) : null),
      h('div', { class: 'bar' }, h('div', { class: 'bar-fill', style: { width: `${pct}%` } })),
      (j.kind === 'flash' || j.kind === 'restore') ? h('p', { class: 'muted small' }, ic('lock', 13), ' ', t('Não desligues o cabo USB nem o CPZ enquanto escreve.')) : null);
  }

  // ───────── catálogo ─────────
  function paintFilters() {
    const cats = st.cats;
    const quick = ['cardputer-adv', 'cardputer', 't-deck'].filter((c) => cats.some((x) => x.cat === c));
    const sel = h('select', { class: 'input select', 'aria-label': t('Todos os dispositivos'), onchange: (e) => { st.cat = e.target.value; load(true); } },
      h('option', { value: '' }, t('Todos os dispositivos')),
      cats.map((c) => h('option', { value: c.cat, selected: c.cat === st.cat }, `${NICE[c.cat] || c.cat} (${c.n})`)));
    const sort = h('select', { class: 'input select', 'aria-label': t('Mais descarregados'), onchange: (e) => { st.sort = e.target.value; load(true); } },
      [['downloads', t('Mais descarregados')], ['new', t('Mais recentes')], ['name', t('Nome')]].map(([v, l]) => h('option', { value: v, selected: v === st.sort }, l)));
    const search = h('input', { class: 'input', type: 'search', placeholder: t('Pesquisar firmwares…'), value: st.q, oninput: debounce((e) => { st.q = e.target.value; load(true); }, 350) });
    const d = device();
    clear(filters).append(
      h('div', { class: 'esp-tools' }, search, sel, sort,
        h('button', { class: 'btn icon-btn', title: t('Atualizar lista'), onclick: () => load(true, true) }, ic('refresh', 18))),
      quick.length ? h('div', { class: 'row gap wrap' }, quick.map((c) => h('button', { class: `chip ${st.cat === c ? 'on' : ''}`, onclick: () => { st.cat = st.cat === c ? '' : c; paintFilters(); load(true); } }, NICE[c]))) : null,
      h('div', { class: 'row gap wrap' },
        d ? h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: st.onlyChip, onchange: (e) => { st.onlyChip = e.target.checked; load(true); } }), h('span', null, t('Só compatíveis com {chip}', { chip: d.chip }))) : null,
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: st.sec, onchange: (e) => { st.sec = e.target.checked; load(true); } }), h('span', null, t('Mostrar ferramentas de segurança')))));
  }

  function card(f) {
    return h('button', { class: 'card fw-card', onclick: () => openDetail(f.fid) },
      cover(f),
      h('div', { class: 'fw-main' },
        h('strong', { class: 'fw-name' }, f.name),
        h('span', { class: 'muted small fw-by' }, `${f.author || '—'} · ${NICE[f.cat] || f.cat}`),
        h('span', { class: 'muted small' }, `${f.ver || ''}${f.dl ? ` · ${t('{n} descargas', { n: fmtCompact(f.dl) })}` : ''}`)),
      f.sec ? h('span', { class: 'badge warn', title: t('Ferramenta de segurança: usa-a só em redes e dispositivos teus ou com autorização.') }, ic('lock', 12)) : null);
  }

  let seq = 0;
  async function load(reset, refresh = false) {
    const my = ++seq;
    if (reset) { st.items = []; st.error = ''; }
    st.loading = true;
    paintList();
    try {
      const d = device();
      const r = await S.api.call('esp.list', { cat: st.cat, q: st.q, sort: st.sort, sec: st.sec, esp: st.onlyChip && d ? d.esp : '', offset: st.items.length, limit: PAGE, refresh }, 90000);
      if (my !== seq) return;
      st.items = st.items.concat(r.items);
      st.total = r.total;
      st.hidden = r.hidden_sec;
    } catch (e) { if (my === seq) st.error = e.message; }
    if (my === seq) { st.loading = false; paintList(); }
  }

  function paintList() {
    clear(grid);
    clear(more);
    if (st.error) { grid.append(emptyState('wifi', t('Não foi possível obter o catálogo'), st.error, h('button', { class: 'btn primary', onclick: () => load(true) }, t('Tentar outra vez')))); return; }
    if (st.loading && !st.items.length) { grid.append(...Array.from({ length: 8 }, () => h('div', { class: 'card skel' }, h('div', { class: 'skel-line' }), h('div', { class: 'skel-line short' })))); return; }
    grid.append(...st.items.map(card));
    if (!st.items.length) grid.append(emptyState('search', t('Nada encontrado')));
    if (st.items.length < st.total) more.append(h('button', { class: 'btn', disabled: st.loading, onclick: () => load(false) }, st.loading ? h('i', { class: 'spin' }) : null, t('Ver mais')));
    if (!st.sec && st.hidden) more.append(h('span', { class: 'muted small' }, t('{n} ferramentas de segurança escondidas', { n: st.hidden })));
  }

  // ───────── detalhe de um firmware ─────────
  async function openDetail(fid) {
    let f;
    try { f = await S.api.call('esp.get', { fid }); } catch (e) { toast(e.message, 'error'); return; }
    const d = device();
    const mismatch = d && f.esp && f.esp !== d.esp;
    const sel = h('select', { class: 'input select' }, f.vers.map((v) => h('option', { value: v.i }, `${v.v || '?'}${v.date ? ` · ${v.date}` : ''}`)));
    const body = h('div', { class: 'stack fw-detail' },
      h('div', { class: 'row gap' }, cover(f, 64), h('div', null, h('strong', null, f.name), h('div', { class: 'muted small' }, `${f.author || '—'} · ${NICE[f.cat] || f.cat} · ESP32${f.esp ? `-${f.esp.toUpperCase()}` : ''}`))),
      f.desc ? h('p', { class: 'fw-desc' }, f.desc) : null,
      f.github ? h('a', { class: 'btn btn-sm ghost', href: f.github, target: '_blank', rel: 'noopener noreferrer' }, ic('link', 14), 'GitHub') : null,
      f.sec ? h('p', { class: 'form-err' }, ic('lock', 14), ' ', t('Ferramenta de segurança: usa-a só em redes e dispositivos teus ou com autorização.')) : null,
      mismatch ? h('p', { class: 'form-err' }, ic('x', 14), ' ', t('Este firmware é para outro chip (ESP32-{esp}); o dispositivo é {chip}.', { esp: f.esp.toUpperCase(), chip: d.chip })) : null,
      !d ? h('p', { class: 'muted small' }, t('Liga um ESP32 e carrega em Procurar para o poder flashar.')) : null,
      h('label', { class: 'field' }, h('span', null, t('Versão')), sel));
    const actions = [{ label: t('Fechar'), value: 'close' }, { label: t('Descarregar'), value: 'dl' }, { label: t('Enviar para o SD'), value: 'sd' }];
    if (d && !mismatch) actions.push({ label: t('Flashar'), kind: 'primary', value: 'flash' });
    const act = await dialog({ title: f.name, body, actions });
    if (act !== 'flash' && act !== 'sd' && act !== 'dl') return;
    if (busy()) { toast(t('Já há uma operação em curso.'), 'error'); return; }
    const v = Number(sel.value);
    try {
      if (act === 'dl') { await S.api.call('esp.download', { fid, v }); return; }
      if (act === 'sd') { if (await webuiReady()) await S.api.call('esp.sd_send', { fid, v }); return; }
      const ok = await confirmDialog(t('Flashar {name}?', { name: f.name }),
        t('Isto substitui o firmware do {chip}. Se quiseres poder voltar atrás, faz primeiro um backup.', { chip: d.chip }), t('Flashar'), true);
      if (ok) await S.api.call('esp.flash', { fid, v });
    } catch (e) { toast(e.message, 'error', 7000); }
  }

  // ───────── backups ─────────
  async function loadBackups() {
    try { st.backups = await S.api.call('esp.backups'); } catch { st.backups = []; }
    paintBackups();
  }

  function paintBackups() {
    backupBox.hidden = !st.backups.length;
    if (!st.backups.length) return;
    clear(backupBox).append(
      h('div', { class: 'panel-head' }, h('h2', null, ic('disk', 18), t('Backups'))),
      ...st.backups.map((b) => h('div', { class: 'dev-row' },
        h('div', { class: 'grow' }, h('strong', { class: 'mono' }, b.name), h('span', { class: 'muted small' }, `${fmtBytes(b.size)} · ${new Date(b.t * 1000).toLocaleString()}`)),
        h('button', { class: 'btn btn-sm', disabled: busy() || !device(), onclick: async () => {
          const ok = await confirmDialog(t('Restaurar este backup?'), t('Escreve toda a flash do ESP32 com este backup. Não desligues nada até acabar.'), t('Restaurar'), true);
          if (ok) { try { await S.api.call('esp.restore', { name: b.name }); } catch (e) { toast(e.message, 'error', 7000); } }
        } }, t('Restaurar')),
        h('button', { class: 'icon-btn btn', title: t('Apagar backup'), disabled: busy(), onclick: async () => {
          try { st.backups = await S.api.call('esp.backup_delete', { name: b.name }); paintBackups(); } catch (e) { toast(e.message, 'error'); }
        } }, ic('trash', 16)))));
  }

  // ───────── montagem ─────────
  clear(root);
  root.append(h('div', { class: 'page esp-page' },
    h('div', { class: 'page-head' }, h('h1', null, 'ESP32'), mobile ? null : h('p', { class: 'muted' }, t('Flasha firmwares num ESP32 ligado por USB ao CPZ'))),
    devBox, jobBox, backupBox,
    h('section', { class: 'panel' },
      h('div', { class: 'panel-head' }, h('h2', null, ic('store', 18), t('Catálogo de firmwares'))),
      filters, grid, more),
    h('p', { class: 'muted small esp-credits' }, t('Catálogo: Launcher Hub (M5Burner, M5Stack). Método de flash inspirado no Launcher ESP Flasher de bmorcelli (MIT).'))));

  paintDevice();
  paintFilters();
  paintList();
  const offJob = on('espjob', (p) => {
    paintJob();
    paintDevice();
    if (p && ['done', 'error', 'cancelled'].includes(p.stage)) loadBackups();
  });
  (async () => {
    try {
      st.status = await S.api.call('esp.status');
      S.espJob = st.status.job || null;
    } catch { /* sem ligação */ }
    paintDevice(); paintJob();
    try { st.cats = await S.api.call('esp.cats', {}, 90000); } catch { /* a lista mostra o erro */ }
    paintFilters();
    load(true);
    loadBackups();
    loadSd();
  })();
  return () => offJob();
}
