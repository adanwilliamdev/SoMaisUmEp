// Testes contra um Postgres de verdade: o que o banco falso dos testes comuns não consegue provar (SQL, restrições, `on conflict`,
// `unnest`, jsonb, cascata, limite de tentativas). Rode com um banco VAZIO e DESCARTÁVEL (o teste apaga tudo nele):
//
//   TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/somaisumep_test npm run test:integracao
//
// Sem TEST_DATABASE_URL os testes são ignorados. Por segurança, só aceita um banco cujo nome contenha "test".
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const ALVO = process.env.TEST_DATABASE_URL;
const PULAR = ALVO ? false : 'defina TEST_DATABASE_URL (um Postgres vazio de teste) para rodar a integração';
if (ALVO && !/test/i.test(decodeURIComponent(new URL(ALVO).pathname))) {
  throw new Error('TEST_DATABASE_URL precisa apontar para um banco com "test" no nome: este teste apaga todas as tabelas.');
}

process.env.SESSION_SECRET = 'segredo-de-teste-segredo-de-teste';
process.env.DATABASE_URL = ALVO || 'postgresql://sem-banco/test';
delete process.env.BLOB_READ_WRITE_TOKEN;

let pool, assinar, hashSenha;
const M = require('../scripts/migrar');

before(async () => {
  if (PULAR) return;
  const { Pool } = require('pg');
  pool = new Pool({ connectionString: ALVO, max: 4 });
  require('./pg-como-neon').instalar(pool);
  ({ assinar, hashSenha } = require('../api/_lib'));
  await pool.query('drop schema public cascade; create schema public');
  for (const arq of M.listar()) for (const c of M.comandos(M.ler(arq))) await pool.query(c); // migrações em ordem, como em produção
});
after(async () => {
  if (pool) await pool.end();
});

/* ---------- ajudantes ---------- */
const novoRes = () => ({
  h: {},
  code: 200,
  body: undefined,
  setHeader(k, v) {
    this.h[k.toLowerCase()] = v;
  },
  status(c) {
    this.code = c;
    return this;
  },
  json(b) {
    this.body = b;
    return this;
  },
  end() {
    return this;
  },
});
const cookieDe = u => {
  const v = `${u.id}.${u.versao || 1}.${Date.now() + 864e5}`;
  return `sessao=${v}.${assinar(v)}`;
};
async function chamar(arquivo, { metodo = 'POST', body, query = {}, headers = {}, como = null } = {}) {
  const res = novoRes();
  await require('../api/' + arquivo)({ method: metodo, body, query, headers: { ...(como ? { cookie: cookieDe(como) } : {}), ...headers } }, res);
  return res;
}
let contador = 0;
async function criarUsuario(hash) {
  const n = ++contador,
    u = { id: 'u' + n + '-' + crypto.randomUUID().slice(0, 8), nome: 'Ana ' + n, email: `ana${n}-${crypto.randomUUID().slice(0, 6)}@exemplo.com`, versao: 1 };
  await pool.query('insert into usuarios (id, email, nome, senha_hash) values ($1, $2, $3, $4)', [
    u.id,
    u.email,
    u.nome,
    hash || (await hashSenha('senha-certa-1')),
  ]);
  return u;
}
const titulo = (id, extra = {}) => ({ id, tipo: 'tv', nome: 'Série ' + id, eps: [5], vis: [0], criado: 1, hist: {}, base: null, ...extra });
const sync = (u, corpo) => chamar('_h/sync', { como: u, body: corpo });
const linha = async (u, id) => (await pool.query('select * from titulos where user_id = $1 and id = $2', [u.id, id])).rows[0];

