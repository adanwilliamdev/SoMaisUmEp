const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const L = require('../api/_limite');

const req = ip => ({ headers: { 'x-forwarded-for': ip } });

test('login: o bloqueio principal é por par e-mail+IP (quem erra de fora não trava o dono da conta)', () => {
  const dono = L.chaves(req('10.0.0.1'), 'ana@exemplo.com'),
    intruso = L.chaves(req('10.0.0.2'), 'ana@exemplo.com');
  const par = l => l.find(c => c.k.startsWith('ei:'));
  assert.notEqual(par(dono).k, par(intruso).k, 'IPs diferentes, contadores diferentes');
  assert.equal(par(dono).limite, 5);
  assert.equal(par(dono).k, L.chaves(req('10.0.0.1'), 'ana@exemplo.com').find(c => c.k.startsWith('ei:')).k, 'mesmo par, mesma chave');
  assert.match(par(dono).k, new RegExp('^ei:' + L.hash('ana@exemplo.com') + ':[a-f0-9]{32}$'), 'prefixo do e-mail permite apagar todas de uma vez');
});

test('login: o limite só por e-mail é alto (só contra ataque de muitos IPs) e o por IP continua alto (CGNAT)', () => {
  const l = L.chaves(req('10.0.0.1'), 'ana@exemplo.com');
  assert.equal(l.find(c => c.k.startsWith('em:')).limite, L.LIMITE_EMAIL);
  assert.ok(L.LIMITE_EMAIL >= 20 && L.LIMITE_EMAIL > L.LIMITE_EMAIL_IP * 3);
  assert.equal(l.find(c => c.k.startsWith('ip:')).limite, L.LIMITE_IP);
  assert.equal(L.chaves(req('10.0.0.1'), null).length, 1, 'sem e-mail válido só vale o IP');
});

test('limparEmail apaga o contador geral e o de cada IP do e-mail', async () => {
  const vistos = [];
  const sql = (st, ...v) => (vistos.push({ t: st.join('?'), v }), Promise.resolve([]));
  await L.limparEmail(sql, 'ana@exemplo.com');
  assert.equal(vistos.length, 1);
  assert.match(vistos[0].t, /chave = \? or chave like \?/);
  assert.deepEqual(vistos[0].v, ['em:' + L.hash('ana@exemplo.com'), 'ei:' + L.hash('ana@exemplo.com') + ':%']);
});

test('ipDe: usa x-forwarded-for por padrão e o cabeçalho próprio quando IP_CABECALHO está definido', () => {
  const r = { headers: { 'x-forwarded-for': '1.1.1.1, 9.9.9.9', 'cf-connecting-ip': '2.2.2.2' }, socket: { remoteAddress: '3.3.3.3' } };
  const antes = process.env.IP_CABECALHO;
  try {
    delete process.env.IP_CABECALHO;
    assert.equal(L.ipDe(r), '1.1.1.1');
    process.env.IP_CABECALHO = 'CF-Connecting-IP';
    assert.equal(L.ipDe(r), '2.2.2.2', 'o cabeçalho do proxy de confiança vence (e o nome não diferencia maiúsculas)');
    assert.equal(L.ipDe({ headers: {}, socket: { remoteAddress: '3.3.3.3' } }), '3.3.3.3', 'sem cabeçalho, cai no socket');
    assert.equal(L.ipDe({ headers: {} }), 'desconhecido');
  } finally {
    if (antes === undefined) delete process.env.IP_CABECALHO;
    else process.env.IP_CABECALHO = antes;
  }
});

test('vercel.json: isolamento entre origens (COOP e CORP) além dos cabeçalhos que já existiam', () => {
  const v = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8'));
  const todos = Object.fromEntries(v.headers.find(h => h.source === '/(.*)').headers.map(h => [h.key, h.value]));
  assert.equal(todos['Cross-Origin-Opener-Policy'], 'same-origin');
  assert.equal(todos['Cross-Origin-Resource-Policy'], 'same-origin');
  assert.equal(todos['X-Frame-Options'], 'DENY');
});

test('migração 008 e schema: a tabela troca_email existe e cai junto com a conta', () => {
  const mig = fs.readFileSync(path.join(__dirname, '..', 'neon', 'migracoes', '008_troca_email.sql'), 'utf8');
  const schema = fs.readFileSync(path.join(__dirname, '..', 'neon', 'schema.sql'), 'utf8');
  assert.match(mig, /references usuarios\(id\) on delete cascade/);
  assert.match(schema, /create table if not exists troca_email/);
  assert.match(schema, /'008_troca_email'/);
});
