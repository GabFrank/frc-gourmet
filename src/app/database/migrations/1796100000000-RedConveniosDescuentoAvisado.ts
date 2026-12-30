import { MigrationInterface, QueryRunner } from 'typeorm';

/** Chequeo de columna existente, independiente del driver y del locale. */
async function hasColumn(queryRunner: QueryRunner, table: string, column: string, isPg: boolean): Promise<boolean> {
  if (isPg) {
    const rows = await queryRunner.query(
      `SELECT 1 FROM information_schema.columns WHERE table_name = $1 AND column_name = $2`,
      [table, column],
    );
    return rows.length > 0;
  }
  const rows = await queryRunner.query(`PRAGMA table_info("${table}")`);
  return Array.isArray(rows) && rows.some((r: any) => r.name === column);
}

/**
 * Red de convenios, G4 v2 (#381): DESCUENTO_APLICADO sale al APROBAR la liquidación, no al generar el borrador
 * (como Comercial #790). Columna `avisado` en red_venta_descuentos.
 *
 * ADITIVA e idempotente. Las filas que ya existen se marcan avisadas: con la lógica anterior el aviso salió al
 * generarlas, así que no se vuelve a mandar.
 */
export class RedConveniosDescuentoAvisado1796100000000 implements MigrationInterface {
  name = 'RedConveniosDescuentoAvisado1796100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isPg = queryRunner.connection.options.type === 'postgres';
    if (!(await queryRunner.hasTable('red_venta_descuentos'))) return;
    if (await hasColumn(queryRunner, 'red_venta_descuentos', 'avisado', isPg)) return;
    const def = isPg ? 'boolean NOT NULL DEFAULT false' : 'boolean NOT NULL DEFAULT (0)';
    await queryRunner.query(`ALTER TABLE "red_venta_descuentos" ADD COLUMN "avisado" ${def}`);
    await queryRunner.query(`UPDATE "red_venta_descuentos" SET "avisado" = ${isPg ? 'true' : '1'}`);
  }

  /** Quita la columna (Postgres y SQLite >= 3.35); no-op en SQLite viejo. */
  public async down(queryRunner: QueryRunner): Promise<void> {
    const isPg = queryRunner.connection.options.type === 'postgres';
    if (!(await hasColumn(queryRunner, 'red_venta_descuentos', 'avisado', isPg))) return;
    try {
      await queryRunner.query(`ALTER TABLE "red_venta_descuentos" DROP COLUMN "avisado"`);
    } catch {
      // SQLite viejo (sin DROP COLUMN): se deja la columna, es inocua.
    }
  }
}
