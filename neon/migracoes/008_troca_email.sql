-- 008: confirmação da troca de e-mail. Seguro rodar de novo.
-- Quem pede para trocar o e-mail recebe um link NO ENDEREÇO NOVO; só quando o link é aberto a troca vale.
-- Assim, um erro de digitação não tira da pessoa a recuperação de senha. Como em reset_senha, o banco guarda só o hash do token.
create table if not exists troca_email (
  token_hash text primary key,
  user_id    text not null references usuarios(id) on delete cascade,
  novo_email text not null,
  expira     bigint not null,
  criado     bigint not null
);
create index if not exists troca_email_user_idx on troca_email (user_id);
