// Limite de tentativas guardado no banco (funciona em serverless, onde a memória não é compartilhada).
const crypto = require('crypto');
const { erro } = require('./_erro');

const MIN = 6e4;
// 'limite' falhas seguidas bloqueiam por 15 min; a cada 3 falhas a mais o bloqueio dobra (máx. 24 h).
const bloqueioMs = (falhas, limite = 5) => (falhas < limite ? 0 : Math.min(15 * MIN * 2 ** Math.floor((falhas - limite) / 3), 24 * 60 * MIN));

const hash = v => crypto.createHash('sha256').update(String(v)).digest('hex').slice(0, 32);
// De onde vem o IP do cliente. Na Vercel, `x-forwarded-for` é reescrito pela própria plataforma (o primeiro valor é o do cliente
// e não dá para forjá-lo). Se um dia houver outro proxy na frente (Cloudflare, nginx...), esse cabeçalho passa a ser falsificável
// e o limite por IP perde o sentido: defina IP_CABECALHO com o cabeçalho que SÓ o seu proxy preenche (ex.: cf-connecting-ip).
const ipDe = req => {
  const h = req.headers || {};
  const proprio = String(process.env.IP_CABECALHO || '')
    .trim()
    .toLowerCase();
  const valor =
    (proprio && h[proprio]) || String(h['x-forwarded-for'] || '').split(',')[0] || h['x-real-ip'] || (req.socket && req.socket.remoteAddress) || 'desconhecido';
  return String(valor).trim();
};
// Limites do login. O principal é por PAR e-mail+IP (5 erros): quem erra a senha de outra pessoa só bloqueia a si mesmo, não o dono da conta.
// O limite por e-mail sozinho é alto (30) e existe só contra quem tenta de muitos IPs diferentes; o por IP (100) é rede de segurança
// contra varredura de muitos e-mails e fica alto de propósito: operadoras móveis brasileiras põem muita gente atrás do mesmo IP (CGNAT).
const LIMITE_IP = 100,
  LIMITE_EMAIL_IP = 5,
  LIMITE_EMAIL = 30;
// A chave do par começa com "ei:<hash do e-mail>:", para dar para apagar todas as de um e-mail de uma vez (veja limparEmail).
const chaves = (req, email) => [
  { k: 'ip:' + hash(ipDe(req)), limite: LIMITE_IP },
  ...(email
    ? [
        { k: 'ei:' + hash(email) + ':' + hash(ipDe(req)), limite: LIMITE_EMAIL_IP },
        { k: 'em:' + hash(email), limite: LIMITE_EMAIL },
      ]
    : []),
];
// Contadores separados por finalidade (ex.: 'rs' = recuperar senha), para não misturar com os do login.
const chavesDe = (req, prefixo, { ip = LIMITE_IP, alvo = null, limiteAlvo = 5 } = {}) => [
  { k: prefixo + '-ip:' + hash(ipDe(req)), limite: ip },
  ...(alvo ? [{ k: prefixo + ':' + hash(alvo), limite: limiteAlvo }] : []),
];

// Janela fixa: no máximo `limite` usos por `janelaMs` (ex.: 30 cadastros por dia por IP). Ao chegar no limite, bloqueia até o
// fim da janela; na janela seguinte a chave é outra e o contador recomeça do zero. Não usa o bloqueio crescente do login.
const janela = (prefixo, alvo, limite, janelaMs, agora = Date.now()) => {
  const n = Math.floor(agora / janelaMs);
  return { k: `${prefixo}:${hash(alvo)}:${n}`, limite, fixoAte: (n + 1) * janelaMs };
};

async function verificar(sql, lista) {
  const rows = await sql`select ate from tentativas where chave = any(${lista.map(c => c.k)}) and ate > ${Date.now()}`;
  if (rows.length) {
    const resta = Math.max(...rows.map(r => Number(r.ate))) - Date.now();
    throw erro(`Muitas tentativas. Tente de novo em ${Math.max(1, Math.ceil(resta / MIN))} min.`, 429);
  }
}

// Cada chave é independente das outras: as gravações rodam em paralelo (uma ida ao banco em vez de duas ou três por tentativa errada).
async function registrarFalha(sql, lista) {
  const agora = Date.now();
  await Promise.all(
    lista.map(async ({ k, limite, fixoAte }) => {
      const [r] = await sql`
      insert into tentativas (chave, falhas, ate, ultima) values (${k}, 1, 0, ${agora})
      on conflict (chave) do update set
        falhas = case when tentativas.ultima < ${agora - 864e5} then 1 else tentativas.falhas + 1 end, ultima = ${agora}
      returning falhas`;
      const ms = fixoAte ? (r.falhas >= limite ? fixoAte - agora : 0) : bloqueioMs(r.falhas, limite);
      if (ms > 0) await sql`update tentativas set ate = ${agora + ms} where chave = ${k}`;
    }),
  );
}

const limpar = (sql, lista) => sql`delete from tentativas where chave = any(${lista.map(c => c.k)})`;
// Apaga os contadores de login de um e-mail (o geral e o de cada IP). Usado quando a senha é redefinida.
const limparEmail = (sql, email) => sql`delete from tentativas where chave = ${'em:' + hash(email)} or chave like ${'ei:' + hash(email) + ':%'}`;

module.exports = { LIMITE_IP, LIMITE_EMAIL_IP, LIMITE_EMAIL, janela, bloqueioMs, chaves, chavesDe, hash, verificar, registrarFalha, limpar, limparEmail, ipDe };
