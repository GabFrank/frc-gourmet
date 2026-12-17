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
 * Aprobación automática del día 1 (docs/planes/PLAN-credito-al-aprobar-y-aprobacion-dia1.md).
 *
 * ADITIVA e idempotente: marcas en `liquidaciones_sueldo` (las filas viejas quedan en false y se
 * pagan como hoy) + `liquidacion_auto_corrida` con `periodo` UNIQUE, que hace de candado para que
 * la corrida de un período la tome una sola instancia aunque haya varias contra la misma base.
 */
export class LiquidacionAprobacionAutomatica1795950000000 implements MigrationInterface {
  name = 'LiquidacionAprobacionAutomatica1795950000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isPg = queryRunner.connection.options.type === 'postgres';
    const boolF = isPg ? 'boolean NOT NULL DEFAULT false' : 'boolean NOT NULL DEFAULT (0)';
    const ts = isPg ? 'timestamp NULL' : 'datetime NULL';
    const cols: [string, string][] = [
      ['aprobada_automatica', boolF],
      ['revisado', boolF],
      ['revisado_por_id', 'integer NULL'],
      ['fecha_revisado', ts],
    ];
    for (const [col, def] of cols) {
      if (!(await hasColumn(queryRunner, 'liquidaciones_sueldo', col, isPg))) {
        await queryRunner.query(`ALTER TABLE "liquidaciones_sueldo" ADD COLUMN "${col}" ${def}`);
      }
    }
    const id = isPg ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT';
    const now = isPg ? 'timestamp NOT NULL DEFAULT now()' : "datetime NOT NULL DEFAULT (datetime('now'))";
    await queryRunner.query(`CREATE TABLE IF NOT EXISTS "liquidacion_auto_corrida" (
      "id" ${id},
      "periodo" varchar(7) NOT NULL,
      "estado" varchar(20) NOT NULL,
      "manual" ${boolF},
      "generadas" integer NOT NULL DEFAULT 0,
      "aprobadas" integer NOT NULL DEFAULT 0,
      "en_borrador" integer NOT NULL DEFAULT 0,
      "errores" integer NOT NULL DEFAULT 0,
      "detalle" text NULL,
      "inicio" ${now},
      "fin" ${ts}
    )`);
    await queryRunner.query(`CREATE UNIQUE INDEX IF NOT EXISTS "UQ_liquidacion_auto_corrida_periodo" ON "liquidacion_auto_corrida" ("periodo")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Aditiva: las columnas se dejan (bajarlas en sqlite reconstruye la tabla). Se borra solo la tabla del candado.
    await queryRunner.query(`DROP TABLE IF EXISTS "liquidacion_auto_corrida"`);
  }
}
