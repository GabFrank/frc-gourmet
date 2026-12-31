import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Red de convenios, G1 base (#381, docs/planes/PLAN-red-convenios.md).
 *
 * ESTRICTAMENTE ADITIVO: tablas nuevas vacías y una columna nueva en `empresa` con
 * `red_convenios_habilitada = false`. Con eso apagado no corre el worker ni responde el receptor.
 */
export class RedConveniosBase1795400000000 implements MigrationInterface {
  name = 'RedConveniosBase1795400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isPg = queryRunner.connection.options.type === 'postgres';
    const pk = isPg ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT';
    const ts = isPg ? 'TIMESTAMP' : 'datetime';
    const ahora = isPg ? 'now()' : "datetime('now')";
    const bool = isPg ? 'BOOLEAN' : 'boolean';
    const falso = isPg ? 'false' : '0';
    const verdadero = isPg ? 'true' : '1';

    if (!(await queryRunner.hasTable('red_empresas_par'))) {
      await queryRunner.query(`CREATE TABLE "red_empresas_par" (
        "id" ${pk},
        "nombre" varchar(120) NOT NULL,
        "ruc" varchar(20) NOT NULL,
        "url_api" varchar(300) NOT NULL,
        "activo" ${bool} NOT NULL DEFAULT ${falso},
        "cliente_id" integer NULL,
        "proveedor_id" integer NULL,
        "convenio_id" integer NULL,
        "dia_corte" integer NULL,
        "inicio_red" varchar(10) NULL,
        "created_at" ${ts} NOT NULL DEFAULT (${ahora}),
        "updated_at" ${ts} NOT NULL DEFAULT (${ahora}),
        "created_by" integer NULL,
        "updated_by" integer NULL
      )`);
      await queryRunner.query(`CREATE UNIQUE INDEX "uq_red_empresa_par_ruc" ON "red_empresas_par" ("ruc")`);
    }

    if (!(await queryRunner.hasTable('red_claves_entrantes'))) {
      await queryRunner.query(`CREATE TABLE "red_claves_entrantes" (
        "id" ${pk},
        "empresa_par_id" integer NOT NULL,
        "hash_sha256" varchar(64) NOT NULL,
        "prefijo" varchar(16) NOT NULL,
        "activa" ${bool} NOT NULL DEFAULT ${verdadero},
        "created_at" ${ts} NOT NULL DEFAULT (${ahora}),
        "revocada_en" varchar(30) NULL
      )`);
      await queryRunner.query(`CREATE UNIQUE INDEX "uq_red_clave_hash" ON "red_claves_entrantes" ("hash_sha256")`);
    }

    if (!(await queryRunner.hasTable('red_envios'))) {
      await queryRunner.query(`CREATE TABLE "red_envios" (
        "id" ${pk},
        "uuid" varchar(36) NOT NULL,
        "empresa_par_id" integer NOT NULL,
        "tipo" varchar(40) NOT NULL,
        "payload" text NOT NULL,
        "estado" varchar(12) NOT NULL DEFAULT 'PENDIENTE',
        "intentos" integer NOT NULL DEFAULT 0,
        "proximo_intento" bigint NOT NULL DEFAULT 0,
        "reclamado_hasta" bigint NULL,
        "ultimo_error" varchar(500) NULL,
        "enviado_en" bigint NULL,
        "created_at" ${ts} NOT NULL DEFAULT (${ahora})
      )`);
      await queryRunner.query(`CREATE UNIQUE INDEX "uq_red_envio_uuid" ON "red_envios" ("uuid")`);
      await queryRunner.query(`CREATE INDEX "ix_red_envio_estado" ON "red_envios" ("estado")`);
    }

    if (!(await queryRunner.hasTable('red_recibidos'))) {
      await queryRunner.query(`CREATE TABLE "red_recibidos" (
        "id" ${pk},
        "uuid" varchar(36) NOT NULL,
        "empresa_par_id" integer NOT NULL,
        "tipo" varchar(40) NOT NULL,
        "created_at" ${ts} NOT NULL DEFAULT (${ahora})
      )`);
      await queryRunner.query(`CREATE UNIQUE INDEX "uq_red_recibido_uuid" ON "red_recibidos" ("uuid")`);
    }

    if (!(await queryRunner.hasColumn('empresa', 'red_convenios_habilitada'))) {
      await queryRunner.query(`ALTER TABLE "empresa" ADD COLUMN "red_convenios_habilitada" ${bool} NOT NULL DEFAULT ${falso}`);
    }
  }

  /** Solo para uso manual: borra las tablas de la red (si tienen datos, se pierden). */
  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const t of ['red_recibidos', 'red_envios', 'red_claves_entrantes', 'red_empresas_par']) {
      if (await queryRunner.hasTable(t)) await queryRunner.query(`DROP TABLE "${t}"`);
    }
    if (await queryRunner.hasColumn('empresa', 'red_convenios_habilitada')) {
      await queryRunner.query(`ALTER TABLE "empresa" DROP COLUMN "red_convenios_habilitada"`);
    }
  }
}
