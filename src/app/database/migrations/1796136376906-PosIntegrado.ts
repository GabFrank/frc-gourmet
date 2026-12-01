import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * POS integrado (docs/planes/PLAN-pos-integrado.md): la caja le manda el monto al POS por la red.
 *
 * ESTRICTAMENTE ADITIVO: 2 tablas nuevas y columnas nullables / con default en `maquinas_pos` y
 * `pagos_detalles`. Una máquina con todo en null se comporta como antes (manual).
 *
 * Índices únicos que son reglas de negocio, no optimización:
 *  - `pos_intentos_cobro.lock_maquina_pos_id`: un solo cobro en curso por POS (varios NULL ok en
 *    SQLite y Postgres).
 *  - `pos_intentos_cobro.factura_nro`: el POS nunca recibe dos veces el mismo número.
 *  - `pagos_detalles.pos_intento_id`: una sola línea de pago por cobro aprobado.
 *  - `maquinas_pos.codigo_barra`: la etiqueta escaneada identifica una sola máquina.
 */
export class PosIntegrado1796136376906 implements MigrationInterface {
  name = 'PosIntegrado1796136376906';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isPg = queryRunner.connection.options.type === 'postgres';
    const id = isPg ? '"id" SERIAL PRIMARY KEY' : '"id" integer PRIMARY KEY AUTOINCREMENT NOT NULL';
    const ts = isPg ? 'TIMESTAMP' : 'datetime';
    const now = isPg ? 'now()' : "(datetime('now'))";
    const dec = isPg ? 'numeric' : 'decimal';
    const T = isPg ? 'true' : '1';
    const F = isPg ? 'false' : '0';
    const auditoria = `"created_at" ${ts} NOT NULL DEFAULT ${now}, "updated_at" ${ts} NOT NULL DEFAULT ${now}, ` +
      `"created_by" integer NULL REFERENCES "usuarios"("id") ON DELETE SET NULL, ` +
      `"updated_by" integer NULL REFERENCES "usuarios"("id") ON DELETE SET NULL`;

