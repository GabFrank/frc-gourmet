import { MigrationInterface, QueryRunner } from 'typeorm';

/** Chequeo de columna existente, independiente del driver y del locale. */
async function hasColumn(queryRunner: QueryRunner, table: string, column: string, isPg: boolean): Promise<boolean> {
  if (isPg) {
    const rows = await queryRunner.query(
      `SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2`,
      [table, column],
    );
    return rows.length > 0;
  }
  const rows = await queryRunner.query(`PRAGMA table_info("${table}")`);
  return Array.isArray(rows) && rows.some((r: any) => r.name === column);
}

/**
 * #244 (docs/planes/PLAN-244-adicional-media-pizza.md): marca por adicional para
 * cobrarlo entero en una fracción de pizza multisabor.
 *
 * ADITIVA e idempotente: default false = comportamiento actual (proporcional), así
 * que ningún precio cambia hasta que alguien marque un adicional.
 */
export class AdicionalCobroEnteroFraccion1795900000000 implements MigrationInterface {
  name = 'AdicionalCobroEnteroFraccion1795900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isPg = queryRunner.connection.options.type === 'postgres';
    if (!(await hasColumn(queryRunner, 'adicional', 'cobro_entero_en_fraccion', isPg))) {
      const def = isPg ? 'boolean NOT NULL DEFAULT false' : 'boolean NOT NULL DEFAULT (0)';
      await queryRunner.query(`ALTER TABLE "adicional" ADD COLUMN "cobro_entero_en_fraccion" ${def}`);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const isPg = queryRunner.connection.options.type === 'postgres';
    if (await hasColumn(queryRunner, 'adicional', 'cobro_entero_en_fraccion', isPg)) {
      await queryRunner.query(`ALTER TABLE "adicional" DROP COLUMN "cobro_entero_en_fraccion"`);
    }
  }
}
