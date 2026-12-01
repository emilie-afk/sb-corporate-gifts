-- 011 — Team documents.
-- Text the team writes for itself (today only the "How to use" manual) is stored here instead of in the source code,
-- so working procedures stay in the private database and are shown only to signed-in team members.
-- Additive. Rollback: db/rollback/011_team_documents.down.sql
create table team_documents (
  key text primary key check (key in ('manual')),
  body text not null check (length(body) <= 100000),
  version integer not null default 1,
  updated_by text not null,
  auth_subject text,
  updated_at timestamptz not null default now()
);
