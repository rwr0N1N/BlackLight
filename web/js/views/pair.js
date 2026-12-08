import { t } from '../i18n.js';
import { h, ic, clear } from '../util.js';

// Ecrã de emparelhamento: pede o código de acesso do cpzd
export function renderPair(root, { onToken, reason }) {
  const input = h('input', { class: 'input input-lg mono', placeholder: t('código de acesso'), autocomplete: 'off', spellcheck: 'false', 'aria-label': t('Código de acesso') });
  const submit = () => { const v = input.value.trim().replace(/^.*#t=/, ''); if (v) onToken(v); };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  clear(root);
  root.append(h('div', { class: 'pair' },
    h('div', { class: 'pair-card' },
      h('div', { class: 'brand brand-lg' }, h('span', { class: 'brand-mark' }, h('i'), h('b')), h('span', null, 'Black', h('b', null, 'Light'))),
      h('h1', null, reason === 'unauthorized' ? t('Código inválido') : t('Ligar ao teu CPZ')),
      h('p', null, t('A forma mais rápida: no CPZ, abre '), h('b', null, t('BlackLight')), t(' no menu e lê o QR com a câmara do telemóvel.')),
      h('p', { class: 'muted' }, t('Ou, por SSH, corre este comando e cola aqui o endereço (ou só o código):')),
      h('pre', { class: 'cmd mono' }, 'blacklight-url'),
      h('div', { class: 'row gap' }, input, h('button', { class: 'btn primary btn-lg', onclick: submit }, t('Ligar'))),
      h('p', { class: 'muted small' }, t('O código fica guardado neste browser. Só quem o tem pode controlar o CPZ.')))));
  setTimeout(() => input.focus(), 50);
}
