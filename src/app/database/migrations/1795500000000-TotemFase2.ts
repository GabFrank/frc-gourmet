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
 * Tótem de autoatención, fase 2 (docs/planes/PLAN-totem-fase2.md).
 *
 * ADITIVA e idempotente. Todo apagado por defecto: sugeridos vacíos,
 * `ocultar_sin_stock` y `listo_desde_kds` en false, tótems solo en español.
 */
export class TotemFase21795500000000 implements MigrationInterface {
  name = 'TotemFase21795500000000';

  private cols(isPg: boolean): [string, string, string][] {
    const boolF = isPg ? 'boolean NOT NULL DEFAULT false' : 'boolean NOT NULL DEFAULT (0)';
    return [
      ['tienda_online_config', 'totem_sugeridos', 'text NULL'],
      ['tienda_online_config', 'ocultar_sin_stock', boolF],
      ['tienda_online_config', 'listo_desde_kds', boolF],
      ['totems', 'idiomas', "varchar(20) NOT NULL DEFAULT 'es'"],
    ];
  }

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isPg = queryRunner.connection.options.type === 'postgres';
    for (const [table, col, def] of this.cols(isPg)) {
      if (!(await hasColumn(queryRunner, table, col, isPg))) {
        await queryRunner.query(`ALTER TABLE "${table}" ADD COLUMN "${col}" ${def}`);
      }
    }
  }

  /** Quita las columnas (Postgres y SQLite >= 3.35); no-op en SQLite viejo. */
  public async down(queryRunner: QueryRunner): Promise<void> {
    const isPg = queryRunner.connection.options.type === 'postgres';
    for (const [table, col] of this.cols(isPg).reverse()) {
      if (!(await hasColumn(queryRunner, table, col, isPg))) continue;
      try {
        await queryRunner.query(`ALTER TABLE "${table}" DROP COLUMN "${col}"`);
      } catch {
        // SQLite viejo (sin DROP COLUMN): se deja la columna, es inocua.
      }
    }
  }
}
