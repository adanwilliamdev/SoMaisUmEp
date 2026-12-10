// Armazenamento da cópia local (offline) dos dados.
// Antes ficava no localStorage (~5 MB) e a cópia guardava os dados duas vezes (lista + o que o servidor já tem), ocupando 2–3× a
// biblioteca: com milhares de títulos o limite estourava e a falha passava em silêncio (sem cópia, sem aviso).
// Agora fica no IndexedDB (centenas de MB). Se ele não existir ou falhar (modo privado antigo, WebView restrito), cai no localStorage.
// `guardarSnap` devolve true/false: quem chama avisa a pessoa quando nem o plano B coube.
// Há sempre no máximo uma cópia "viva": ao gravar no IndexedDB a chave antiga do localStorage é removida (migração automática), e, se as
// duas existirem (uma gravação falhou), vale a mais recente (campo `em`).
import { lerJSON, apagar } from './util.js';

const BANCO = 'smue',
  LOJA = 'copia',
  REG = 'atual',
  LEGADO = 'smue:snap';

const temIDB = () => typeof indexedDB !== 'undefined' && !!indexedDB;

let abrindo = null;
function abrir() {
  if (!temIDB()) return Promise.reject(new Error('sem IndexedDB'));
  abrindo ??= new Promise((ok, no) => {
    let r;
    try {
      r = indexedDB.open(BANCO, 1);
    } catch (e) {
      return no(e);
    }
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains(LOJA)) r.result.createObjectStore(LOJA);
    };
    r.onsuccess = () => {
      const bd = r.result;
      // Outra aba atualizando o banco, ou o navegador fechando a conexão: reabre na próxima vez.
      bd.onversionchange = bd.onclose = () => {
        abrindo = null;
        try {
          bd.close();
        } catch {
          /* já fechado */
        }
      };
      ok(bd);
    };
    r.onerror = () => no(r.error);
  });
  return abrindo.catch(e => {
    abrindo = null;
    throw e;
  });
}

// Uma transação por chamada; só resolve quando ela foi confirmada (oncomplete), isto é, quando o dado está mesmo gravado.
const transacao = (modo, fn) =>
  abrir().then(
    bd =>
      new Promise((ok, no) => {
        const t = bd.transaction(LOJA, modo),
          r = fn(t.objectStore(LOJA));
        t.oncomplete = () => ok(r && r.result);
        t.onerror = t.onabort = () => no(t.error || new Error('transação cancelada'));
      }),
  );

export async function lerSnap() {
  let idb = null;
  if (temIDB()) {
    try {
      idb = (await transacao('readonly', s => s.get(REG))) || null;
    } catch {
      /* usa o localStorage */
    }
  }
  const velha = lerJSON(LEGADO);
  if (!idb) return velha;
  return velha && (velha.em || 0) > (idb.em || 0) ? velha : idb;
}

export async function guardarSnap(v) {
  if (temIDB()) {
    try {
      await transacao('readwrite', s => s.put(v, REG));
      apagar(LEGADO);
      return true;
    } catch {
      /* cota cheia ou bloqueado: tenta o localStorage */
    }
  }
  try {
    localStorage.setItem(LEGADO, JSON.stringify(v));
    return true;
  } catch {
    return false;
  }
}

// A chave antiga some na hora; a do IndexedDB, quando a transação confirmar (aguarde antes de seguir, ex.: ao sair da conta).
export async function apagarSnap() {
  apagar(LEGADO);
  if (!temIDB()) return;
  try {
    await transacao('readwrite', s => s.delete(REG));
  } catch {
    /* sem IndexedDB utilizável: não há o que apagar */
  }
}
