import { MigrationInterface, QueryRunner } from 'typeorm';

async function hasColumn(q: QueryRunner, table: string, column: string, isPg: boolean): Promise<boolean> {
  if (isPg) {
    const rows = await q.query(`SELECT 1 FROM information_schema.columns WHERE table_name = $1 AND column_name = $2`, [table, column]);
    return rows.length > 0;
  }
  const rows = await q.query(`PRAGMA table_info("${table}")`);
  return Array.isArray(rows) && rows.some((r: any) => r.name === column);
}

/**
 * Votaciones v2 (docs/planes/PLAN-votaciones-v2.md §1). ADITIVA e idempotente.
 * Enums como varchar (sin CHECK), JSON como text.
 */
export class VotacionesV21795600000000 implements MigrationInterface {
  name = 'VotacionesV21795600000000';

  private cols(isPg: boolean): [string, string, string][] {
    const b = (v: boolean) => (isPg ? `boolean NOT NULL DEFAULT ${v}` : `boolean NOT NULL DEFAULT (${v ? 1 : 0})`);
    const dec = isPg ? 'numeric(18,2)' : 'decimal(18,2)';
    return [
      ['dr_encuesta', 'tipo', "varchar(30) NOT NULL DEFAULT 'EVALUACION_COMPANEROS'"],
      ['dr_encuesta', 'anonima', b(true)],
      ['dr_encuesta', 'obligatoria', b(false)],
      ['dr_encuesta', 'visibilidad_resultado', "varchar(30) NOT NULL DEFAULT 'PRIVADO_ADMIN'"],
      ['dr_encuesta', 'top_n', 'integer NOT NULL DEFAULT 3'],
      ['dr_encuesta', 'min_votantes_vista_personal', 'integer NOT NULL DEFAULT 5'],
      ['dr_encuesta', 'periodicidad', "varchar(20) NOT NULL DEFAULT 'MANUAL'"],
      ['dr_encuesta', 'hora_cierre', 'varchar(5) NULL'],
      ['dr_periodo', 'config_snapshot', 'text NULL'],
      ['dr_periodo', 'origen', "varchar(10) NOT NULL DEFAULT 'MANUAL'"],
      ['dr_voto_agregado', 'suma_simple', `${dec} NULL`],
    ];
  }

  public async up(q: QueryRunner): Promise<void> {
    const isPg = q.connection.options.type === 'postgres';
    for (const [t, c, def] of this.cols(isPg)) {
      if (!(await hasColumn(q, t, c, isPg))) await q.query(`ALTER TABLE "${t}" ADD COLUMN "${c}" ${def}`);
    }
    const ns = q.connection.namingStrategy;
    const fkn = (t: string, c: string, r: string) => ns.foreignKeyName(t, [c], r, ['id']);
    const ts = isPg ? 'TIMESTAMP' : 'datetime';
    const now = isPg ? 'now()' : "(datetime('now'))";
    const pk = isPg ? 'SERIAL PRIMARY KEY' : 'integer PRIMARY KEY AUTOINCREMENT NOT NULL';
    const dec = isPg ? 'numeric(18,2)' : 'decimal(18,2)';
    const bF = isPg ? 'boolean NOT NULL DEFAULT false' : 'boolean NOT NULL DEFAULT (0)';
    const fk = (t: string, c: string, r: string) =>
      `CONSTRAINT "${fkn(t, c, r)}" FOREIGN KEY ("${c}") REFERENCES "${r}"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`;
    const base = (t: string) => [
      `"id" ${pk}`, `"created_at" ${ts} NOT NULL DEFAULT ${now}`, `"updated_at" ${ts} NOT NULL DEFAULT ${now}`,
      `"created_by" integer NULL`, `"updated_by" integer NULL`,
    ];
    const baseFk = (t: string) => [fk(t, 'created_by', 'usuarios'), fk(t, 'updated_by', 'usuarios')];

    let t = 'dr_encuesta_participante';
    await q.query(`CREATE TABLE IF NOT EXISTS "${t}" (\n  ${[
      ...base(t),
      `"encuesta_id" integer NOT NULL`, `"grupo_id" integer NULL`, `"funcionario_id" integer NULL`,
      `"rol" varchar(10) NOT NULL DEFAULT 'AMBOS'`,
      ...baseFk(t), fk(t, 'encuesta_id', 'dr_encuesta'), fk(t, 'grupo_id', 'dr_grupo'), fk(t, 'funcionario_id', 'funcionarios'),
    ].join(',\n  ')}\n)`);
    await q.query(`CREATE INDEX IF NOT EXISTS "IDX_dr_encuesta_participante_encuesta" ON "${t}" ("encuesta_id")`);

    t = 'dr_periodo_participante';
    await q.query(`CREATE TABLE IF NOT EXISTS "${t}" (\n  ${[
      ...base(t),
      `"periodo_id" integer NOT NULL`, `"funcionario_id" integer NOT NULL`,
      `"evaluador" ${bF}`, `"evaluado" ${bF}`, `"peso_voto" ${dec} NOT NULL DEFAULT 1`,
      ...baseFk(t), fk(t, 'periodo_id', 'dr_periodo'), fk(t, 'funcionario_id', 'funcionarios'),
    ].join(',\n  ')}\n)`);
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS "UQ_dr_periodo_participante_periodo_func" ON "${t}" ("periodo_id", "funcionario_id")`);
  }

  public async down(q: QueryRunner): Promise<void> {
    const isPg = q.connection.options.type === 'postgres';
    await q.query(`DROP TABLE IF EXISTS "dr_periodo_participante"`);
    await q.query(`DROP TABLE IF EXISTS "dr_encuesta_participante"`);
    for (const [t, c] of this.cols(isPg).reverse()) {
      if (!(await hasColumn(q, t, c, isPg))) continue;
      try { await q.query(`ALTER TABLE "${t}" DROP COLUMN "${c}"`); } catch { /* SQLite viejo */ }
    }
  }
}
