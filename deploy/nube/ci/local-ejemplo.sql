-- Nube fase 0, prueba de contenedores: base «del local» de EJEMPLO (no es el esquema real de
-- Gourmet: solo lo que copiar.sh mira). La carga probar.sh en el Postgres `local` del compose de prueba.
--   psql -v copia_clave=... -f local-ejemplo.sql
-- - typeorm_migrations con la baseline de Postgres (la imagen la conoce seguro).
-- - Tablas normales con filas: ventas (copiar.sh exige ventas > 0), productos.
-- - Tablas de exclusiones.txt CON filas: refresh_tokens, device_auth_codes, tienda_tarjetas_guardadas
--   (tienen que llegar vacías a la copia).
-- - Las tablas de las líneas «columna» de exclusiones.txt (copiar.sh hace UPDATE ... = NULL y
--   falla si no existen): pdv_mesas.qr_token, cuentas_cliente.password_hash,
--   pedidos_online.seguimiento_token_hash, con valores (tienen que llegar en NULL).
\set ON_ERROR_STOP on

CREATE TABLE typeorm_migrations (id SERIAL PRIMARY KEY, "timestamp" bigint NOT NULL, name varchar NOT NULL);
INSERT INTO typeorm_migrations ("timestamp", name) VALUES (1778380893207, 'BaselinePostgres1778380893207');

CREATE TABLE productos (id SERIAL PRIMARY KEY, nombre varchar(80) NOT NULL, precio numeric(14,2) NOT NULL);
INSERT INTO productos (nombre, precio) VALUES ('Hamburguesa', 35000), ('Lomito', 42000), ('Gaseosa', 10000);

CREATE TABLE ventas (id SERIAL PRIMARY KEY, producto_id integer REFERENCES productos(id), total numeric(14,2) NOT NULL,
  estado varchar(20) NOT NULL DEFAULT 'CONCLUIDA', creado_en timestamp NOT NULL DEFAULT now());
INSERT INTO ventas (producto_id, total) VALUES (1, 35000), (2, 84000), (3, 10000), (1, 70000);

CREATE TABLE refresh_tokens (id SERIAL PRIMARY KEY, usuario_id integer NOT NULL, token_hash varchar(64) NOT NULL);
INSERT INTO refresh_tokens (usuario_id, token_hash) VALUES (1, 'secreto-refresh-1'), (2, 'secreto-refresh-2');

CREATE TABLE device_auth_codes (id SERIAL PRIMARY KEY, codigo varchar(20) NOT NULL);
INSERT INTO device_auth_codes (codigo) VALUES ('ABCD-1234'), ('EFGH-5678');

CREATE TABLE tienda_tarjetas_guardadas (id SERIAL PRIMARY KEY, cliente_id integer NOT NULL, token_pasarela varchar(80) NOT NULL);
INSERT INTO tienda_tarjetas_guardadas (cliente_id, token_pasarela) VALUES (7, 'tok-tarjeta-secreta');

CREATE TABLE pdv_mesas (id SERIAL PRIMARY KEY, numero integer NOT NULL, qr_token varchar(64));
INSERT INTO pdv_mesas (numero, qr_token) VALUES (1, 'qr-secreto-1'), (2, 'qr-secreto-2');

CREATE TABLE cuentas_cliente (id SERIAL PRIMARY KEY, email varchar(120) NOT NULL, password_hash varchar(100));
INSERT INTO cuentas_cliente (email, password_hash) VALUES ('cliente@ejemplo.com', '$2b$10$hashdeprueba');

CREATE TABLE pedidos_online (id SERIAL PRIMARY KEY, total numeric(14,2) NOT NULL, seguimiento_token_hash varchar(64));
INSERT INTO pedidos_online (total, seguimiento_token_hash) VALUES (50000, 'hash-seguimiento-secreto');

-- El usuario con que la nube lee el local (como en Don Franco: solo lectura).
SELECT format('CREATE ROLE nube_copia LOGIN PASSWORD %L', :'copia_clave') \gexec
GRANT pg_read_all_data TO nube_copia;
