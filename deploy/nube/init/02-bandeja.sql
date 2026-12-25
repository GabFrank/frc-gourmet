-- Nube fase 0 (PLAN-nube-fase0.md, 3.2, 3.3 y 3.6): tablas de la base nube_bandeja.
-- Idempotente. Mismo esquema que asegurarEsquemaBandeja() (electron/services/nube/bandeja.service.ts),
-- que la app vuelve a asegurar al arrancar; acá se crean antes para que copiar.sh pueda
-- escribir nube_estado en el primer ciclo, con la app todavía apagada.
-- Se corre conectado a nube_bandeja como nube_app (dueño de las tablas).
\set ON_ERROR_STOP on
REVOKE ALL ON SCHEMA public FROM PUBLIC;
CREATE TABLE IF NOT EXISTS "pedido_remoto" (
  "uuid" varchar(36) PRIMARY KEY NOT NULL,
  "tipo" varchar(20) NOT NULL,
  "version_esquema" integer NOT NULL,
  "payload" text NOT NULL,
  "pedido_por_usuario_id" integer NOT NULL,
  "estado" varchar(20) NOT NULL,
  "vale_id" integer NULL,
  "motivo" text NULL,
  "intentos" integer NOT NULL DEFAULT 0,
  "creado_en" TIMESTAMP NOT NULL DEFAULT now(),
  "tomado_en" TIMESTAMP NULL,
  "resuelto_en" TIMESTAMP NULL
);
CREATE TABLE IF NOT EXISTS "nube_estado" ("clave" varchar(60) PRIMARY KEY NOT NULL, "valor" text NULL);
CREATE TABLE IF NOT EXISTS "nube_sesion" (
  "id" SERIAL PRIMARY KEY,
  "token_hash" varchar(64) NOT NULL UNIQUE,
  "usuario_id" integer NOT NULL,
  "emitido_en" TIMESTAMP NOT NULL DEFAULT now(),
  "vence_en" TIMESTAMP NOT NULL,
  "revocado_en" TIMESTAMP NULL,
  "ip" varchar(64) NULL,
  "user_agent" varchar(300) NULL
);
CREATE TABLE IF NOT EXISTS "nube_auditoria" (
  "id" SERIAL PRIMARY KEY,
  "evento" varchar(40) NOT NULL,
  "usuario_id" integer NULL,
  "detalle" text NULL,
  "creado_en" TIMESTAMP NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "IDX_pedido_remoto_estado" ON "pedido_remoto" ("estado", "creado_en");
CREATE INDEX IF NOT EXISTS "IDX_nube_sesion_usuario" ON "nube_sesion" ("usuario_id");
-- La bandeja arranca cerrada: se abre desde la app (nube-bandeja-abrir) cuando Gabriel lo decide.
INSERT INTO "nube_estado" ("clave","valor") VALUES ('bandeja_abierta','false') ON CONFLICT ("clave") DO NOTHING;
