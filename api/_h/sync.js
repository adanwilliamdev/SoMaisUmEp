const { db, rota } = require('../_lib');
const V = require('../_validar');
const { erro } = require('../_erro');

// Cotas por conta: protegem o banco contra contas que crescem sem limite. Só títulos/tops NOVOS contam:
// atualizar os que já existem continua funcionando mesmo com a conta cheia.
// A conferência roda DENTRO da transação, depois do lock da conta (abaixo): dois pedidos simultâneos da mesma conta não passam do limite juntos.
const MAX_TITULOS = 5000,
  MAX_TOPS = 200;

// Cada título/top carrega "base": a versão (campo `atualizado`) que o navegador conhecia.
// Vale também para exclusões (del: [{ id, base }]). Se outro aparelho gravou depois, a linha não é alterada nem apagada e o id volta em `conflitos`;
// o navegador então recarrega, mescla e reenvia.
// A base é obrigatória para mexer numa linha que já existe: pedido sem base só consegue CRIAR (insert). Se a linha já existe, vira conflito
// (o navegador recarrega e reenvia com a versão certa). Antes, base ausente gravava por cima sem checar, o que furava a detecção de conflito.
module.exports = rota('POST', async (req, res, u) => {
  const sql = db(),
    b = req.body || {},
    d = b.del || {};
  const T = (Array.isArray(b.titulos) ? b.titulos : []).slice(0, 50).map(x => V.titulo(x, u.id));
  const P = (Array.isArray(b.tops) ? b.tops : []).slice(0, 50).map(V.top);
  const delT = V.exclusoes(d.titulos),
    delP = V.exclusoes(d.tops),
    agora = Date.now();
  const idsDelT = delT.map(x => x.id),
    idsDelP = delP.map(x => x.id);

  // Capas antigas no Blob (para apagar o arquivo se a capa mudar ou o título for excluído)
  const antigas = {};
  const idsCapa = [...new Set([...T.map(t => t.id), ...idsDelT])];
  if (idsCapa.length && process.env.BLOB_READ_WRITE_TOKEN) {
    for (const r of await sql`select id, capa from titulos where user_id = ${u.id} and id = any(${idsCapa}) and capa like 'https://%'`) antigas[r.id] = r.capa;
  }

  // Transação (tudo ou nada). A primeira instrução trava a conta (lock até o commit): os pedidos de uma mesma conta passam um de cada vez.
  // Com isso a ordem de commit é a ordem das versões e quem sincroniza com ?desde= nunca perde uma gravação que "chegou atrasada".
  // A versão é nextval('versao_seq'), não a hora do servidor.
  const q = [sql`select pg_advisory_xact_lock(hashtextextended(${u.id}, 0))`];

  // Guarda de cota: estourou => a conversão do texto "LIMITE_..." para int falha, e o erro desfaz a transação inteira.
  // (O texto depende de c.n de propósito: sem isso o Postgres converteria a constante já no planejamento, mesmo sem estourar.)
  const idsT = [...new Set(T.map(t => t.id))],
    idsP = [...new Set(P.map(t => t.id))];
  if (idsT.length)
    q.push(sql`
    select case when c.n + (${idsT.length}::int - c.ja) <= ${MAX_TITULOS}::int or ${idsT.length}::int - c.ja = 0 then 1 else ('LIMITE_TITULOS_' || c.n)::int end as ok
    from (select count(*)::int as n, count(*) filter (where id = any(${idsT}))::int as ja from titulos where user_id = ${u.id}) c`);
  if (idsP.length)
    q.push(sql`
    select case when c.n + (${idsP.length}::int - c.ja) <= ${MAX_TOPS}::int or ${idsP.length}::int - c.ja = 0 then 1 else ('LIMITE_TOPS_' || c.n)::int end as ok
    from (select count(*)::int as n, count(*) filter (where id = any(${idsP}))::int as ja from tops where user_id = ${u.id}) c`);

  const iEsc = q.length; // a partir daqui, uma consulta por título/top, na ordem de [...T, ...P]
  for (const t of T)
    q.push(sql`
    insert into titulos (id, user_id, tipo, nome, capa, sinopse, ano, nota, duracao, tmdb, eps, vis, criado, nota_pessoal, resenha, visto_em, hist, proximo, situacao, atualizado)
    values (${t.id}, ${u.id}, ${t.tipo}, ${t.nome}, ${t.capa}, ${t.sinopse}, ${t.ano}, ${t.nota}, ${t.duracao}, ${t.tmdb}, ${t.eps}, ${t.vis}, ${t.criado},
            ${t.nota_pessoal}, ${t.resenha}, ${t.visto_em}, ${JSON.stringify(t.hist)}::jsonb, ${t.proximo ? JSON.stringify(t.proximo) : null}::jsonb, ${t.situacao}, nextval('versao_seq'))
    on conflict (user_id, id) do update set tipo = excluded.tipo, nome = excluded.nome, capa = excluded.capa, sinopse = excluded.sinopse,
      ano = excluded.ano, nota = excluded.nota, duracao = excluded.duracao, tmdb = excluded.tmdb, eps = excluded.eps, vis = excluded.vis,
      nota_pessoal = excluded.nota_pessoal, resenha = excluded.resenha, visto_em = excluded.visto_em, hist = excluded.hist, proximo = excluded.proximo, situacao = excluded.situacao, atualizado = excluded.atualizado
    where titulos.user_id = ${u.id} and titulos.atualizado = ${t.base}::bigint
    returning id, atualizado`);
  for (const t of P)
    q.push(sql`
    insert into tops (id, user_id, nome, itens, criado, atualizado)
    values (${t.id}, ${u.id}, ${t.nome}, ${JSON.stringify(t.itens)}::jsonb, ${t.criado}, nextval('versao_seq'))
    on conflict (user_id, id) do update set nome = excluded.nome, itens = excluded.itens, atualizado = excluded.atualizado
    where tops.user_id = ${u.id} and tops.atualizado = ${t.base}::bigint
    returning id, atualizado`);
  // Um id que volta a existir (restauração de backup, por exemplo) deixa de constar como apagado.
  if (idsT.length) q.push(sql`delete from apagados where user_id = ${u.id} and tipo = 'T' and id = any(${idsT})`);
  if (idsP.length) q.push(sql`delete from apagados where user_id = ${u.id} and tipo = 'P' and id = any(${idsP})`);

  // Exclusão com checagem de versão: só apaga se a linha ainda está na versão (base) que o navegador conhecia.
  // Sem base não apaga linha que existe (conflito). Cada item é comparado com a sua própria base (unnest em paralelo).
  // O que foi apagado de fato vira registro em `apagados` (na mesma instrução), para os outros aparelhos saberem sem receber a lista de ids.
  const iDelT = q.length;
  if (delT.length)
    q.push(sql`
    with d as (
      delete from titulos t using unnest(${idsDelT}::text[], ${delT.map(x => x.base)}::bigint[]) as x(i, b)
      where t.user_id = ${u.id} and t.id = x.i and t.atualizado = x.b returning t.id
    ), reg as (
      insert into apagados (user_id, tipo, id, versao, criado) select ${u.id}, 'T', d.id, nextval('versao_seq'), ${agora}::bigint from d
      on conflict (user_id, tipo, id) do update set versao = excluded.versao, criado = excluded.criado
    )
    select id from d`);
  const iDelP = q.length;
  if (delP.length)
    q.push(sql`
    with d as (
      delete from tops t using unnest(${idsDelP}::text[], ${delP.map(x => x.base)}::bigint[]) as x(i, b)
      where t.user_id = ${u.id} and t.id = x.i and t.atualizado = x.b returning t.id
    ), reg as (
      insert into apagados (user_id, tipo, id, versao, criado) select ${u.id}, 'P', d.id, nextval('versao_seq'), ${agora}::bigint from d
      on conflict (user_id, tipo, id) do update set versao = excluded.versao, criado = excluded.criado
    )
    select id from d`);

  let out = [];
  if (q.length > 1) {
    try {
      out = await sql.transaction(q);
    } catch (e) {
      const m = /LIMITE_(TITULOS|TOPS)_/.exec((e && e.message) || '');
      if (m && m[1] === 'TITULOS') throw erro(`Limite de ${MAX_TITULOS} títulos por conta atingido. Exclua alguns para adicionar novos.`, 413);
      if (m) throw erro(`Limite de ${MAX_TOPS} tops por conta atingido. Exclua alguns para criar novos.`, 413);
      throw e;
    }
  }
  const versoes = {},
    conflitos = [],
    aplicados = new Set();
  [...T, ...P].forEach((x, i) => {
    const r = out[iEsc + i][0];
    if (r) {
      versoes[x.id] = Number(r.atualizado);
      aplicados.add(x.id);
    } else conflitos.push(x.id);
  });

  // Quem não foi apagado: se a linha ainda existe, foi alterada em outro aparelho (conflito: o navegador recarrega e a edição
  // do outro aparelho vence); se já não existe, alguém apagou antes e o resultado é o mesmo que o pedido.
  const apagadosT = new Set(delT.length ? out[iDelT].map(r => r.id) : []),
    apagadosP = new Set(delP.length ? out[iDelP].map(r => r.id) : []);
  const restamT = idsDelT.filter(id => !apagadosT.has(id)),
    restamP = idsDelP.filter(id => !apagadosP.has(id));
  if (restamT.length) for (const r of await sql`select id from titulos where user_id = ${u.id} and id = any(${restamT})`) conflitos.push(r.id);
  if (restamP.length) for (const r of await sql`select id from tops where user_id = ${u.id} and id = any(${restamP})`) conflitos.push(r.id);

  // Limpeza das capas do Blob (melhor esforço: falha aqui não desfaz o salvamento)
  const lixo = [];
  for (const [id, url] of Object.entries(antigas)) {
    const novo = T.find(t => t.id === id);
    if (apagadosT.has(id) || (novo && aplicados.has(id) && novo.capa !== url)) lixo.push(url);
  }
  if (lixo.length) {
    try {
      await require('@vercel/blob').del(lixo.filter(l => l.includes('.public.blob.vercel-storage.com/capas/' + u.id + '/')));
    } catch (e) {
      console.error('blob del', e.message);
    }
  }

  res.json({ ok: true, versoes, conflitos });
});
