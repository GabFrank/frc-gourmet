import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Aguinaldo como documento aparte y mes trabajado en las liquidaciones
 * (docs/planes/PLAN-aguinaldo-separado-y-mes-trabajado.md).
 *
 * ESTRICTAMENTE ADITIVO: columnas nullable nuevas, sin backfill. Con
 * `periodo_trabajado` NULL una liquidación se comporta como antes. Los permisos
 * RRHH_AGUINALDO_APROBAR / RRHH_AGUINALDO_PAGAR van por SEED_PERMISOS.
 */
export class AguinaldoSeparado1795300000000 implements MigrationInterface {
  name = 'AguinaldoSeparado1795300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isPg = queryRunner.connection.options.type === 'postgres';
    const ts = isPg ? 'TIMESTAMP' : 'datetime';
    const dec = isPg ? 'numeric(18,2)' : 'decimal(18,2)';

    const addColumn = async (tabla: string, columna: string, tipo: string) => {
      const existe = await queryRunner.hasColumn(tabla, columna);
      if (!existe) await queryRunner.query(`ALTER TABLE "${tabla}" ADD COLUMN "${columna}" ${tipo}`);
    };

    await addColumn('liquidaciones_sueldo', 'periodo_trabajado', 'varchar(7) NULL');

    await addColumn('aguinaldos', 'monto_proyectado', `${dec} NULL`);
    await addColumn('aguinaldos', 'monto_anterior', `${dec} NULL`);
    await addColumn('aguinaldos', 'recalculado_en', `${ts} NULL`);
    await addColumn('aguinaldos', 'aprobado_por_id', 'integer NULL');
    await addColumn('aguinaldos', 'fecha_aprobacion', `${ts} NULL`);
    await addColumn('aguinaldos', 'fuente_pago', 'varchar(20) NULL');
    await addColumn('aguinaldos', 'movimiento_id', 'integer NULL');
    await addColumn('aguinaldos', 'cuenta_bancaria_id', 'integer NULL');
    await addColumn('aguinaldos', 'observacion', 'text NULL');

    await addColumn('cajas_mayor_movimientos', 'aguinaldo_id', 'integer NULL');
  }

  /**
   * Solo para uso manual. Conserva `cajas_mayor_movimientos.aguinaldo_id` y el
   * estado del aguinaldo (que ya existían o tienen datos de pagos reales): así,
   * después de un revert, un aguinaldo pagado aparte sigue PAGADO y el código
   * viejo no lo vuelve a sumar.
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    const drop = async (tabla: string, columna: string) => {
      if (await queryRunner.hasColumn(tabla, columna)) {
        await queryRunner.query(`ALTER TABLE "${tabla}" DROP COLUMN "${columna}"`);
      }
    };
    await drop('liquidaciones_sueldo', 'periodo_trabajado');
    for (const c of ['monto_proyectado', 'monto_anterior', 'recalculado_en', 'aprobado_por_id',
      'fecha_aprobacion', 'fuente_pago', 'cuenta_bancaria_id', 'observacion']) {
      await drop('aguinaldos', c);
    }
  }
}