/* ---------- esquema ---------- */
test('esquema: neon/schema.sql (o que o README manda colar no Neon) roda do zero e cria as mesmas tabelas das migrações', { skip: PULAR }, async () => {
  const cli = await pool.connect();
  try {
    await cli.query('create schema aux_schema; set search_path to aux_schema');
    await cli.query(M.schemaCompleto());
    const tabelas = a =>
      cli.query('select table_name from information_schema.tables where table_schema = $1 order by 1', [a]).then(r => r.rows.map(x => x.table_name));
    // O schema.sql, além das tabelas das migrações, cria a tabela de controle `migracoes` já marcando todas como aplicadas (de propósito).
    const [doSchema, dasMigracoes] = [await tabelas('aux_schema'), await tabelas('public')];
    assert.ok(doSchema.includes('migracoes'), 'o schema.sql cria a tabela de controle');
    assert.deepEqual(
      doSchema.filter(t => t !== 'migracoes'),
      dasMigracoes.filter(t => t !== 'migracoes'),
    );
    const { rows } = await cli.query('select count(*)::int as n from aux_schema.migracoes');
    assert.equal(rows[0].n, M.listar().length, 'todas as migrações constam como aplicadas');
  } finally {
    await cli.query('set search_path to public; drop schema if exists aux_schema cascade').catch(() => {});
    cli.release();
  }
});

/* ---------- sincronização e controle de versão ---------- */
test('sync: título novo (sem base) é criado e volta com a versão; /api/dados devolve o que foi salvo', { skip: PULAR }, async () => {
  const u = await criarUsuario();
  const r = await sync(u, { titulos: [titulo('a1', { vis: [2], hist: { '2026-11': 2 }, proximo: { d: '2026-12-01', t: 1, e: 3 } })] });
  assert.equal(r.code, 200);
  assert.deepEqual(r.body.conflitos, []);
  assert.ok(Number(r.body.versoes.a1) > 0);
  const d = await chamar('dados', { metodo: 'GET', como: u });
  assert.equal(d.body.series.length, 1);
  assert.deepEqual(d.body.series[0].vis, [2]);
  assert.deepEqual(d.body.series[0].hist, { '2026-11': 2 });
  assert.equal(Number(d.body.series[0].atualizado), Number(r.body.versoes.a1));
});

test('sync: linha que já existe chegando SEM base vira conflito e não é sobrescrita (null nunca é igual a versão nenhuma)', { skip: PULAR }, async () => {
  const u = await criarUsuario();
  await sync(u, { titulos: [titulo('a1', { nome: 'Original' })] });
  const r = await sync(u, { titulos: [titulo('a1', { nome: 'Invasor', base: null })] });
  assert.deepEqual(r.body.conflitos, ['a1']);
  assert.equal((await linha(u, 'a1')).nome, 'Original');
});

test('sync: base velha é conflito; base atual atualiza e a versão sobe', { skip: PULAR }, async () => {
  const u = await criarUsuario();
  const v1 = Number((await sync(u, { titulos: [titulo('a1')] })).body.versoes.a1);
  const ok = await sync(u, { titulos: [titulo('a1', { vis: [3], base: v1 })] });
  assert.deepEqual(ok.body.conflitos, []);
  const v2 = Number(ok.body.versoes.a1);
  assert.ok(v2 > v1, 'a versão avança a cada gravação');
  assert.deepEqual((await linha(u, 'a1')).vis, [3]);
  const velho = await sync(u, { titulos: [titulo('a1', { vis: [5], base: v1 })] });
  assert.deepEqual(velho.body.conflitos, ['a1']);
  assert.deepEqual((await linha(u, 'a1')).vis, [3], 'a versão velha não sobrescreve');
});

test('sync: tops seguem a mesma regra (jsonb incluído)', { skip: PULAR }, async () => {
  const u = await criarUsuario();
  const top = (extra = {}) => ({ id: 'p1', nome: 'Meu top', itens: [{ t: 'Dark & "x"', sid: null, obs: 'nota' }], criado: 1, base: null, ...extra });
  const v1 = Number((await sync(u, { tops: [top()] })).body.versoes.p1);
  assert.deepEqual((await sync(u, { tops: [top({ nome: 'Sem base' })] })).body.conflitos, ['p1']);
  assert.equal((await sync(u, { tops: [top({ nome: 'Novo nome', base: v1 })] })).body.conflitos.length, 0);
  const { rows } = await pool.query('select nome, itens from tops where user_id = $1 and id = $2', [u.id, 'p1']);
  assert.equal(rows[0].nome, 'Novo nome');
  assert.deepEqual(rows[0].itens[0], { t: 'Dark & "x"', obs: 'nota' }, 'o validador não guarda sid nulo');
});