    await queryRunner.query(`CREATE TABLE IF NOT EXISTS "pos_intentos_cobro" (
      ${id}, ${auditoria},
      "token" varchar(36) NOT NULL,
      "factura_nro" varchar(20) NOT NULL,
      "maquina_pos_id" integer NOT NULL,
      "lock_maquina_pos_id" integer NULL,
      "integracion" varchar(40) NOT NULL,
      "operacion" varchar(30) NOT NULL,
      "estado" varchar(30) NOT NULL DEFAULT 'CREADO',
      "monto" integer NOT NULL,
      "moneda_id" integer NULL,
      "monto_origen" ${dec}(18,6) NULL,
      "moneda_origen_id" integer NULL,
      "cotizacion" ${dec}(18,6) NULL,
      "parametros_json" text NULL,
      "medio_elegido" varchar(20) NULL,
      "venta_id" integer NULL,
      "caja_id" integer NULL,
      "pago_id" integer NULL,
      "dispositivo_id" integer NULL,
      "usuario_id" integer NULL,
      "bin" varchar(12) NULL,
      "nsu" varchar(12) NULL,
      "cuerpo_paso1" text NULL,
      "cuerpo_paso2" text NULL,
      "respuesta_cruda" text NULL,
      "codigo_autorizacion" varchar(20) NULL,
      "numero_referencia" varchar(30) NULL,
      "pan_enmascarado" varchar(30) NULL,
      "nombre_tarjeta" varchar(60) NULL,
      "issuer_id" varchar(5) NULL,
      "medio" varchar(20) NULL,
      "marca" varchar(40) NULL,
      "cuotas_informadas" integer NULL,
      "monto_aprobado" integer NULL,
      "terminal_informada" varchar(30) NULL,
      "comercio_informado" varchar(30) NULL,
      "mensaje" varchar(255) NULL,
      "revisar" boolean NOT NULL DEFAULT ${F},
      "motivo_revision" varchar(500) NULL,
      "pago_detalle_id" integer NULL,
      "iniciado_en" ${ts} NULL,
      "finalizado_en" ${ts} NULL,
      "resuelto_por_id" integer NULL,
      "resolucion" varchar(30) NULL,
      "observacion_resolucion" varchar(255) NULL
    )`);
    await queryRunner.query(`CREATE UNIQUE INDEX IF NOT EXISTS "UQ_pos_intentos_cobro_token" ON "pos_intentos_cobro" ("token")`);
    await queryRunner.query(`CREATE UNIQUE INDEX IF NOT EXISTS "UQ_pos_intentos_cobro_factura_nro" ON "pos_intentos_cobro" ("factura_nro")`);
    await queryRunner.query(`CREATE UNIQUE INDEX IF NOT EXISTS "UQ_pos_intentos_cobro_lock" ON "pos_intentos_cobro" ("lock_maquina_pos_id")`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_pos_intentos_cobro_estado" ON "pos_intentos_cobro" ("estado")`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_pos_intentos_cobro_venta" ON "pos_intentos_cobro" ("venta_id")`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_pos_intentos_cobro_caja" ON "pos_intentos_cobro" ("caja_id")`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_pos_intentos_cobro_pago_detalle" ON "pos_intentos_cobro" ("pago_detalle_id")`);

    await queryRunner.query(`CREATE TABLE IF NOT EXISTS "pos_intentos_cobro_log" (
      ${id},
      "created_at" ${ts} NOT NULL DEFAULT ${now},
      "intento_id" integer NULL,
      "maquina_pos_id" integer NULL,
      "etapa" varchar(20) NOT NULL,
      "metodo" varchar(10) NOT NULL,
      "url" varchar(200) NOT NULL,
      "request" text NULL,
      "status" integer NULL,
      "respuesta" text NULL,
      "fase" varchar(20) NOT NULL,
      "ms" integer NOT NULL DEFAULT 0,
      "error" varchar(100) NULL
    )`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_pos_intentos_cobro_log_intento" ON "pos_intentos_cobro_log" ("intento_id")`);

    const addCol = async (tabla: string, col: string, def: string) => {
      const cols: { name: string }[] = isPg
        ? await queryRunner.query(`SELECT column_name AS name FROM information_schema.columns WHERE table_name = $1`, [tabla])
        : await queryRunner.query(`PRAGMA table_info("${tabla}")`);
      if (!cols.some((c) => c.name === col)) await queryRunner.query(`ALTER TABLE "${tabla}" ADD COLUMN "${col}" ${def}`);
    };
    await addCol('maquinas_pos', 'integracion', 'varchar(40) NULL');
    await addCol('maquinas_pos', 'host', 'varchar(100) NULL');
    await addCol('maquinas_pos', 'puerto', 'integer NULL');
    await addCol('maquinas_pos', 'config_json', 'text NULL');
    await addCol('maquinas_pos', 'codigo_terminal', 'varchar(30) NULL');
    await addCol('maquinas_pos', 'codigo_comercio', 'varchar(30) NULL');
    await addCol('maquinas_pos', 'dispositivo_id', 'integer NULL');
    await addCol('maquinas_pos', 'codigo_barra', 'varchar(60) NULL');
    await addCol('maquinas_pos', 'permitir_manual_si_falla', `boolean NOT NULL DEFAULT ${T}`);
    await queryRunner.query(`CREATE UNIQUE INDEX IF NOT EXISTS "UQ_maquinas_pos_codigo_barra" ON "maquinas_pos" ("codigo_barra")`);

    await addCol('pagos_detalles', 'pos_intento_id', 'integer NULL');
    await queryRunner.query(`CREATE UNIQUE INDEX IF NOT EXISTS "UQ_pagos_detalles_pos_intento" ON "pagos_detalles" ("pos_intento_id")`);
  }

  /** Sólo para desarrollo: en producción no se corre (revertir = versión nueva). */
  public async down(queryRunner: QueryRunner): Promise<void> {
    const isPg = queryRunner.connection.options.type === 'postgres';
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_pagos_detalles_pos_intento"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_maquinas_pos_codigo_barra"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "pos_intentos_cobro_log"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "pos_intentos_cobro"`);
    const drop = async (tabla: string, col: string) => {
      try { await queryRunner.query(`ALTER TABLE "${tabla}" DROP COLUMN ${isPg ? 'IF EXISTS ' : ''}"${col}"`); } catch { /* ya no está */ }
    };
    for (const c of ['integracion', 'host', 'puerto', 'config_json', 'codigo_terminal', 'codigo_comercio', 'dispositivo_id', 'codigo_barra', 'permitir_manual_si_falla']) {
      await drop('maquinas_pos', c);
    }
    await drop('pagos_detalles', 'pos_intento_id');
  }
}
