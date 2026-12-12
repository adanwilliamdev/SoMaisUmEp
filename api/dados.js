const { db, rota, renovarSessao } = require('./_lib');
const { etagDe, confere } = require('./_etag');
const { roteador } = require('./_roteador');

const n = v => (v == null ? null : Number(v));

// O navegador revalida a cada chamada (If-None-Match); se nada mudou, a resposta é 304 e a biblioteca
// nem chega a ser lida do banco: só duas consultas de contagem/última alteração.
// Sincronização incremental: com ?desde=<versão>, só voltam os títulos/tops alterados desde então (campo `atualizado`),
// mais o que foi apagado desde então (tabela `apagados`; o navegador remove esses ids). Sem ?desde, vem a biblioteca inteira.
// Os registros de exclusão são limpos com o tempo (cron). Se o ?desde for de antes da última limpeza (poda_ate), o servidor não tem como
// garantir que listou tudo: responde com a lista completa de ids (campo `ids`), como fazia antes, e o navegador remove o que sumiu.
const desdeDe = req => {
  const n = Number(req.query && req.query.desde);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
};

const dados = rota('GET', async (req, res, u) => {
  const sql = db(),
    blob = !!process.env.BLOB_READ_WRITE_TOKEN,
    desde = desdeDe(req);
  const [[a], [b]] = await Promise.all([
    sql`select count(*)::int as n, coalesce(max(atualizado), 0) as m from titulos where user_id = ${u.id}`,
    sql`select count(*)::int as n, coalesce(max(atualizado), 0) as m, count(publico)::int as p, coalesce(max(publico_em), 0) as pm from tops where user_id = ${u.id}`,
  ]);
  const tag = etagDe('v1', u.id, u.nome, u.email, blob, a.n, a.m, b.n, b.m, b.p, b.pm, desde || '');
  renovarSessao(res, u); // resposta privada (no-cache + Vary: Cookie): pode renovar o cookie
  res.setHeader('Cache-Control', 'private, no-cache');
  res.setHeader('Vary', 'Cookie');
  res.setHeader('ETag', tag);
  if (confere(req, tag)) return res.status(304).end();

  const [t, p, [tm]] = await Promise.all(
    desde
      ? [
          sql`select * from titulos where user_id = ${u.id} and atualizado >= ${desde} order by criado desc`,
          sql`select * from tops where user_id = ${u.id} and atualizado >= ${desde} order by criado desc`,
          sql`select coalesce(max(versao), 0) as m from apagados where user_id = ${u.id}`,
        ]
      : [
          sql`select * from titulos where user_id = ${u.id} order by criado desc`,
          sql`select * from tops where user_id = ${u.id} order by criado desc`,
          sql`select coalesce(max(versao), 0) as m from apagados where user_id = ${u.id}`,
        ],
  );
  // Marca d'água: a maior versão desta conta (linhas e exclusões) no momento da leitura. Como as gravações da conta são serializadas
  // (lock em /api/sync) e a versão sobe a cada uma, qualquer gravação posterior terá versão MAIOR: o navegador usa a marca como ?desde=
  // seguinte sem perder nada (e sem a "folga de 5 s" que o relógio exigia). Lida antes dos dados: se algo entrar no meio, só vem repetido.
  const marca = Math.max(Number(a.m) || 0, Number(b.m) || 0, Number(tm && tm.m) || 0);
  // A leitura dos registros de exclusão (tombos) vem DEPOIS da leitura de `tm` acima, de propósito: assim ela enxerga tudo o que `tm` enxergou
  // (a marca nunca passa de uma exclusão que a lista não traz). Os links públicos e a poda vão na mesma rodada, sem custo de ordem.
  let ids = null,
    apagados = null,
    links = p.filter(r => r.publico);
  if (desde) {
    const [[usr], tombos, publicos] = await Promise.all([
      sql`select poda_ate from usuarios where id = ${u.id}`,
      sql`select tipo, id from apagados where user_id = ${u.id} and versao >= ${desde}`,
      sql`select id, publico from tops where user_id = ${u.id} and publico is not null`,
    ]);
    links = publicos;
    if (usr && desde > Number(usr.poda_ate)) {
      apagados = { series: tombos.filter(r => r.tipo === 'T').map(r => r.id), tops: tombos.filter(r => r.tipo === 'P').map(r => r.id) };
    } else {
      const [a, b] = await Promise.all([sql`select id from titulos where user_id = ${u.id}`, sql`select id from tops where user_id = ${u.id}`]);
      ids = { series: a.map(r => r.id), tops: b.map(r => r.id) };
    }
  }
  res.json({
    usuario: { id: u.id, nome: u.nome, email: u.email },
    blob, // se true, as capas enviadas vão para o Vercel Blob
    marca,
    ...(desde ? { parcial: true, ...(ids ? { ids } : { apagados }) } : {}),
    series: t.map(r => ({
      id: r.id,
      tipo: r.tipo,
      nome: r.nome,
      capa: r.capa,
      sinopse: r.sinopse,
      ano: r.ano,
      nota: n(r.nota),
      duracao: r.duracao,
      tmdb: r.tmdb,
      eps: r.eps,
      vis: r.vis,
      criado: Number(r.criado),
      atualizado: Number(r.atualizado),
      nota_pessoal: n(r.nota_pessoal),
      resenha: r.resenha,
      visto_em: n(r.visto_em),
      hist: r.hist || {},
      proximo: r.proximo || null,
      situacao: r.situacao || null,
    })),
    tops: p.map(r => ({ id: r.id, nome: r.nome, itens: r.itens, criado: Number(r.criado), atualizado: Number(r.atualizado) })),
    links: Object.fromEntries(links.map(r => [r.id, r.publico])), // id do top -> código do link público
  });
});

// Health check (GET ?r=saude): público e sem cache, para monitoramento. Nunca repassa a mensagem de erro do banco.
async function saude(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const config = {
    sessao: !!process.env.SESSION_SECRET,
    banco: !!process.env.DATABASE_URL,
    blob: !!process.env.BLOB_READ_WRITE_TOKEN,
  };
  const versao = String(process.env.VERCEL_GIT_COMMIT_SHA || 'dev')
    .slice(0, 7)
    .replace(/[^\w-]/g, '');
  let banco = 'ok';
  try {
    if (!config.banco) throw new Error('sem DATABASE_URL');
    await db()`select 1`;
  } catch (e) {
    console.error('saude', e.message);
    banco = 'erro';
  }
  const ok = banco === 'ok' && config.sessao;
  res.status(ok ? 200 : 503).json({ ok, banco, config, versao });
}

// GET = a biblioteca (acima); GET ?r=saude (health check), GET ?r=push e POST = notificações push (_push.js). Um só arquivo para caber no limite
// de funções da Vercel (plano Hobby: 12).
module.exports = roteador({
  GET: (req, res) => {
    const r = req.query && req.query.r;
    if (r === 'saude') return saude(req, res);
    return r === 'push' ? require('./_push').estado(req, res) : dados(req, res);
  },
  POST: (req, res) => require('./_push').comando(req, res),
});