test('sync: exclusão só vale com a base atual; sem base ou com base velha a linha fica', { skip: PULAR }, async () => {
  const u = await criarUsuario();
  const v1 = Number((await sync(u, { titulos: [titulo('a1'), titulo('a2')] })).body.versoes.a1);
  const v2 = Number((await sync(u, { titulos: [titulo('a1', { vis: [1], base: v1 })] })).body.versoes.a1);
  const r = await sync(u, { del: { titulos: [{ id: 'a1', base: v1 }, 'a2'], tops: [] } }); // base velha; id solto (sem base)
  assert.deepEqual([...r.body.conflitos].sort(), ['a1', 'a2']);
  assert.ok((await linha(u, 'a1')) && (await linha(u, 'a2')), 'nada foi apagado');
  const ok = await sync(u, { del: { titulos: [{ id: 'a1', base: v2 }], tops: [] } });
  assert.deepEqual(ok.body.conflitos, []);
  assert.equal(await linha(u, 'a1'), undefined, 'com a base atual apaga');
});

test('sync: contas são isoladas (mesmo id em outra conta não colide e ninguém mexe no que não é seu)', { skip: PULAR }, async () => {
  const a = await criarUsuario(),
    b = await criarUsuario();
  const va = Number((await sync(a, { titulos: [titulo('mesmo', { nome: 'da Ana' })] })).body.versoes.mesmo);
  const rb = await sync(b, { titulos: [titulo('mesmo', { nome: 'do Beto' })] });
  assert.deepEqual(rb.body.conflitos, [], 'o Beto cria o dele, não colide com o da Ana');
  assert.equal((await linha(a, 'mesmo')).nome, 'da Ana');
  assert.equal((await linha(b, 'mesmo')).nome, 'do Beto');
  const apaga = await sync(b, { del: { titulos: [{ id: 'mesmo', base: va }], tops: [] } }); // base da Ana nunca serve para a linha do Beto
  assert.deepEqual(apaga.body.conflitos, ['mesmo']);
  assert.ok((await linha(b, 'mesmo')) && (await linha(a, 'mesmo')));
});

test('dados: ETag igual devolve 304; ?desde= traz só o que mudou', { skip: PULAR }, async () => {
  const u = await criarUsuario();
  const criados = (await sync(u, { titulos: [titulo('a1'), titulo('a2')] })).body.versoes;
  const cheio = await chamar('dados', { metodo: 'GET', como: u });
  assert.equal(cheio.body.series.length, 2);
  const etag = cheio.h.etag;
  assert.ok(etag);
  assert.equal((await chamar('dados', { metodo: 'GET', como: u, headers: { 'if-none-match': etag } })).code, 304);
  const v3 = Number((await sync(u, { titulos: [titulo('a2', { vis: [1], base: Number(criados.a2) })] })).body.versoes.a2);
  assert.ok(v3 > Number(criados.a1), 'a edição tem versão maior que a do título que não mudou');
  const inc = await chamar('dados', { metodo: 'GET', como: u, query: { desde: String(v3) } });
  assert.deepEqual(
    inc.body.series.map(s => s.id),
    ['a2'],
  );
});

/* ---------- versão por contador, cotas na transação e exclusões registradas (migração 009) ---------- */
const semear = async (u, qtd, prefixo = 'seed') =>
  pool.query(
    `insert into titulos (id, user_id, tipo, nome, eps, vis, criado) select $2 || g, $1, 'tv', 'S', '{1}', '{0}', 1 from generate_series(1, $3::int) g`,
    [u.id, prefixo, qtd],
  );
const semearTops = async (u, qtd) =>
  pool.query(`insert into tops (id, user_id, nome, itens, criado) select 'tp' || g, $1, 'T', '[]'::jsonb, 1 from generate_series(1, $2::int) g`, [u.id, qtd]);
const apagadosDe = async u => (await pool.query('select tipo, id from apagados where user_id = $1 order by tipo, id', [u.id])).rows.map(r => r.tipo + r.id);

