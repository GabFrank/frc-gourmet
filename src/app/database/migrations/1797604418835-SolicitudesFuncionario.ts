import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Solicitudes del funcionario en la PWA (vale primero) y ficha completa.
 * Ver docs/planes/PLAN-solicitudes-funcionario.md.
 *
 * Fase A: tabla `funcionario_ficha` (1:1 con funcionarios): contacto de emergencia, salud y ubicación.
 * ADITIVA e idempotente: no toca filas existentes de `personas` ni `funcionarios`.
 */
export class SolicitudesFuncionario1797604418835 implements MigrationInterface {
  name = 'SolicitudesFuncionario1797604418835';

  public async up(q: QueryRunner): Promise<void> {
    const isPg = q.connection.options.type === 'postgres';
    const ns = q.connection.namingStrategy;
    const fkn = (t: string, c: string, r: string) => ns.foreignKeyName(t, [c], r, ['id']);
    const ts = isPg ? 'TIMESTAMP' : 'datetime';
    const now = isPg ? 'now()' : "(datetime('now'))";
    const pk = isPg ? 'SERIAL PRIMARY KEY' : 'integer PRIMARY KEY AUTOINCREMENT NOT NULL';
    const coord = isPg ? 'numeric(10,7)' : 'decimal(10,7)';
    const bF = isPg ? 'boolean NOT NULL DEFAULT false' : 'boolean NOT NULL DEFAULT (0)';
    const fk = (t: string, c: string, r: string) =>
      `CONSTRAINT "${fkn(t, c, r)}" FOREIGN KEY ("${c}") REFERENCES "${r}"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`;
    const base = [
      `"id" ${pk}`, `"created_at" ${ts} NOT NULL DEFAULT ${now}`, `"updated_at" ${ts} NOT NULL DEFAULT ${now}`,
      `"created_by" integer NULL`, `"updated_by" integer NULL`,
    ];
    const baseFk = (t: string) => [fk(t, 'created_by', 'usuarios'), fk(t, 'updated_by', 'usuarios')];

    const t = 'funcionario_ficha';
    await q.query(`CREATE TABLE IF NOT EXISTS "${t}" (\n  ${[
      ...base,
      `"funcionario_id" integer NOT NULL`,
      `"contacto_emergencia_nombre" varchar NULL`, `"contacto_emergencia_telefono" varchar NULL`,
      `"contacto_emergencia_parentesco" varchar NULL`,
      `"grupo_sanguineo" varchar NULL`, `"condiciones_salud" text NULL`,
      `"direccion_lat" ${coord} NULL`, `"direccion_lng" ${coord} NULL`,
      `"direccion_referencia" varchar NULL`, `"direccion_origen" varchar NULL`,
      `"identidad_cargada_por_funcionario" ${bF}`,
      `"ficha_verificada_por" integer NULL`, `"ficha_verificada_en" ${ts} NULL`,
      ...baseFk(t), fk(t, 'funcionario_id', 'funcionarios'), fk(t, 'ficha_verificada_por', 'usuarios'),
    ].join(',\n  ')}\n)`);
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS "UQ_funcionario_ficha_funcionario" ON "${t}" ("funcionario_id")`);
  }

  /** Borra solo lo que crea esta migración. Antes de un down: exportar funcionario_ficha. */
  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS "UQ_funcionario_ficha_funcionario"`);
    await q.query(`DROP TABLE IF EXISTS "funcionario_ficha"`);
  }
}
