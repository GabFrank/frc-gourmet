import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Red de convenios, G4 cierre mensual por lote (#381, docs/planes/PLAN-red-convenios.md, contrato-lote.md).
 *
 * ESTRICTAMENTE ADITIVO: tres tablas nuevas vacías. Estados y tipos como texto.
 */
export class RedConveniosLote1795900000000 implements MigrationInterface {
  name = 'RedConveniosLote1795900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isPg = queryRunner.connection.options.type === 'postgres';
    const pk = isPg ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT';
    const ts = isPg ? 'TIMESTAMP' : 'datetime';
    const ahora = isPg ? 'now()' : "datetime('now')";
    const falso = isPg ? 'false' : '0';

    if (!(await queryRunner.hasTable('red_lotes'))) {
      await queryRunner.query(`CREATE TABLE "red_lotes" (
        "id" ${pk},
        "uuid" varchar(36) NOT NULL,
        "version" integer NOT NULL DEFAULT 1,
        "rol" varchar(12) NOT NULL,
        "empresa_par_id" integer NOT NULL,
        "ruc_acreedora" varchar(30) NOT NULL,
        "ruc_empleadora" varchar(30) NOT NULL,
        "tipo" varchar(10) NOT NULL DEFAULT 'MENSUAL',
        "periodo" varchar(7) NOT NULL,
        "id_remoto_funcionario" varchar(60) NULL,
        "inicio" varchar(30) NOT NULL,
        "corte" varchar(30) NOT NULL,
        "moneda_iso" varchar(3) NOT NULL DEFAULT 'PYG',
        "total" decimal(19,2) NOT NULL DEFAULT 0,
        "hash" varchar(64) NULL,
        "estado" varchar(20) NOT NULL,
        "deuda_uuid" varchar(36) NULL,
        "cobro_id" integer NULL,
        "motivo" varchar(300) NULL,
        "fecha_aplicado" varchar(30) NULL,
        "created_at" ${ts} NOT NULL DEFAULT (${ahora}),
        "updated_at" ${ts} NOT NULL DEFAULT (${ahora})
      )`);
      await queryRunner.query(`CREATE UNIQUE INDEX "uq_red_lotes_uuid_rol" ON "red_lotes" ("uuid", "rol")`);
      await queryRunner.query(`CREATE INDEX "ix_red_lotes_par_periodo" ON "red_lotes" ("empresa_par_id", "periodo")`);
      await queryRunner.query(`CREATE INDEX "ix_red_lotes_estado" ON "red_lotes" ("estado")`);
    }

    if (!(await queryRunner.hasTable('red_lote_items'))) {
      await queryRunner.query(`CREATE TABLE "red_lote_items" (
        "id" ${pk},
        "lote_id" integer NOT NULL,
        "item_uuid" varchar(36) NOT NULL,
        "tipo" varchar(10) NOT NULL,
        "id_remoto" varchar(60) NULL,
        "documento" varchar(40) NULL,
        "nombre" varchar(200) NULL,
        "venta_credito_id" integer NULL,
        "sucursal_id" integer NULL,
        "cuota_id" integer NULL,
        "cuota_sucursal_id" integer NULL,
        "fecha_venta" varchar(30) NULL,
        "monto" decimal(19,2) NOT NULL,
        "ajuste_de" varchar(36) NULL,
        "funcionario_local_id" integer NULL,
        "estado_revision" varchar(12) NOT NULL DEFAULT 'PENDIENTE',
        "motivo_observacion" varchar(300) NULL,
        "descuento_liquidacion" boolean NOT NULL DEFAULT ${falso},
        "liquidacion_id" integer NULL,
        "movimiento_cliente_id" integer NULL,
        "created_at" ${ts} NOT NULL DEFAULT (${ahora})
      )`);
      await queryRunner.query(`CREATE UNIQUE INDEX "uq_red_lote_items_item" ON "red_lote_items" ("lote_id", "item_uuid")`);
      await queryRunner.query(`CREATE INDEX "ix_red_lote_items_cuota" ON "red_lote_items" ("cuota_id")`);
      await queryRunner.query(`CREATE INDEX "ix_red_lote_items_liquidacion" ON "red_lote_items" ("liquidacion_id")`);
    }

    if (!(await queryRunner.hasTable('red_lote_eventos'))) {
      await queryRunner.query(`CREATE TABLE "red_lote_eventos" (
        "id" ${pk},
        "lote_id" integer NOT NULL,
        "version" integer NOT NULL DEFAULT 1,
        "tipo" varchar(40) NOT NULL,
        "estado_anterior" varchar(20) NULL,
        "estado_nuevo" varchar(20) NULL,
        "detalle" text NULL,
        "usuario_id" integer NULL,
        "created_at" ${ts} NOT NULL DEFAULT (${ahora})
      )`);
      await queryRunner.query(`CREATE INDEX "ix_red_lote_eventos_lote" ON "red_lote_eventos" ("lote_id")`);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "red_lote_eventos"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "red_lote_items"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "red_lotes"`);
  }
}
