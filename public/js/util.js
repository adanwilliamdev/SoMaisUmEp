export const $ = s => document.querySelector(s);
export const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const uid = () => crypto.randomUUID();
/* ---------- HTML com escape automático ---------- */
// Como usar: html`<b>${texto}</b>`. Tudo o que entra em ${...} é escapado, a menos que já seja um trecho feito com html`` ou raw().
// Listas (arrays) são juntadas, então `${lista.map(x => html`<li>${x}</li>`)}` não precisa de .join(''); null e undefined viram vazio.
// Booleanos saem como "true"/"false" (é o que atributos como aria-pressed querem). Para mostrar algo só às vezes, use ternário: ${ok ? html`...` : ''}.
// O resultado é um Html (uma String), então serve direto em `elemento.innerHTML = ...`, concatenação e .length.
// raw(): só para HTML que o próprio código escreveu (um ícone SVG fixo, por exemplo). Nunca passe texto vindo de fora (TMDb, backup, usuário).
// Esquecer o escape aqui não é mais possível por distração: o caminho mais curto (${valor}) é o seguro.
class Html extends String {}
export const raw = t => new Html(t);
const trecho = v => (v instanceof Html ? String(v) : Array.isArray(v) ? v.map(trecho).join('') : v == null ? '' : esc(v));
export const html = (partes, ...valores) => new Html(partes.reduce((s, p, i) => s + trecho(valores[i - 1]) + p));

export const hue = n => [...String(n)].reduce((a, c) => a + c.charCodeAt(0) * 7, 0) % 360;

// Texto de status (canto superior, ao lado do tema e da conta)
// Na tela vira só um ícone (data-estado); o texto fica no tooltip e para o leitor de tela.
export function status(t, erro) {
  const el = $('#status');
  if (!el) return;
  el.textContent = t;
  el.title = t;
  if (el.dataset) el.dataset.estado = erro ? 'erro' : /^salvo/i.test(t) ? 'ok' : /conex/i.test(t) ? 'off' : 'ocupado';
}

// Mensagem rápida (some sozinha)
export function aviso(texto, ms = 4200) {
  const caixa = $('#avisos');
  if (!caixa) return;
  const el = document.createElement('div'),
    t = document.createElement('span'),
    x = document.createElement('button');
  el.className = 'aviso-flutuante dispensavel';
  t.textContent = texto;
  x.type = 'button';
  x.className = 'aviso-fecha';
  x.setAttribute('aria-label', 'Dispensar aviso');
  x.textContent = '✕';
  el.append(t, x);
  caixa.append(el);
  // Sai sozinho, mas espera enquanto o mouse está em cima (dá tempo de ler); ✕ ou um toque dispensa na hora.
  let timer = null;
  const sai = () => {
    clearTimeout(timer);
    el.classList.add('sai');
    setTimeout(() => el.remove(), 300);
  };
  const arma = () => {
    clearTimeout(timer);
    timer = setTimeout(sai, ms);
  };
  el.addEventListener('mouseenter', () => clearTimeout(timer));
  el.addEventListener('mouseleave', arma);
  el.addEventListener('click', sai);
  arma();
}

// Anúncio só para leitores de tela (região invisível com aria-live). Serve para dizer o que mudou quando
// a mudança não aparece como texto (ex.: item de um top movido de posição).
export function anunciar(texto) {
  const el = $('#anuncio');
  if (!el) return;
  el.textContent = '';
  setTimeout(() => {
    el.textContent = texto;
  }, 60); // limpar antes faz o leitor repetir um texto igual ao anterior
}

// Faixa fixa no topo (ex.: sem conexão)
export function faixa(texto) {
  const el = $('#faixa');
  if (!el) return;
  el.hidden = !texto;
  el.textContent = texto || '';
}

