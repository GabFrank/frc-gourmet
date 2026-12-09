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
 * Tótem de autoatención (docs/planes/PLAN-totem-autoatencion.md).
 *
 * ADITIVA e idempotente: tabla `totems`, columnas nullable en `pedidos_online`
 * y `tienda_online_config.permite_totem` (default false: nada cambia hasta que
 * alguien prenda el tótem). Los tipos y canales son varchar, no hay enum nativo.
 */
export class TotemAutoatencion1795400000000 implements MigrationInterface {
  name = 'TotemAutoatencion1795400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isPg = queryRunner.connection.options.type === 'postgres';
    const id = isPg ? '"id" SERIAL PRIMARY KEY' : '"id" integer PRIMARY KEY AUTOINCREMENT NOT NULL';
    const ts = isPg ? 'TIMESTAMP NOT NULL DEFAULT now()' : "datetime NOT NULL DEFAULT (datetime('now'))";
    const boolF = isPg ? 'boolean NOT NULL DEFAULT false' : 'boolean NOT NULL DEFAULT (0)';
    const boolT = isPg ? 'boolean NOT NULL DEFAULT true' : 'boolean NOT NULL DEFAULT (1)';

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "totems" (
        ${id},
        "nombre" varchar(80) NOT NULL,
        "token" varchar(64) NOT NULL,
        "token_llamador" varchar(64) NOT NULL,
        "activo" ${boolT},
        "dispositivo_id" integer NOT NULL,
        "printer_id" integer NULL REFERENCES "printers"("id") ON DELETE SET NULL,
        "consumo_local" ${boolT},
        "para_llevar" ${boolT},
        "cocina_sin_cobrar" ${boolF},
        "minutos_expira" integer NOT NULL DEFAULT 30,
        "created_at" ${ts},
        "updated_at" ${ts},
        "created_by" integer NULL REFERENCES "usuarios"("id"),
        "updated_by" integer NULL REFERENCES "usuarios"("id")
      )`);
    await queryRunner.query(`CREATE UNIQUE INDEX IF NOT EXISTS "idx_totems_token" ON "totems" ("token")`);
    await queryRunner.query(`CREATE UNIQUE INDEX IF NOT EXISTS "idx_totems_token_llamador" ON "totems" ("token_llamador")`);

    const cols: [string, string][] = [
      ['totem_id', 'integer NULL'],
      ['turno', 'integer NULL'],
      ['fecha_turno', 'varchar(10) NULL'],
      ['consumo', 'varchar(10) NULL'],
      ['ruc', 'varchar(20) NULL'],
      ['razon_social', 'varchar(150) NULL'],
      ['clave_idempotencia', 'varchar(64) NULL'],
    ];
    for (const [col, def] of cols) {
      if (!(await hasColumn(queryRunner, 'pedidos_online', col, isPg))) {
        await queryRunner.query(`ALTER TABLE "pedidos_online" ADD COLUMN "${col}" ${def}`);
      }
    }
    // Turno único por tótem y día de negocio (los NULL no colisionan).
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "idx_pedidos_online_totem_turno" ON "pedidos_online" ("totem_id", "fecha_turno", "turno")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "idx_pedidos_online_clave_idem" ON "pedidos_online" ("clave_idempotencia")`,
    );

    if (!(await hasColumn(queryRunner, 'tienda_online_config', 'permite_totem', isPg))) {
      await queryRunner.query(`ALTER TABLE "tienda_online_config" ADD COLUMN "permite_totem" ${boolF}`);
    }
  }

  /**
   * Revertir: no borra pedidos (solo las columnas del tótem). Antes de usarlo en
   * producción: apagar `permite_totem` y cobrar o cancelar los pedidos TOTEM abiertos.
   */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_pedidos_online_clave_idem"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_pedidos_online_totem_turno"`);
    try {
      await queryRunner.query(`ALTER TABLE "tienda_online_config" DROP COLUMN "permite_totem"`);
      for (const col of ['clave_idempotencia', 'razon_social', 'ruc', 'consumo', 'fecha_turno', 'turno', 'totem_id']) {
        await queryRunner.query(`ALTER TABLE "pedidos_online" DROP COLUMN "${col}"`);
      }
    } catch {
      // No-op para SQLite viejo (sin soporte DROP COLUMN)
    }
    await queryRunner.query(`DROP TABLE IF EXISTS "totems"`);
  }
}
