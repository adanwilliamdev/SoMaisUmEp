// Aba Descobrir: radar de afinidade pessoal (só cruza com o seu histórico) e o painel de um título do TMDb.
import { html, raw } from '../util.js';
import { L } from '../loja.js';
import { jaNaEstante, sementesRadar, frasePorque, fraseCurtaPorque, rotulosDna, estado } from '../regras.js';
import { UI, capa, ICO_MAIS } from './comum.js';
import { htmlOnde } from './detalhe.js';

/* ---------- descobrir ---------- */
// `d` = { radar }: radar é { dna, resultados }, 'carregando', 'erro' ou null (ainda não há o que cruzar).
const nomeTipo = tipo => (tipo === 'movie' ? 'filmes' : 'séries');
const ICO_RADAR = raw('<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/></svg>');
const ICO_INFO = raw('<svg class="porque-ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8v.01"/></svg>');

function itemRadar(x, tipo, sementes) {
  const tem = jaNaEstante(L.series, tipo, x);
  // Um motivo por semente; a frase usa o que você realmente fez com aquele título (concluiu, nota).
  const frases = [];
  let curta = '';
  for (const m of x.porque || []) {
    const semente = sementes.find(s => s.tmdb === m.seed);
    const f = frasePorque(m, semente);
    if (f && frases.length < 2) {
      frases.push(f);
      if (!curta) curta = fraseCurtaPorque(m, semente);
    }
  }
  // Só uma frase curta na tela; o texto completo abre ao tocar no "i" (ou ao passar o mouse).
  const porque = frases.length
    ? html`<div class="porque"><button type="button" class="porque-btn" data-act="porque" aria-expanded="false" aria-controls="p-${x.id}"><span>${curta || 'Combina com o seu gosto'}</span>${ICO_INFO}<span class="sr">Por que estou vendo isso?</span></button>
        <div class="porque-balao" id="p-${x.id}" role="tooltip"><strong>Por que estou vendo isso?</strong>${frases.map(f => html`<p>${f}</p>`)}</div></div>`
    : '';
  const servicos = (x.onde || []).join(' · ');
  const onde = servicos ? html`<span class="onde-selo" title="Onde assistir no Brasil">▶ ${servicos}</span>` : '';
  return html`<article class="radar-item" data-tid="${x.id}">
    <button class="capa" data-act="desc-abrir" aria-label="Ver ${x.nome}">${capa(x.nome, x.poster)}${tem ? raw('<span class="sel ok">Na estante</span>') : ''}</button>
    <div class="radar-info">
      <h3>${x.nome}</h3>
      <small>${[x.ano, x.nota ? '★ ' + x.nota + ' no TMDb' : ''].filter(Boolean).join(' · ')}</small>
      ${porque}
      <div class="radar-acoes">${onde}${tem ? '' : html`<button class="btn mini" data-act="desc-add" aria-label="Adicionar ${x.nome} à estante">${ICO_MAIS} Estante</button>`}${tem ? '' : html`<button class="btn sec mini" data-act="desc-dispensar" aria-label="Não tenho interesse em ${x.nome}">Dispensar</button>`}</div>
    </div></article>`;
}

function blocoDna(dna, sementes, tipo) {
  const rotulos = rotulosDna(dna);
  const marca = s => (s.nota_pessoal != null ? ` (${String(s.nota_pessoal).replace('.', ',')})` : estado(s) === 'assistindo' ? ' (assistindo)' : '');
  const rot = s => s.nome + marca(s);
  const base = sementes.map(rot).join(', ');
  const chips = rotulos.length
    ? html`<ul class="dna" aria-label="Padrões nos seus ${nomeTipo(tipo)} favoritos">${rotulos.map(r => html`<li><small>${r.rot}</small> ${r.nome}${r.n > 1 ? html` <span class="mut-leve">×${r.n}</span>` : ''}</li>`)}</ul>`
    : html`<p class="mut-peq">Ainda não há padrões repetidos entre os seus favoritos. Quanto mais você avalia, mais o radar aprende.</p>`;
  const n = sementes.length;
  return html`<section class="desc-sec" aria-labelledby="t-dna"><h2 class="sec-tit" id="t-dna">Seu DNA em ${nomeTipo(tipo)}</h2>${chips}
    <details class="dna-base"><summary>Baseado em ${n} ${n === 1 ? 'título' : 'títulos'} que você curtiu</summary>
      <p class="mut-peq topo6">O que você está assistindo, concluiu ou avaliou com nota 7 ou mais: ${base}.</p></details></section>`;
}

function secao(id, titulo, itens, tipo, sementes) {
  return html`<section class="desc-sec" aria-labelledby="${id}"><h2 class="sec-tit" id="${id}">${titulo}</h2><div class="radar-lista">${itens.map(x => itemRadar(x, tipo, sementes))}</div></section>`;
}

