import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * #411: un número de factura no se repite en el mismo punto de expedición
 * entre facturas que no están anuladas. Índice único parcial (PG y SQLite).
 *
 * Si la base ya tiene números repetidos, NO se crea el índice: la migración
 * avisa en el log y termina bien, para no tumbar el arranque del local. La
 * validación de `create-factura` protege igual. Ver PLAN-411-factura-numeracion.md.
 */
export class FacturaNumeroUnico1797700000000 implements MigrationInterface {
  name = 'FacturaNumeroUnico1797700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const repetidos: any[] = await queryRunner.query(
      `SELECT timbrado_detalle_id, numero_factura, COUNT(*) AS n FROM facturas
       WHERE numero_factura IS NOT NULL AND timbrado_detalle_id IS NOT NULL AND estado <> 'ANULADA'
       GROUP BY timbrado_detalle_id, numero_factura HAVING COUNT(*) > 1`,
    );
    if (repetidos.length) {
      console.warn('[migracion #411] Hay números de factura repetidos; no se crea el índice único.',
        JSON.stringify(repetidos.slice(0, 20)));
      return;
    }
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_factura_numero_activo" ON facturas (timbrado_detalle_id, numero_factura)
       WHERE numero_factura IS NOT NULL AND timbrado_detalle_id IS NOT NULL AND estado <> 'ANULADA'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_factura_numero_activo"`);
  }
}
