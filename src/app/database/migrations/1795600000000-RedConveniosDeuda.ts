import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Red de convenios, G2a deuda entre empresas (#381, docs/planes/PLAN-red-convenios.md).
 *
 * ESTRICTAMENTE ADITIVO: dos tablas nuevas vacías. No toca datos existentes.
 */
export class RedConveniosDeuda1795600000000 implements MigrationInterface {
  name = 'RedConveniosDeuda1795600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isPg = queryRunner.connection.options.type === 'postgres';
    const pk = isPg ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT';
    const ts = isPg ? 'TIMESTAMP' : 'datetime';
    const ahora = isPg ? 'now()' : "datetime('now')";

    if (!(await queryRunner.hasTable('red_deudas'))) {
      await queryRunner.query(`CREATE TABLE "red_deudas" (
        "id" ${pk},
        "uuid" varchar(36) NOT NULL,
        "empresa_par_id" integer NOT NULL,
        "rol_propio" varchar(10) NOT NULL,
        "ruc_acreedora" varchar(20) NOT NULL,
        "ruc_deudora" varchar(20) NOT NULL,
        "tipo" varchar(15) NOT NULL,
        "moneda_iso" varchar(3) NOT NULL,
        "monto" varchar(30) NOT NULL,
        "fecha_documento" varchar(10) NOT NULL,
        "fecha_vencimiento" varchar(10) NULL,
        "cuotas" integer NULL,
        "interes" varchar(20) NULL,
        "concepto" varchar(500) NOT NULL,
        "estado" varchar(20) NOT NULL DEFAULT 'PROPUESTO',
        "propuesto_por" varchar(6) NOT NULL,
        "hash_sha256" varchar(64) NOT NULL,
        "version" integer NOT NULL DEFAULT 0,
        "error_aplicacion" varchar(500) NULL,
        "cuenta_por_cobrar_id" integer NULL,
        "cuenta_por_pagar_id" integer NULL,
        "cotizacion_aplicada" varchar(30) NULL,
        "manual_desde" varchar(30) NULL,
        "usuario_id" integer NULL,
        "created_at" ${ts} NOT NULL DEFAULT (${ahora}),
        "updated_at" ${ts} NOT NULL DEFAULT (${ahora})
      )`);
      await queryRunner.query(`CREATE UNIQUE INDEX "uq_red_deuda_uuid" ON "red_deudas" ("uuid")`);
      await queryRunner.query(`CREATE INDEX "ix_red_deuda_par_estado" ON "red_deudas" ("empresa_par_id", "estado")`);
      await queryRunner.query(`CREATE INDEX "ix_red_deuda_cpc" ON "red_deudas" ("cuenta_por_cobrar_id")`);
      await queryRunner.query(`CREATE INDEX "ix_red_deuda_cpp" ON "red_deudas" ("cuenta_por_pagar_id")`);
    }

    if (!(await queryRunner.hasTable('red_deuda_eventos'))) {
      await queryRunner.query(`CREATE TABLE "red_deuda_eventos" (
        "id" ${pk},
        "deuda_id" integer NOT NULL,
        "estado_desde" varchar(20) NULL,
        "estado_hasta" varchar(20) NOT NULL,
        "origen" varchar(6) NOT NULL,
        "detalle" varchar(500) NULL,
        "mensaje_uuid" varchar(36) NULL,
        "usuario_id" integer NULL,
        "created_at" ${ts} NOT NULL DEFAULT (${ahora})
      )`);
      await queryRunner.query(`CREATE INDEX "ix_red_deuda_evento_deuda" ON "red_deuda_eventos" ("deuda_id")`);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasTable('red_deuda_eventos')) await queryRunner.query(`DROP TABLE "red_deuda_eventos"`);
    if (await queryRunner.hasTable('red_deudas')) await queryRunner.query(`DROP TABLE "red_deudas"`);
  }
}