test(
  'versão: vem da sequence; pedidos simultâneos da mesma conta recebem versões todas diferentes e a seguinte é maior que todas',
  { skip: PULAR },
  async () => {
    const u = await criarUsuario();
    const rs = await Promise.all([1, 2, 3, 4, 5, 6].map(i => sync(u, { titulos: [titulo('c' + i)] })));
    const vs = rs.map(r => Number(Object.values(r.body.versoes)[0]));
    assert.equal(new Set(vs).size, 6);
    const [m] = (await pool.query('select max(atualizado) as m from titulos where user_id = $1', [u.id])).rows;
    assert.equal(Number(m.m), Math.max(...vs));
    const prox = Number((await sync(u, { titulos: [titulo('c7')] })).body.versoes.c7);
    assert.ok(prox > Math.max(...vs));
  },
);

test('cota: conta cheia recusa título novo (413) e continua aceitando atualizar os que já existem', { skip: PULAR }, async () => {
  const u = await criarUsuario();
  await semear(u, 5000);
  const novo = await sync(u, { titulos: [titulo('novo')] });
  assert.equal(novo.code, 413);
  assert.match(novo.body.erro, /5000/);
  assert.equal((await pool.query('select count(*)::int as n from titulos where user_id = $1', [u.id])).rows[0].n, 5000, 'a transação foi desfeita');
  const base = Number((await linha(u, 'seed1')).atualizado);
  const ok = await sync(u, { titulos: [titulo('seed1', { nome: 'Editado', base })] });
  assert.equal(ok.code, 200);
  assert.equal((await linha(u, 'seed1')).nome, 'Editado');
});

test(
  'cota: dois pedidos simultâneos que juntos passariam do limite => só um entra (a conferência é dentro da transação, com a conta travada)',
  { skip: PULAR },
  async () => {
    const u = await criarUsuario();
    await semear(u, 4997);
    const trio = p => [titulo(p + '1'), titulo(p + '2'), titulo(p + '3')];
    const [a, b] = await Promise.all([sync(u, { titulos: trio('a') }), sync(u, { titulos: trio('b') })]);
    assert.deepEqual([a.code, b.code].sort(), [200, 413]);
    assert.equal((await pool.query('select count(*)::int as n from titulos where user_id = $1', [u.id])).rows[0].n, 5000);

    const v = await criarUsuario();
    await semearTops(v, 199);
    const [c, d] = await Promise.all([1, 2].map(i => sync(v, { tops: [{ id: 'novo' + i, nome: 'T', itens: [], criado: 1, base: null }] })));
    assert.deepEqual([c.code, d.code].sort(), [200, 413]);
    assert.equal((await pool.query('select count(*)::int as n from tops where user_id = $1', [v.id])).rows[0].n, 200);
  },
);

test(
  'exclusões: só o que foi apagado de verdade vira registro; ?desde= recebe `apagados` (e não a lista de ids); recriar o id limpa o registro',
  { skip: PULAR },
  async () => {
    const u = await criarUsuario();
    const v = (await sync(u, { titulos: [titulo('x1'), titulo('x2')], tops: [{ id: 'p1', nome: 'T', itens: [], criado: 1, base: null }] })).body.versoes;
    const top = (await sync(u, { tops: [{ id: 'p2', nome: 'T2', itens: [], criado: 1, base: null }] })).body.versoes;
    const del = await sync(u, { del: { titulos: [{ id: 'x1', base: v.x1 }], tops: [{ id: 'p2', base: top.p2 }] } });
    assert.deepEqual(del.body.conflitos, []);
    assert.deepEqual(await apagadosDe(u), ['Pp2', 'Tx1']);

    const inc = await chamar('dados', { metodo: 'GET', como: u, query: { desde: String(v.x2) } });
    assert.equal(inc.body.parcial, true);
    assert.deepEqual(inc.body.apagados, { series: ['x1'], tops: ['p2'] });
    assert.equal(inc.body.ids, undefined, 'sem a lista de todos os ids');

    const velha = await sync(u, { del: { titulos: [{ id: 'x2', base: Number(v.x2) - 1 }] } });
    assert.deepEqual(velha.body.conflitos, ['x2']);
    assert.deepEqual(await apagadosDe(u), ['Pp2', 'Tx1'], 'conflito não registra exclusão');

    await sync(u, { titulos: [titulo('x1')], tops: [{ id: 'p2', nome: 'T2', itens: [], criado: 1, base: null }] });
    assert.deepEqual(await apagadosDe(u), [], 'o id voltou a existir');
    assert.equal((await chamar('dados', { metodo: 'GET', como: u, query: { desde: String(v.x2) } })).body.apagados.series.length, 0);
  },
);