export function htmlDescobrir(tipo, d) {
  const sementes = (d && d.sementes) || sementesRadar(L.series, tipo);
  const r = d && d.radar;
  if (r === 'carregando') {
    const aviso = d.procurando ? raw('<p class="mut-peq" role="status">Procurando no TMDb os títulos que você está assistindo…</p>') : '';
    return html`${aviso}<div class="radar-lista" aria-busy="true">${Array.from({ length: 4 }, () => raw('<div class="radar-item"><div class="sk sk-capa"></div><div class="radar-info"><div class="sk sk-l1"></div><div class="sk sk-l1"></div></div></div>'))}</div>`;
  }
  if (r === 'erro') {
    const motivo = d.erro ? html` <small>(${d.erro})</small>` : '';
    return html`<p class="aviso">Não foi possível montar o radar agora.${motivo} <button class="btn sec mini" data-act="desc-recarregar">Tentar de novo</button></p>`;
  }
  if (!r || !sementes.length) {
    const sem = (d && d.semLigacao) || [];
    const dica = sem.length
      ? html`<br><small>Não achei no TMDb: ${sem.slice(0, 3).join(', ')}${sem.length > 3 ? '…' : ''}. Abra o título, toque em Editar › Buscar no TMDb e ligue-o para entrar no radar.</small>`
      : '';
    return html`<div class="vazio">${ICO_RADAR}<p><b>O radar ainda não tem de onde partir.</b><br><small>Comece a assistir, conclua ou avalie com nota 7 ou mais ao menos um ${tipo === 'movie' ? 'filme' : 'título'} e as sugestões aparecem aqui, sempre dizendo por quê.</small>${dica}</p>
      <a class="btn sec" href="#${tipo === 'movie' ? 'filmes' : 'series'}">Ir para ${tipo === 'movie' ? 'meus filmes' : 'minhas séries'}</a></div>`;
  }
  const nao = new Set((d.dispensados || []).map(String));
  const lista = (r.resultados || []).filter(x => !jaNaEstante(L.series, tipo, x) && !nao.has(String(x.id)));
  const lanc = lista.filter(x => x.novo).slice(0, 6),
    resto = lista.filter(x => !lanc.includes(x));
  const novidades = lanc.length ? secao('t-nov', 'Novidades na sua vibe', lanc, tipo, sementes) : '';
  const demais = resto.length ? secao('t-rad', lanc.length ? 'Também combina com você' : 'Talvez você curta', resto, tipo, sementes) : '';
  const corpo = lista.length
    ? html`${novidades}${demais}`
    : raw(
        '<section class="desc-sec"><p class="aviso">Nada novo por aqui: tudo o que combina com o seu gosto já está na sua estante ou foi dispensado.</p></section>',
      );
  return html`${atualizado(d.quando)}${blocoDna(r.dna, sementes, tipo)}${corpo}`;
}
// "Atualizado há 5 min" + botão para refazer o radar agora.
function atualizado(quando) {
  const min = quando ? Math.max(0, Math.round((Date.now() - quando) / 6e4)) : 0;
  const txt = min < 1 ? 'agora' : min < 60 ? `há ${min} min` : `há ${Math.round(min / 60)} h`;
  return html`<p class="desc-quando mut-peq">Atualizado ${txt} <button class="btn sec mini" data-act="desc-recarregar">Atualizar</button></p>`;
}
export function viewDescobrir(d) {
  const tipo = UI.descTipo,
    fs = [
      ['tv', 'Séries'],
      ['movie', 'Filmes'],
    ];
  return html`<div class="cabeca"><div><h1>Descobrir</h1><p class="sub">Na mesma vibe do que você curtiu, com novidades e o motivo de cada sugestão.</p></div></div>
    <div class="ferramentas centro"><div class="barra-acoes" role="group" aria-label="Tipo">${fs.map(([k, r]) => html`<button class="chip" data-act="desc-tipo" data-k="${k}" aria-pressed="${tipo === k}">${r}</button>`)}</div></div>
    <div id="desc">${htmlDescobrir(tipo, d)}</div>`;
}
export function htmlDescDetalhe(x, tipo, onde) {
  const tem = jaNaEstante(L.series, tipo, x);
  const pilulas = [tipo === 'movie' ? 'Filme' : 'Série', x.ano, x.nota ? '★ ' + x.nota : ''].filter(Boolean).map(p => html`<span class="pilula">${p}</span>`);
  return html`<div data-tid="${x.id}"><div class="cab"><div class="mini-capa">${capa(x.nome, x.poster, true)}</div>
    <div class="cab-info"><h2>${x.nome}</h2><div class="pilulas">${pilulas}</div></div></div>
    ${x.sinopse ? html`<p class="sin">${x.sinopse}${x.sinopse.length >= 300 ? '…' : ''}</p>` : ''}
    <section class="bloco"><h3>Onde assistir</h3><div id="onde">${htmlOnde(onde)}</div></section>
    <div class="rodape-dlg"><button class="btn sec" data-act="fechar">Fechar</button>${tem ? raw('<span class="sel ok est">Na sua estante</span>') : raw('<button class="btn" data-act="desc-add">+ Adicionar à estante</button>')}</div></div>`;
}
