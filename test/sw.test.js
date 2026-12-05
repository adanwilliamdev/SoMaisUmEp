const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const codigo = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');

// Executa o sw.js num ambiente falso e devolve os ouvintes registrados.
// Resposta falsa que se clona para ela mesma.
const resposta = (extra = {}) => ({
  ok: true,
  clone() {
    return this;
  },
  ...extra,
});

function carregar({ add = async () => {}, match = async () => undefined, fetchFn = async () => resposta() } = {}) {
  const ouvintes = {},
    gravados = [],
    pedidos = [];
  const cache = {
    add,
    match,
    put: async (k, r) => void gravados.push([k, r]),
    keys: async () => [],
    delete: async () => true,
  };
  const ctx = {
    self: { addEventListener: (n, f) => (ouvintes[n] = f), skipWaiting: () => 'pulou', clients: { claim: async () => {} }, registration: {} },
    caches: { open: async () => cache, keys: async () => [], match, delete: async () => true },
    location: { origin: 'https://app.test', href: 'https://app.test/' },
    URL,
    Response: { error: () => 'erro-de-rede' },
    fetch: (...a) => (pedidos.push(a), fetchFn(...a)),
    console,
  };
  vm.createContext(ctx);
  vm.runInContext(codigo, ctx);
  return { ouvintes, gravados, pedidos };
}

const evento = extra => {
  return {
    espera: null,
    waitUntil(p) {
      this.espera = p;
    },
    respondido: null,
    respondWith(p) {
      this.respondido = p;
    },
    ...extra,
  };
};

test('sw: se um arquivo essencial não baixa, a instalação falha (e o worker antigo continua valendo)', async () => {
  const bom = carregar();
  const e1 = evento();
  bom.ouvintes.install(e1);
  assert.equal(await e1.espera, 'pulou');

  const ruim = carregar({
    add: async u => {
      if (u === '/style.css') throw new Error('HTTP 500');
    },
  });
  const e2 = evento();
  ruim.ouvintes.install(e2);
  await assert.rejects(e2.espera, /não baixou \/style\.css/);
});

test('sw: a página de aviso offline faz parte do cache inicial e existe em public/', () => {
  assert.match(codigo, /'\/offline'/);
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'offline.html'), 'utf8');
  assert.match(html, /Sem conexão/);
  assert.doesNotMatch(html, /<script|style=|<style/, 'a CSP não permite código nem estilo embutido');
});

test('sw: navegação sem internet abre o app em "/" e a página de aviso nos demais endereços', async () => {
  const vistos = [];
  const { ouvintes } = carregar({
    fetchFn: async () => {
      throw new Error('offline');
    },
    match: async u => (vistos.push(u), u === '/' ? 'copia-do-app' : u === '/offline' ? 'pagina-offline' : undefined),
  });
  const nav = url => {
    const e = evento({ request: { method: 'GET', url, mode: 'navigate' } });
    ouvintes.fetch(e);
    return e.respondido;
  };
  assert.equal(await nav('https://app.test/'), 'copia-do-app');
  assert.equal(await nav('https://app.test/t/abc123'), 'pagina-offline');
});

test('sw: imagens do TMDb são buscadas em modo CORS (cota real, não 7 MB por imagem opaca) e guardadas pela URL', async () => {
  const resp = resposta();
  const { ouvintes, gravados, pedidos } = carregar({ fetchFn: async () => resp });
  const url = 'https://image.tmdb.org/t/p/w342/a.jpg';
  const e = evento({ request: { method: 'GET', url, mode: 'no-cors' } });
  ouvintes.fetch(e);
  assert.equal(await e.respondido, resp);
  assert.deepEqual(JSON.parse(JSON.stringify(pedidos[0])), [url, { mode: 'cors', credentials: 'omit' }]); // JSON: o vm cria objetos de outro "realm"
  assert.equal(gravados[0][0], url);
});

test('sw: se o servidor da imagem não aceita CORS, mostra a imagem pelo pedido original e não guarda', async () => {
  const opaca = { ok: false, type: 'opaque' };
  let n = 0;
  const { ouvintes, gravados } = carregar({
    fetchFn: async () => {
      if (n++ === 0) throw new TypeError('CORS');
      return opaca;
    },
  });
  const e = evento({ request: { method: 'GET', url: 'https://x.public.blob.vercel-storage.com/capas/u/1.jpg', mode: 'no-cors' } });
  ouvintes.fetch(e);
  assert.equal(await e.respondido, opaca);
  assert.equal(gravados.length, 0, 'resposta opaca não vai para o cache');
});

test('sw: imagem pedida pelo canvas (modo cors) continua indo direto à rede', () => {
  const { ouvintes } = carregar();
  const e = evento({ request: { method: 'GET', url: 'https://image.tmdb.org/t/p/w342/a.jpg', mode: 'cors' } });
  ouvintes.fetch(e);
  assert.equal(e.respondido, null);
});