export const guardar = (k, v) => {
  try {
    localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v));
  } catch (e) {
    /* armazenamento cheio ou bloqueado */
  }
};
export const ler = (k, padrao = null) => {
  try {
    const v = localStorage.getItem(k);
    return v == null ? padrao : v;
  } catch (e) {
    return padrao;
  }
};
export const lerJSON = (k, padrao = null) => {
  try {
    return JSON.parse(localStorage.getItem(k)) ?? padrao;
  } catch (e) {
    return padrao;
  }
};
export const apagar = k => {
  try {
    localStorage.removeItem(k);
  } catch (e) {
    /* ignora */
  }
};

// Estilos que dependem de dados (cor, atraso, largura, capa). Como o CSP não aceita style="" no HTML,
// o HTML traz data-h / data-i / data-w / data-cover e estes viram propriedades CSS logo após a inserção.
const ESTILOS = '[data-h],[data-i],[data-w],[data-n],[data-cover]';
function aplicarEstilos(raiz = document) {
  const lista = raiz.matches && raiz.matches(ESTILOS) ? [raiz] : [];
  lista.push(...raiz.querySelectorAll(ESTILOS));
  for (const el of lista) {
    const d = el.dataset;
    if (d.h != null) el.style.setProperty('--h', d.h);
    if (d.i != null) el.style.setProperty('--i', d.i);
    if (d.n != null) el.style.setProperty('--n', d.n);
    if (d.w != null) el.style.width = d.w + '%';
    if (d.cover != null) el.style.setProperty('--cover', `url("${d.cover.replace(/["\\\n]/g, '')}")`);
  }
}
export function observarEstilos() {
  aplicarEstilos();
  new MutationObserver(ms => {
    for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) aplicarEstilos(n);
  }).observe(document.body, { childList: true, subtree: true });
}

// Aviso com botão "Desfazer". Só um por vez: um novo substitui o anterior (desfazer vale para a ação mais recente).
let desfazerAtual = null;
export function avisoDesfazer(texto, fn, ms = 7000) {
  const caixa = $('#avisos');
  if (!caixa) return;
  if (desfazerAtual) desfazerAtual.fecha();
  const el = document.createElement('div'),
    t = document.createElement('span'),
    b = document.createElement('button');
  el.className = 'aviso-flutuante com-acao';
  t.textContent = texto;
  b.type = 'button';
  b.className = 'aviso-acao';
  b.textContent = 'Desfazer';
  el.append(t, b);
  caixa.append(el);
  let feito = false;
  const h = {
    fecha() {
      if (feito) return;
      feito = true;
      clearTimeout(timer);
      el.classList.add('sai');
      setTimeout(() => el.remove(), 300);
      if (desfazerAtual === h) desfazerAtual = null;
    },
    desfaz() {
      if (feito) return;
      h.fecha();
      fn();
    },
  };
  b.addEventListener('click', () => h.desfaz());
  const timer = setTimeout(h.fecha, ms);
  desfazerAtual = h;
}
export function desfazerUltimo() {
  if (!desfazerAtual) return false;
  desfazerAtual.desfaz();
  return true;
}

// "Mostrar senha": troca o tipo dos campos de senha do formulário do botão (o autocomplete *-password os identifica nos dois estados).
export function alternarSenha(b) {
  const mostrar = b.getAttribute('aria-pressed') !== 'true';
  b.closest('form')
    ?.querySelectorAll('input[autocomplete$="password"]')
    .forEach(i => {
      i.type = mostrar ? 'text' : 'password';
    });
  b.setAttribute('aria-pressed', String(mostrar));
  b.textContent = mostrar ? 'Ocultar senha' : 'Mostrar senha';
}

// Botão de dois toques: o primeiro vira "Confirmar?" por 3 s; o segundo executa.
export function confirma(b, fn) {
  if (b.dataset.sure) {
    fn();
    return;
  }
  b.dataset.sure = 1;
  const orig = b.textContent;
  b.textContent = 'Confirmar?';
  setTimeout(() => {
    if (b.isConnected) {
      delete b.dataset.sure;
      b.textContent = orig;
    }
  }, 3000);
}
