import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Red de convenios, G2c compensación de saldos cruzados (#381, docs/planes/PLAN-red-convenios.md).
 *
 * ESTRICTAMENTE ADITIVO: tres tablas nuevas vacías. Estados como texto (sin enum de base) para SQLite y Postgres.
 */
export class RedConveniosCompensacion1795750000000 implements MigrationInterface {
  name = 'RedConveniosCompensacion1795750000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isPg = queryRunner.connection.options.type === 'postgres';
    const pk = isPg ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT';
    const ts = isPg ? 'TIMESTAMP' : 'datetime';
    const ahora = isPg ? 'now()' : "datetime('now')";
    const falso = isPg ? 'false' : '0';

    if (!(await queryRunner.hasTable('red_compensaciones'))) {
      await queryRunner.query(`CREATE TABLE "red_compensaciones" (
        "id" ${pk},
        "uuid" varchar(36) NOT NULL,
        "empresa_par_id" integer NOT NULL,
        "rol_propio" varchar(10) NOT NULL,
        "moneda_iso" varchar(3) NULL,
        "monto" varchar(30) NULL,
        "estado" varchar(20) NOT NULL DEFAULT 'PROPUESTO',
        "hash_sha256" varchar(64) NOT NULL,
        "vence_en" varchar(30) NULL,
        "lapida" boolean NOT NULL DEFAULT ${falso},
        "motivo" varchar(500) NULL,
        "error_aplicacion" varchar(500) NULL,
        "version" integer NOT NULL DEFAULT 0,
        "usuario_id" integer NULL,
        "created_at" ${ts} NOT NULL DEFAULT (${ahora}),
        "updated_at" ${ts} NOT NULL DEFAULT (${ahora})
      )`);
      await queryRunner.query(`CREATE UNIQUE INDEX "uq_red_comp_uuid" ON "red_compensaciones" ("uuid")`);
      await queryRunner.query(`CREATE INDEX "ix_red_comp_par_estado" ON "red_compensaciones" ("empresa_par_id", "estado")`);
    }

    if (!(await queryRunner.hasTable('red_compensacion_items'))) {
      await queryRunner.query(`CREATE TABLE "red_compensacion_items" (
        "id" ${pk},
        "compensacion_id" integer NOT NULL,
        "deuda_id" integer NOT NULL,
        "deuda_uuid" varchar(36) NOT NULL,
        "monto" varchar(30) NOT NULL,
        "reserva_activa" boolean NOT NULL DEFAULT ${falso},
        "aplicado_en" varchar(30) NULL,
        "revertido_en" varchar(30) NULL
      )`);
      await queryRunner.query(`CREATE INDEX "ix_red_comp_item_comp" ON "red_compensacion_items" ("compensacion_id")`);
      await queryRunner.query(`CREATE INDEX "ix_red_comp_item_deuda" ON "red_compensacion_items" ("deuda_id")`);
    }

    if (!(await queryRunner.hasTable('red_compensacion_eventos'))) {
      await queryRunner.query(`CREATE TABLE "red_compensacion_eventos" (
        "id" ${pk},
        "compensacion_id" integer NOT NULL,
        "estado_desde" varchar(20) NULL,
        "estado_hasta" varchar(20) NOT NULL,
        "origen" varchar(6) NOT NULL,
        "detalle" varchar(500) NULL,
        "mensaje_uuid" varchar(36) NULL,
        "usuario_id" integer NULL,
        "created_at" ${ts} NOT NULL DEFAULT (${ahora})
      )`);
      await queryRunner.query(`CREATE INDEX "ix_red_comp_evento_comp" ON "red_compensacion_eventos" ("compensacion_id")`);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const t of ['red_compensacion_eventos', 'red_compensacion_items', 'red_compensaciones']) {
      if (await queryRunner.hasTable(t)) await queryRunner.query(`DROP TABLE "${t}"`);
    }
  }
}
