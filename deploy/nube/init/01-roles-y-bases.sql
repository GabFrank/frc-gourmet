-- Nube fase 0 (PLAN-nube-fase0.md, 3.2): roles y bases del Postgres de la nube.
-- Idempotente: se puede correr las veces que haga falta. Lo corre init.sh con el superusuario
-- del contenedor (POSTGRES_USER) y las claves que le pasa como variables de psql.
--   psql -v lectura_clave=... -v app_clave=... -f 01-roles-y-bases.sql
\set ON_ERROR_STOP on

SELECT format('CREATE ROLE nube_lectura LOGIN PASSWORD %L CONNECTION LIMIT 20', :'lectura_clave')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nube_lectura') \gexec
SELECT format('ALTER ROLE nube_lectura LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION', :'lectura_clave') \gexec
-- Segunda barrera: aunque un grant se escape, las transacciones del rol son de solo lectura.
ALTER ROLE nube_lectura SET default_transaction_read_only = on;

SELECT format('CREATE ROLE nube_app LOGIN PASSWORD %L CONNECTION LIMIT 10', :'app_clave')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nube_app') \gexec
SELECT format('ALTER ROLE nube_app LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION', :'app_clave') \gexec

SELECT 'CREATE DATABASE nube_bandeja OWNER nube_app' WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'nube_bandeja') \gexec
-- copia_a y copia_b nacen vacías: el primer ciclo de copiar.sh restaura en copia_a.
SELECT 'CREATE DATABASE copia_a' WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'copia_a') \gexec
SELECT 'CREATE DATABASE copia_b' WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'copia_b') \gexec

-- Nadie más que los roles de la nube se conecta a sus bases.
REVOKE ALL ON DATABASE nube_bandeja FROM PUBLIC;
REVOKE ALL ON DATABASE copia_a FROM PUBLIC;
REVOKE ALL ON DATABASE copia_b FROM PUBLIC;
GRANT CONNECT ON DATABASE nube_bandeja TO nube_app;
GRANT CONNECT ON DATABASE copia_a TO nube_lectura;
GRANT CONNECT ON DATABASE copia_b TO nube_lectura;
