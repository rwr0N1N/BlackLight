import { t } from '../i18n.js';
import { h, ic, clear } from '../util.js';

// Alfabeto do código curto (sem 0, 1, I, O); tem de ser igual ao de cpzd/pairing.py
const CODE_CHARS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const looksLikeCode = (s) => {
  const n = s.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return n.length === 8 && [...n].every((c) => CODE_CHARS.includes(c));
};

// Ecrã de emparelhamento: pede o código curto (ou o endereço/token) do cpzd
export function renderPair(root, { onToken, reason }) {
  const input = h('input', { class: 'input input-lg mono', placeholder: t('código curto ou endereço'), autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', 'aria-label': t('Código de acesso') });
  const err = h('p', { class: 'small danger-text', style: 'min-height:1.2em', role: 'alert' });
  const btn = h('button', { class: 'btn primary btn-lg', onclick: () => submit() }, t('Ligar'));

  const submit = async () => {
    const raw = input.value.trim();
    if (!raw) return;
    err.textContent = '';
    if (!looksLikeCode(raw)) {                         // endereço completo ou token: como antes
      onToken(raw.replace(/^.*#t=/, ''));
      return;
    }
    btn.disabled = true;
    try {
      const r = await fetch('/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: raw }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.token) { onToken(j.token); return; }
      err.textContent = r.status === 429 ? t('Demasiadas tentativas. Espera um pouco.') : t('Código inválido ou expirado. Gera outro com blacklight-url.');
    } catch {
      err.textContent = t('Sem ligação ao CPZ.');
    }
    btn.disabled = false;
    input.focus();
    input.select();
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });

  clear(root);
  root.append(h('div', { class: 'pair' },
    h('div', { class: 'pair-card' },
      h('div', { class: 'brand brand-lg' }, h('span', { class: 'brand-mark' }, h('i'), h('b')), h('span', null, 'Black', h('b', null, 'Light'))),
      h('h1', null, reason === 'unauthorized' ? t('Código inválido') : t('Ligar ao teu CPZ')),
      h('p', null, t('A forma mais rápida: no CPZ, abre '), h('b', null, t('BlackLight')), t(' no menu e lê o QR com a câmara do telemóvel.')),
      h('p', { class: 'muted' }, t('Ou, por SSH, corre este comando e escreve aqui o código curto (ou cola o endereço):')),
      h('pre', { class: 'cmd mono' }, 'blacklight-url'),
      h('div', { class: 'row gap' }, input, btn),
      err,
      h('p', { class: 'muted small' }, t('O código curto vale 10 minutos e só funciona uma vez.')),
      h('p', { class: 'muted small' }, t('O código fica guardado neste browser. Só quem o tem pode controlar o CPZ.')))));
  setTimeout(() => input.focus(), 50);
}
