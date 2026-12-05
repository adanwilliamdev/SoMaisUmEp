const { db, rota, erro } = require('../_lib');
const L = require('../_limite');
const T = require('../_token');

// Confirma a troca de e-mail com o token enviado ao endereço novo. O token é consumido na mesma instrução que troca o
// e-mail (um único comando SQL: ou tudo, ou nada). Pública de propósito: quem abre o link pode estar em outro navegador.
// E-mail que alguém criou conta no meio-tempo faz o UPDATE falhar (23505) e, como é um comando só, o token não é consumido.
module.exports = rota(
  'POST',
  async (req, res) => {
    const sql = db(),
      b = req.body || {};
    const lim = L.chavesDe(req, 'ce', { ip: 60 });
    await L.verificar(sql, lim);
    if (!T.valido(b.token)) {
      await L.registrarFalha(sql, lim);
      throw erro('Link inválido ou expirado. Peça a troca de novo.');
    }

    let u;
    try {
      [u] = await sql`
      with t as (delete from troca_email where token_hash = ${T.hashToken(b.token)} and expira > ${Date.now()} returning user_id, novo_email)
      update usuarios set email = (select novo_email from t) where id in (select user_id from t) returning id, email`;
    } catch (e) {
      if ((e && (e.code || (e.sourceError && e.sourceError.code))) === '23505') throw erro('Este e-mail já está em uso por outra conta.', 409);
      throw e;
    }
    if (!u) {
      await L.registrarFalha(sql, lim);
      throw erro('Link inválido ou expirado. Peça a troca de novo.');
    }

    // Links de redefinição de senha e outras trocas pendentes eram do e-mail antigo: deixam de valer.
    await sql.transaction([sql`delete from reset_senha where user_id = ${u.id}`, sql`delete from troca_email where user_id = ${u.id}`]);
    res.json({ ok: true, email: u.email });
  },
  true,
);
