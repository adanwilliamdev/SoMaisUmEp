// Testes de public/js/armazem.js: a cópia local no IndexedDB (fake-indexeddb), a migração da chave antiga do localStorage,
// a escolha da cópia mais recente e o plano B quando o IndexedDB não funciona.
require('fake-indexeddb/auto');
globalThis.localStorage = (() => {
  const m = new Map();
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), clear: () => m.clear() };
})();

const test = require('node:test');
const assert = require('node:assert/strict');
const idbOriginal = globalThis.indexedDB;
// O módulo é importado UMA vez (várias cópias com "?x=" inflariam o relatório de cobertura, que conta cada cópia como um arquivo).
// Entre os testes, apagar o banco avisa a conexão aberta (versionchange): o módulo a fecha e esquece, e o teste seguinte começa do zero.
let A;
async function ambiente() {
  A ??= await import('../public/js/armazem.js');
  globalThis.indexedDB = idbOriginal;
  await new Promise((ok, no) => {
    const r = idbOriginal.deleteDatabase('smue');
    r.onsuccess = ok;
    r.onerror = no;
  });
  localStorage.clear();
  return A;
}
test.afterEach(() => {
  globalThis.indexedDB = idbOriginal;
});

const copia = (extra = {}) => ({ uid: 'u1', series: [{ id: 'a', nome: 'A' }], tops: [], remoto: {}, ver: {}, cursor: 7, em: 100, ...extra });

test('grava e lê pelo IndexedDB, sem usar o localStorage', async () => {
  const A = await ambiente();
  assert.equal(await A.lerSnap(), null, 'vazio no começo');
  assert.equal(await A.guardarSnap(copia()), true);
  assert.equal(localStorage.getItem('smue:snap'), null, 'o localStorage não é tocado');
  assert.deepEqual(await A.lerSnap(), copia());
});

test('cabe uma biblioteca grande que estouraria os ~5 MB do localStorage', async () => {
  const A = await ambiente();
  const series = Array.from({ length: 5000 }, (_, i) => ({ id: 's' + i, nome: 'Série ' + i, sinopse: 'x'.repeat(1500), eps: [10], vis: [0], hist: {} }));
  const grande = copia({ series, remoto: Object.fromEntries(series.map(s => ['T' + s.id, JSON.stringify(s)])) });
  assert.ok(JSON.stringify(grande).length > 15e6, 'passa de 15 MB serializado');
  assert.equal(await A.guardarSnap(grande), true);
  assert.equal((await A.lerSnap()).series.length, 5000);
});

test('migração: a cópia antiga do localStorage é lida e, ao gravar no IndexedDB, a chave antiga some', async () => {
  const A = await ambiente();
  localStorage.setItem('smue:snap', JSON.stringify(copia({ cursor: 3 })));
  assert.equal((await A.lerSnap()).cursor, 3, 'lê a cópia antiga');
  await A.guardarSnap(copia({ cursor: 9, em: 200 }));
  assert.equal(localStorage.getItem('smue:snap'), null);
  assert.equal((await A.lerSnap()).cursor, 9);
});

test('se as duas existem (uma gravação falhou), vale a mais recente', async () => {
  const A = await ambiente();
  await A.guardarSnap(copia({ cursor: 1, em: 100 }));
  localStorage.setItem('smue:snap', JSON.stringify(copia({ cursor: 2, em: 500 })));
  assert.equal((await A.lerSnap()).cursor, 2);
  localStorage.setItem('smue:snap', JSON.stringify(copia({ cursor: 3, em: 50 })));
  assert.equal((await A.lerSnap()).cursor, 1);
});

test('apagarSnap remove as duas cópias (ao sair da conta nada fica no aparelho)', async () => {
  const A = await ambiente();
  await A.guardarSnap(copia());
  localStorage.setItem('smue:snap', JSON.stringify(copia()));
  await A.apagarSnap();
  assert.equal(localStorage.getItem('smue:snap'), null);
  assert.equal(await A.lerSnap(), null);
});

