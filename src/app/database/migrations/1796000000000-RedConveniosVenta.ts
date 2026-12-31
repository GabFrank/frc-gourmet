import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Red de convenios, G4 v2 venta por venta (#381, docs/convenios/contrato-venta.md).
 *
 * Reemplaza al cierre por lote: borra las tablas del lote (nunca salieron a producción, nacían vacías)
 * y crea red_ventas, red_venta_descuentos, red_cierres, red_cierre_ajustes y red_limites, vacías.
 * Estados como texto.
 */
export class RedConveniosVenta1796000000000 implements MigrationInterface {
  name = 'RedConveniosVenta1796000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isPg = queryRunner.connection.options.type === 'postgres';
    const pk = isPg ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT';
    const ts = isPg ? 'TIMESTAMP' : 'datetime';
    const ahora = isPg ? 'now()' : "datetime('now')";
    const falso = isPg ? 'false' : '0';
    const verdadero = isPg ? 'true' : '1';

    // El cierre por lote (G4 v1) queda reemplazado.
    await queryRunner.query(`DROP TABLE IF EXISTS "red_lote_eventos"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "red_lote_items"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "red_lotes"`);

    if (!(await queryRunner.hasTable('red_ventas'))) {
      await queryRunner.query(`CREATE TABLE "red_ventas" (
        "id" ${pk},
        "uuid" varchar(36) NOT NULL,
        "rol" varchar(12) NOT NULL,
        "empresa_par_id" integer NOT NULL,
        "version" integer NOT NULL DEFAULT 1,
        "version_empleadora" integer NOT NULL DEFAULT 0,
        "ruc_vendedora" varchar(30) NOT NULL,
        "ruc_empleadora" varchar(30) NOT NULL,
        "id_remoto_funcionario" varchar(60) NOT NULL,
        "tipo_doc" varchar(10) NULL,
        "documento_canonico" varchar(40) NULL,
        "nombre" varchar(200) NULL,
        "venta_id_origen" varchar(60) NOT NULL,
        "numero_comprobante" varchar(60) NULL,
        "sucursal_id" integer NULL,
        "fecha" varchar(30) NOT NULL,
        "periodo" varchar(7) NOT NULL,
        "fuera_termino" boolean NOT NULL DEFAULT ${falso},
        "moneda_iso" varchar(3) NOT NULL DEFAULT 'PYG',
        "monto" bigint NOT NULL,
        "monto_original" bigint NOT NULL,
        "estado" varchar(20) NOT NULL,
        "estado_previo" varchar(20) NULL,
        "visto_del_par" integer NOT NULL DEFAULT 0,
        "reclamo_motivo" varchar(30) NULL,
        "reclamo_nota" varchar(500) NULL,
        "motivo" varchar(500) NULL,
        "huella" varchar(64) NULL,
        "venta_id" integer NULL,
        "cpc_id" integer NULL,
        "cliente_id" integer NULL,
        "funcionario_id" integer NULL,
        "cierre_uuid" varchar(36) NULL,
        "monto_descontado" bigint NOT NULL DEFAULT 0,
        "created_at" ${ts} NOT NULL DEFAULT (${ahora}),
        "updated_at" ${ts} NOT NULL DEFAULT (${ahora})
      )`);
      await queryRunner.query(`CREATE UNIQUE INDEX "uq_red_ventas_uuid_rol" ON "red_ventas" ("uuid", "rol")`);
      await queryRunner.query(`CREATE INDEX "ix_red_ventas_par_periodo" ON "red_ventas" ("empresa_par_id", "periodo")`);
      await queryRunner.query(`CREATE INDEX "ix_red_ventas_funcionario" ON "red_ventas" ("funcionario_id")`);
    }

    if (!(await queryRunner.hasTable('red_venta_descuentos'))) {
      await queryRunner.query(`CREATE TABLE "red_venta_descuentos" (
        "id" ${pk},
        "descuento_uuid" varchar(36) NOT NULL,
        "rol" varchar(12) NOT NULL,
        "venta_uuid" varchar(36) NOT NULL,
        "empresa_par_id" integer NOT NULL,
        "periodo" varchar(7) NOT NULL,
        "monto_descontado" bigint NOT NULL,
        "remanente" bigint NOT NULL DEFAULT 0,
        "descontado_al_funcionario" boolean NOT NULL DEFAULT ${verdadero},
        "liquidacion_id" integer NULL,
        "liquidacion_ref" varchar(60) NULL,
        "vigente" boolean NOT NULL DEFAULT ${verdadero},
        "motivo_reversion" varchar(30) NULL,
        "cobro_ref" varchar(200) NULL,
        "created_at" ${ts} NOT NULL DEFAULT (${ahora}),
        "updated_at" ${ts} NOT NULL DEFAULT (${ahora})
      )`);
      await queryRunner.query(`CREATE UNIQUE INDEX "uq_red_venta_descuentos_uuid_rol" ON "red_venta_descuentos" ("descuento_uuid", "rol")`);
      await queryRunner.query(`CREATE INDEX "ix_red_venta_descuentos_venta" ON "red_venta_descuentos" ("venta_uuid")`);
      await queryRunner.query(`CREATE INDEX "ix_red_venta_descuentos_liq" ON "red_venta_descuentos" ("liquidacion_id")`);
    }

    if (!(await queryRunner.hasTable('red_cierres'))) {
      await queryRunner.query(`CREATE TABLE "red_cierres" (
        "id" ${pk},
        "uuid" varchar(36) NOT NULL,
        "version" integer NOT NULL DEFAULT 1,
        "rol" varchar(12) NOT NULL,
        "empresa_par_id" integer NOT NULL,
        "ruc_vendedora" varchar(30) NOT NULL,
        "ruc_empleadora" varchar(30) NOT NULL,
        "periodo" varchar(7) NOT NULL,
        "total" bigint NOT NULL,
        "cierre_anterior_uuid" varchar(36) NULL,
        "saldo_anterior" bigint NOT NULL DEFAULT 0,
        "ventas" text NOT NULL,
        "ajustes" text NOT NULL,
        "huella" varchar(64) NULL,
        "estado" varchar(12) NOT NULL,
        "detalle" text NULL,
        "absorbido_por" varchar(36) NULL,
        "deuda_uuid" varchar(36) NULL,
        "created_at" ${ts} NOT NULL DEFAULT (${ahora}),
        "updated_at" ${ts} NOT NULL DEFAULT (${ahora})
      )`);
      await queryRunner.query(`CREATE UNIQUE INDEX "uq_red_cierres_uuid_rol" ON "red_cierres" ("uuid", "rol")`);
      await queryRunner.query(`CREATE INDEX "ix_red_cierres_par_periodo" ON "red_cierres" ("empresa_par_id", "periodo")`);
    }

    if (!(await queryRunner.hasTable('red_cierre_ajustes'))) {
      await queryRunner.query(`CREATE TABLE "red_cierre_ajustes" (
        "id" ${pk},
        "ajuste_uuid" varchar(36) NOT NULL,
        "rol" varchar(12) NOT NULL,
        "empresa_par_id" integer NOT NULL,
        "venta_uuid" varchar(36) NOT NULL,
        "monto" bigint NOT NULL,
        "cierre_uuid" varchar(36) NULL,
        "created_at" ${ts} NOT NULL DEFAULT (${ahora})
      )`);
      await queryRunner.query(`CREATE UNIQUE INDEX "uq_red_cierre_ajustes_uuid_rol" ON "red_cierre_ajustes" ("ajuste_uuid", "rol")`);
    }

    if (!(await queryRunner.hasTable('red_limites'))) {
      await queryRunner.query(`CREATE TABLE "red_limites" (
        "id" ${pk},
        "empresa_par_id" integer NOT NULL,
        "rol" varchar(12) NOT NULL,
        "id_remoto_funcionario" varchar(60) NOT NULL,
        "limite" bigint NOT NULL,
        "vigente_desde" varchar(30) NOT NULL,
        "updated_at" ${ts} NOT NULL DEFAULT (${ahora})
      )`);
      await queryRunner.query(`CREATE UNIQUE INDEX "uq_red_limites_par_func" ON "red_limites" ("empresa_par_id", "id_remoto_funcionario", "rol")`);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // No se deshace si ya hay cierres confirmados o descuentos de la red en liquidaciones: se perdería plata.
    if (await queryRunner.hasTable('red_cierres')) {
      const [c] = await queryRunner.query(`SELECT COUNT(*) AS n FROM "red_cierres" WHERE "estado" = 'CONFIRMADO'`);
      if (Number(c?.n ?? 0) > 0) throw new Error('RedConveniosVenta: hay cierres de la red CONFIRMADOS; no se puede deshacer la migración.');
    }
    if (await queryRunner.hasTable('liquidacion_items')) {
      const conConceptos = await queryRunner.hasTable('liquidacion_conceptos');
      const [l] = await queryRunner.query(conConceptos
        ? `SELECT COUNT(*) AS n FROM "liquidacion_items" i LEFT JOIN "liquidacion_conceptos" c ON c."id" = i."concepto_id"
            WHERE i."referencia_tipo" LIKE 'CONVENIO_RED%' OR c."codigo" LIKE 'CONVENIO_RED%'`
        : `SELECT COUNT(*) AS n FROM "liquidacion_items" WHERE "referencia_tipo" LIKE 'CONVENIO_RED%'`);
      if (Number(l?.n ?? 0) > 0) throw new Error('RedConveniosVenta: hay ítems de liquidación con referencia CONVENIO_RED; no se puede deshacer la migración.');
    }
    await queryRunner.query(`DROP TABLE IF EXISTS "red_limites"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "red_cierre_ajustes"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "red_cierres"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "red_venta_descuentos"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "red_ventas"`);
  }
}
