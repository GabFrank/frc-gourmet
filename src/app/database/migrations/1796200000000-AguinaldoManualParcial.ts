import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Aguinaldo con monto a mano, pago parcial y mixto, y pagos hechos por fuera
 * (docs/planes/PLAN-aguinaldo-manual-parcial.md).
 *
 * Aditivo: columnas nullable y tabla nueva. El estado PARCIAL no cambia el tipo
 * (columna text). Copia a `aguinaldo_pagos` los pagos aparte que ya existían.
 */
export class AguinaldoManualParcial1796200000000 implements MigrationInterface {
  name = 'AguinaldoManualParcial1796200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isPg = queryRunner.connection.options.type === 'postgres';
    const ts = isPg ? 'TIMESTAMP' : 'datetime';
    const dec = isPg ? 'numeric(18,2)' : 'decimal(18,2)';
    const pk = isPg ? 'SERIAL PRIMARY KEY' : 'integer PRIMARY KEY AUTOINCREMENT';
    const now = isPg ? 'now()' : "(datetime('now'))";
    const bool = 'boolean';
    const f = isPg ? 'false' : '0';

    const addColumn = async (tabla: string, columna: string, tipo: string) => {
      if (!(await queryRunner.hasColumn(tabla, columna))) {
        await queryRunner.query(`ALTER TABLE "${tabla}" ADD COLUMN "${columna}" ${tipo}`);
      }
    };
    await addColumn('aguinaldos', 'monto_manual', `${dec} NULL`);
    await addColumn('aguinaldos', 'monto_manual_motivo', 'text NULL');
    await addColumn('aguinaldos', 'monto_manual_por_id', 'integer NULL');
    await addColumn('aguinaldos', 'monto_manual_en', `${ts} NULL`);
    await addColumn('movimientos_bancarios', 'aguinaldo_id', 'integer NULL');
    if (!isPg) await this.permitirParcialSqlite(queryRunner);

    if (!(await queryRunner.hasTable('aguinaldo_pagos'))) {
      await queryRunner.query(`CREATE TABLE "aguinaldo_pagos" (
        "id" ${pk},
        "aguinaldo_id" integer NOT NULL,
        "fuente" varchar(20) NOT NULL,
        "caja_mayor_movimiento_id" integer NULL,
        "movimiento_bancario_id" integer NULL,
        "cuenta_bancaria_id" integer NULL,
        "monto" ${dec} NOT NULL,
        "fecha" ${ts} NOT NULL,
        "externo" ${bool} NOT NULL DEFAULT ${f},
        "anulado" ${bool} NOT NULL DEFAULT ${f},
        "observacion" text NULL,
        "created_at" ${ts} NOT NULL DEFAULT ${now},
        "updated_at" ${ts} NOT NULL DEFAULT ${now},
        "created_by" integer NULL,
        "updated_by" integer NULL,
        CONSTRAINT "FK_aguinaldo_pagos_aguinaldo" FOREIGN KEY ("aguinaldo_id") REFERENCES "aguinaldos"("id")
      )`);
      await queryRunner.query(`CREATE INDEX "IDX_aguinaldo_pagos_aguinaldo" ON "aguinaldo_pagos" ("aguinaldo_id")`);
    }

    // Pagos aparte que ya existían (un solo pago por el monto entero).
    const existentes: any[] = await queryRunner.query(
      `SELECT "id", "fuente_pago", "movimiento_id", "cuenta_bancaria_id", "monto_calculado", "fecha_pago", "liquidacion_id"
         FROM "aguinaldos" WHERE "estado" = 'PAGADO' AND "liquidacion_id" IS NULL`,
    );
    for (const a of existentes) {
      const ya = await queryRunner.query(`SELECT 1 FROM "aguinaldo_pagos" WHERE "aguinaldo_id" = ${Number(a.id)}`);
      if (ya.length) continue;
      const fuente = a.fuente_pago === 'CUENTA_BANCARIA' ? 'CUENTA_BANCARIA' : 'CAJA_MAYOR';
      const externo = !a.fuente_pago;
      const p = isPg ? ['$1', '$2', '$3', '$4', '$5', '$6', '$7'] : ['?', '?', '?', '?', '?', '?', '?'];
      await queryRunner.query(
        `INSERT INTO "aguinaldo_pagos" ("aguinaldo_id", "fuente", "caja_mayor_movimiento_id", "cuenta_bancaria_id", "monto", "fecha", "externo")
         VALUES (${p.join(', ')})`,
        [a.id, fuente, fuente === 'CAJA_MAYOR' ? a.movimiento_id : null, a.cuenta_bancaria_id ?? null,
          a.monto_calculado, a.fecha_pago || new Date(), isPg ? externo : (externo ? 1 : 0)],
      );
    }
  }

  /**
   * El baseline SQLite creó `aguinaldos.estado` con CHECK(IN CALCULADO, APROBADO,
   * PAGADO): PARCIAL se rechazaría. SQLite no suelta un CHECK con ALTER: se
   * reconstruye la tabla con el mismo DDL sin ese CHECK (mismo patrón que
   * DropCheckTipoOperacionFinanciera). Postgres: la columna es text sin CHECK.
   */
  private async permitirParcialSqlite(queryRunner: QueryRunner): Promise<void> {
    const rows: Array<{ sql: string }> = await queryRunner.query(
      `SELECT sql FROM sqlite_master WHERE type='table' AND name='aguinaldos'`,
    );
    const sql = rows?.[0]?.sql || '';
    const conCheck = /"estado" varchar CHECK\( "estado" IN \([^)]*\) \)/;
    if (!conCheck.test(sql)) return;
    const indices: Array<{ sql: string }> = await queryRunner.query(
      `SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='aguinaldos' AND sql IS NOT NULL`,
    );
    const nuevo = sql.replace(conCheck, '"estado" varchar').replace(/^CREATE TABLE "aguinaldos"/, 'CREATE TABLE "aguinaldos_new"');
    await queryRunner.query(nuevo);
    await queryRunner.query(`INSERT INTO "aguinaldos_new" SELECT * FROM "aguinaldos"`);
    await queryRunner.query(`DROP TABLE "aguinaldos"`);
    await queryRunner.query(`ALTER TABLE "aguinaldos_new" RENAME TO "aguinaldos"`);
    for (const i of indices) await queryRunner.query(i.sql);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasTable('aguinaldo_pagos')) await queryRunner.query(`DROP TABLE "aguinaldo_pagos"`);
    for (const c of ['monto_manual', 'monto_manual_motivo', 'monto_manual_por_id', 'monto_manual_en']) {
      if (await queryRunner.hasColumn('aguinaldos', c)) await queryRunner.query(`ALTER TABLE "aguinaldos" DROP COLUMN "${c}"`);
    }
    if (await queryRunner.hasColumn('movimientos_bancarios', 'aguinaldo_id')) {
      await queryRunner.query(`ALTER TABLE "movimientos_bancarios" DROP COLUMN "aguinaldo_id"`);
    }
  }
}
