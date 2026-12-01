-- Rolls back 011. Export first (npm run private:export): this drops the stored manual text.
begin;
drop table if exists team_documents;
delete from schema_migrations where version = '011_team_documents.sql';
commit;