test('gravações em sequência terminam na ordem: a última vence e apagar depois de gravar apaga', async () => {
  const A = await ambiente();
  const p = [A.guardarSnap(copia({ cursor: 1 })), A.guardarSnap(copia({ cursor: 2 })), A.guardarSnap(copia({ cursor: 3 }))];
  await Promise.all(p);
  assert.equal((await A.lerSnap()).cursor, 3);
  const g = A.guardarSnap(copia({ cursor: 4 }));
  const d = A.apagarSnap();
  await Promise.all([g, d]);
  assert.equal(await A.lerSnap(), null);
});

test('sem IndexedDB: cai no localStorage e devolve true; se nem ele couber, devolve false', async () => {
  const A = await ambiente();
  globalThis.indexedDB = undefined;
  assert.equal(await A.guardarSnap(copia()), true);
  assert.equal(JSON.parse(localStorage.getItem('smue:snap')).cursor, 7);
  assert.equal((await A.lerSnap()).cursor, 7);
  const guardado = localStorage.setItem;
  localStorage.setItem = () => {
    throw new Error('QuotaExceededError');
  };
  try {
    assert.equal(await A.guardarSnap(copia()), false);
  } finally {
    localStorage.setItem = guardado;
  }
});

test('IndexedDB que falha ao abrir: usa o plano B e tenta de novo na vez seguinte', async () => {
  const A = await ambiente();
  const real = globalThis.indexedDB;
  globalThis.indexedDB = {
    open() {
      const r = {};
      setTimeout(() => {
        r.error = new Error('bloqueado');
        r.onerror();
      }, 0);
      return r;
    },
  };
  assert.equal(await A.guardarSnap(copia({ cursor: 5 })), true, 'gravou no localStorage');
  assert.equal(JSON.parse(localStorage.getItem('smue:snap')).cursor, 5);
  globalThis.indexedDB = real; // voltou a funcionar
  assert.equal(await A.guardarSnap(copia({ cursor: 6, em: 300 })), true);
  assert.equal(localStorage.getItem('smue:snap'), null, 'e a chave antiga foi embora');
  assert.equal((await A.lerSnap()).cursor, 6);
});

const quebrado = {
  open() {
    const r = {};
    setTimeout(() => {
      r.error = new Error('bloqueado');
      r.onerror();
    }, 0);
    return r;
  },
};

test('IndexedDB que lança ao abrir (open lança): usa o localStorage', async () => {
  const A = await ambiente();
  globalThis.indexedDB = {
    open() {
      throw new Error('SecurityError');
    },
  };
  assert.equal(await A.guardarSnap(copia({ cursor: 8 })), true);
  assert.equal((await A.lerSnap()).cursor, 8);
});

test('banco apagado por fora (ou conexão fechada pelo navegador): reabre sozinho na vez seguinte', async () => {
  const A = await ambiente();
  await A.guardarSnap(copia({ cursor: 1 }));
  await new Promise((ok, no) => {
    const r = indexedDB.deleteDatabase('smue'); // avisa a conexão aberta (versionchange): o módulo fecha e esquece
    r.onsuccess = ok;
    r.onerror = no;
  });
  assert.equal(await A.lerSnap(), null, 'banco novo, vazio');
  assert.equal(await A.guardarSnap(copia({ cursor: 2 })), true);
  assert.equal((await A.lerSnap()).cursor, 2);
});

test('leitura e exclusão com IndexedDB quebrado não lançam: leem/limpam o localStorage', async () => {
  const A = await ambiente();
  localStorage.setItem('smue:snap', JSON.stringify(copia({ cursor: 4 })));
  globalThis.indexedDB = quebrado;
  assert.equal((await A.lerSnap()).cursor, 4);
  await A.apagarSnap();
  assert.equal(localStorage.getItem('smue:snap'), null);
});

test('sem IndexedDB: apagarSnap só limpa o localStorage', async () => {
  const A = await ambiente();
  localStorage.setItem('smue:snap', JSON.stringify(copia()));
  globalThis.indexedDB = undefined;
  await A.apagarSnap();
  assert.equal(localStorage.getItem('smue:snap'), null);
  assert.equal(await A.lerSnap(), null);
});