test('exclusões: ?desde= anterior à última limpeza (poda_ate) cai na lista completa de ids, como antes', { skip: PULAR }, async () => {
  const u = await criarUsuario();
  const v = (await sync(u, { titulos: [titulo('y1'), titulo('y2')] })).body.versoes;
  await sync(u, { del: { titulos: [{ id: 'y1', base: v.y1 }] } });
  await pool.query('update usuarios set poda_ate = $2 where id = $1', [u.id, Number(v.y2) + 1000]);
  const inc = await chamar('dados', { metodo: 'GET', como: u, query: { desde: String(v.y2) } });
  assert.deepEqual(inc.body.ids, { series: ['y2'], tops: [] });
  assert.equal(inc.body.apagados, undefined);
});

test('cron: remove exclusões com mais de 90 dias, guarda até onde limpou (poda_ate) e preserva as recentes', { skip: PULAR }, async () => {
  process.env.CRON_SECRET = 'segredo-do-cron-de-teste';
  const u = await criarUsuario();
  const agora = Date.now();
  await pool.query(`insert into apagados (user_id, tipo, id, versao, criado) values ($1, 'T', 'velho', 777, $2), ($1, 'T', 'novo', 888, $3)`, [
    u.id,
    agora - 100 * 864e5,
    agora,
  ]);
  const r = await chamar('cron', { metodo: 'GET', headers: { authorization: 'Bearer ' + process.env.CRON_SECRET } });
  assert.equal(r.code, 200, JSON.stringify(r.body));
  assert.ok(r.body.exclusoes >= 1);
  assert.deepEqual(await apagadosDe(u), ['Tnovo']);
  assert.equal(Number((await pool.query('select poda_ate from usuarios where id = $1', [u.id])).rows[0].poda_ate), 777);
  // desde antes da poda => lista completa; depois => só os avisos
  assert.ok((await chamar('dados', { metodo: 'GET', como: u, query: { desde: '700' } })).body.ids);
  assert.deepEqual((await chamar('dados', { metodo: 'GET', como: u, query: { desde: '800' } })).body.apagados, { series: ['novo'], tops: [] });
});

test(
  'cron (datas de lançamento): a versão da linha vem da sequence e sobe só quando algo mudou; o aparelho com a versão antiga cai em conflito',
  { skip: PULAR },
  async () => {
    const { atualizarProximos } = require('../api/_atualizar');
    const sql = require('./pg-como-neon').criarSql(pool);
    const u = await criarUsuario();
    const v = (await sync(u, { titulos: [titulo('z1', { tmdb: 424242 })] })).body.versoes;
    const agora = Date.now(),
      buscar = async () => ({ proximo: { d: '2099-12-05', t: 1, e: 2 } });
    const r1 = await atualizarProximos(sql, { agora, hoje: '2026-11-01', buscar });
    assert.ok(r1.atualizados >= 1);
    const depois = await linha(u, 'z1');
    assert.deepEqual(depois.proximo, { d: '2099-12-05', t: 1, e: 2 });
    assert.ok(Number(depois.atualizado) > Number(v.z1));
    // segunda rodada com o mesmo resultado: nada mudou, a versão fica
    await pool.query('update titulos set tmdb_verificado = 0 where user_id = $1', [u.id]);
    const r2 = await atualizarProximos(sql, { agora: agora + 1, hoje: '2026-11-01', buscar });
    assert.equal(r2.atualizados, 0);
    assert.equal(Number((await linha(u, 'z1')).atualizado), Number(depois.atualizado));
    // quem ainda tinha a versão antiga não sobrescreve: conflito
    const velho = await sync(u, { titulos: [titulo('z1', { tmdb: 424242, vis: [3], base: Number(v.z1) })] });
    assert.deepEqual(velho.body.conflitos, ['z1']);
  },
);

