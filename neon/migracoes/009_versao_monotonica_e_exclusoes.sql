-- 009: versão por contador (sequence) em vez de relógio, e registro das exclusões (tombstones). Seguro rodar de novo.
-- `atualizado` deixa de ser a hora do servidor em ms e passa a vir de versao_seq: sobe sempre, sem depender de relógio de instância.
-- A sequence começa acima de qualquer versão já gravada (e da hora atual), então as versões que os navegadores guardam continuam valendo.
create sequence if not exists versao_seq;
select setval('versao_seq', greatest((select coalesce(max(atualizado), 0) from titulos), (select coalesce(max(atualizado), 0) from tops), (extract(epoch from now()) * 1000)::bigint, (select last_value from versao_seq)));
alter table titulos alter column atualizado set default nextval('versao_seq');
alter table tops alter column atualizado set default nextval('versao_seq');

-- Exclusões: quem sincroniza só o que mudou (?desde=) fica sabendo o que foi apagado sem receber a lista de todos os ids.
-- tipo: T = título, P = top. `versao` vem da mesma sequence; `criado` (ms) serve para a limpeza periódica (cron).
create table if not exists apagados (
  user_id text   not null references usuarios(id) on delete cascade,
  tipo    text   not null check (tipo in ('T', 'P')),
  id      text   not null,
  versao  bigint not null,
  criado  bigint not null,
  primary key (user_id, tipo, id)
);
create index if not exists apagados_user_versao_idx on apagados (user_id, versao);
create index if not exists apagados_criado_idx on apagados (criado);

-- Maior versão de exclusão já removida pela limpeza. Quem pede ?desde= menor ou igual a isto pode ter perdido avisos de exclusão,
-- então o servidor responde com a lista completa de ids (como antes das exclusões registradas).
alter table usuarios add column if not exists poda_ate bigint not null default 0;
