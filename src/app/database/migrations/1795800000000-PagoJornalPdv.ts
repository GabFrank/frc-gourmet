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

/** Subcategorías de PERSONAL que usa el «Pago de jornal» del PdV. */
export const CATEGORIA_JORNALES = 'JORNALES';
export const CATEGORIA_ENTREGADORES = 'ENTREGADORES';

/**
 * Pago de jornal en el PdV (docs/planes/PLAN-pago-jornal-pdv.md).
 *
 * ADITIVA e idempotente: columnas nullable en `gastos_caja` (las filas viejas
 * quedan como gastos comunes) + subcategorías PERSONAL › JORNALES y
 * PERSONAL › ENTREGADORES, creadas solo si no existen (por nombre, sin ids).
 */
export class PagoJornalPdv1795800000000 implements MigrationInterface {
  name = 'PagoJornalPdv1795800000000';

  private cols(isPg: boolean): [string, string][] {
    const boolF = isPg ? 'boolean NOT NULL DEFAULT false' : 'boolean NOT NULL DEFAULT (0)';
    return [
      ['tipo_pago', 'varchar(20) NULL'],
      ['funcionario_id', 'integer NULL'],
      ['turno_id', 'integer NULL'],
      ['asistencia_id', 'integer NULL'],
      ['asistencia_creada_por_pago', boolF],
      ['beneficiario_nombre', 'varchar(120) NULL'],
      ['monto_motivo', 'varchar(255) NULL'],
    ];
  }

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isPg = queryRunner.connection.options.type === 'postgres';
    for (const [col, def] of this.cols(isPg)) {
      if (!(await hasColumn(queryRunner, 'gastos_caja', col, isPg))) {
        await queryRunner.query(`ALTER TABLE "gastos_caja" ADD COLUMN "${col}" ${def}`);
      }
    }
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_gastos_caja_funcionario_fecha" ON "gastos_caja" ("funcionario_id", "fecha")`,
    );

    // Subcategorías bajo PERSONAL (se crea PERSONAL si una base nueva no lo tiene).
    const p = (i: number) => (isPg ? `$${i}` : '?');
    let padre = await queryRunner.query(
      `SELECT id FROM "gastos_categorias" WHERE UPPER(nombre) = 'PERSONAL' AND padre_id IS NULL ORDER BY id LIMIT 1`,
    );
    if (!padre.length) {
      await queryRunner.query(`INSERT INTO "gastos_categorias" (nombre, activo) VALUES ('PERSONAL', ${isPg ? 'true' : '1'})`);
      padre = await queryRunner.query(
        `SELECT id FROM "gastos_categorias" WHERE UPPER(nombre) = 'PERSONAL' AND padre_id IS NULL ORDER BY id LIMIT 1`,
      );
    }
    const padreId = Number(padre[0].id);
    for (const nombre of [CATEGORIA_JORNALES, CATEGORIA_ENTREGADORES]) {
      const existe = await queryRunner.query(
        `SELECT 1 FROM "gastos_categorias" WHERE UPPER(nombre) = ${p(1)} AND padre_id = ${p(2)}`,
        [nombre, padreId],
      );
      if (!existe.length) {
        await queryRunner.query(
          `INSERT INTO "gastos_categorias" (nombre, padre_id, activo) VALUES (${p(1)}, ${p(2)}, ${isPg ? 'true' : '1'})`,
          [nombre, padreId],
        );
      }
    }
  }

  /**
   * Quita índice y columnas (Postgres y SQLite >= 3.35). Las subcategorías se
   * dejan: pueden tener gastos. ⚠️ Antes de correrlo en producción, exportar
   * los `gastos_caja` con `tipo_pago` no nulo (el vínculo con el funcionario
   * se pierde con las columnas).
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    const isPg = queryRunner.connection.options.type === 'postgres';
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_gastos_caja_funcionario_fecha"`);
    for (const [col] of this.cols(isPg).reverse()) {
      if (!(await hasColumn(queryRunner, 'gastos_caja', col, isPg))) continue;
      try {
        await queryRunner.query(`ALTER TABLE "gastos_caja" DROP COLUMN "${col}"`);
      } catch {
        // SQLite viejo (sin DROP COLUMN): se deja la columna, es inocua.
      }
    }
  }
}