/* ---------- contas, senha e limites ---------- */
test('cadastro e login de ponta a ponta: o hash guardado já tem o custo atual; e-mail repetido dá 409 (índice único)', { skip: PULAR }, async () => {
  const email = `novo-${crypto.randomUUID().slice(0, 6)}@exemplo.com`;
  const ip = { 'x-forwarded-for': '10.1.1.' + Math.floor(Math.random() * 200) };
  const c = await chamar('_h/cadastro', { body: { nome: 'Nova', email, senha: 'senha-bem-longa' }, headers: ip });
  assert.equal(c.code, 200);
  const { rows } = await pool.query('select senha_hash from usuarios where email = $1', [email]);
  assert.match(rows[0].senha_hash, /^scrypt\$131072\$8\$1\$/);
  assert.equal((await chamar('_h/login', { body: { email, senha: 'senha-bem-longa' }, headers: ip })).code, 200);
  assert.equal((await chamar('_h/cadastro', { body: { nome: 'Outra', email, senha: 'senha-bem-longa' }, headers: ip })).code, 409);
});

test('login: hash do formato legado é regravado com o custo atual, sem derrubar as outras sessões (versao igual)', { skip: PULAR }, async () => {
  const salt = crypto.randomBytes(16);
  const legado = `scrypt$${salt.toString('hex')}$${crypto.scryptSync('senha-antiga-1', salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex')}`;
  const u = await criarUsuario(legado);
  const r = await chamar('_h/login', { body: { email: u.email, senha: 'senha-antiga-1' }, headers: { 'x-forwarded-for': '10.2.2.2' } });
  assert.equal(r.code, 200);
  const { rows } = await pool.query('select senha_hash, versao from usuarios where id = $1', [u.id]);
  assert.match(rows[0].senha_hash, /^scrypt\$131072\$8\$1\$/);
  assert.equal(rows[0].versao, 1);
  assert.equal(
    (await chamar('_h/login', { body: { email: u.email, senha: 'senha-antiga-1' }, headers: { 'x-forwarded-for': '10.2.2.2' } })).code,
    200,
    'a mesma senha segue valendo',
  );
});

test('login: errar a senha em sequência bloqueia (429) usando a tabela `tentativas` de verdade; acertar limpa o contador', { skip: PULAR }, async () => {
  const u = await criarUsuario();
  const h = { 'x-forwarded-for': '10.3.3.3' };
  const codigos = [];
  for (let i = 0; i < 8; i++) codigos.push((await chamar('_h/login', { body: { email: u.email, senha: 'errada' }, headers: h })).code);
  assert.deepEqual(codigos.slice(0, 5), [401, 401, 401, 401, 401]);
  assert.ok(codigos.includes(429), 'bloqueou: ' + codigos);
  const { rows } = await pool.query("select falhas, ate from tentativas where chave like 'ei:%' and ate > $1", [Date.now()]);
  assert.ok(rows.length >= 1);
  const outro = await criarUsuario();
  await chamar('_h/login', { body: { email: outro.email, senha: 'errada' }, headers: { 'x-forwarded-for': '10.3.3.4' } });
  assert.equal((await chamar('_h/login', { body: { email: outro.email, senha: 'senha-certa-1' }, headers: { 'x-forwarded-for': '10.3.3.4' } })).code, 200);
});

test('conta: excluir apaga a conta e, em cascata, títulos, tops e capas', { skip: PULAR }, async () => {
  const u = await criarUsuario();
  await sync(u, { titulos: [titulo('a1')], tops: [{ id: 'p1', nome: 'Top', itens: [], criado: 1, base: null }] });
  const r = await chamar('_h/conta', { como: u, body: { acao: 'excluir', senha: 'senha-certa-1' } });
  assert.equal(r.code, 200);
  for (const t of ['usuarios', 'titulos', 'tops', 'capas']) {
    const col = t === 'usuarios' ? 'id' : 'user_id';
    assert.equal((await pool.query(`select count(*)::int as n from ${t} where ${col} = $1`, [u.id])).rows[0].n, 0, t);
  }
});
