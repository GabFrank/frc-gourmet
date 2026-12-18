import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Solicitudes del funcionario en la PWA (vale primero) y ficha completa.
 * Ver docs/planes/PLAN-solicitudes-funcionario.md.
 *
 * - `funcionario_ficha` (1:1 con funcionarios): contacto de emergencia, salud y ubicación.
 * - `solicitudes_rrhh` y `solicitud_mensajes` (motor de solicitudes; hoy VALE).
 * El pago del vale autorizado reusa `pagar-vale-caja` (EgresoCaja tipo VALE): no hace falta columna nueva en el arqueo.
 * ADITIVA e idempotente: no toca filas existentes de `personas`, `funcionarios` ni `vales`.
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

    let t = 'funcionario_ficha';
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

    t = 'solicitudes_rrhh';
    await q.query(`CREATE TABLE IF NOT EXISTS "${t}" (\n  ${[
      ...base,
      `"tipo" varchar(20) NOT NULL`, `"funcionario_id" integer NOT NULL`, `"estado" varchar(12) NOT NULL DEFAULT 'PENDIENTE'`,
      `"datos" text NOT NULL`, `"respuesta" text NULL`, `"resuelto_por_id" integer NULL`, `"resuelto_en" ${ts} NULL`,
      `"vale_id" integer NULL`,
      ...baseFk(t), fk(t, 'funcionario_id', 'funcionarios'), fk(t, 'resuelto_por_id', 'usuarios'),
    ].join(',\n  ')}\n)`);
    await q.query(`CREATE INDEX IF NOT EXISTS "IDX_solicitudes_rrhh_func_estado" ON "${t}" ("funcionario_id", "estado")`);
    await q.query(`CREATE INDEX IF NOT EXISTS "IDX_solicitudes_rrhh_estado_tipo" ON "${t}" ("estado", "tipo")`);

    t = 'solicitud_mensajes';
    await q.query(`CREATE TABLE IF NOT EXISTS "${t}" (\n  ${[
      ...base,
      `"solicitud_id" integer NOT NULL`, `"autor_usuario_id" integer NULL`, `"texto" text NOT NULL`,
      ...baseFk(t), fk(t, 'solicitud_id', 'solicitudes_rrhh'), fk(t, 'autor_usuario_id', 'usuarios'),
    ].join(',\n  ')}\n)`);
    await q.query(`CREATE INDEX IF NOT EXISTS "IDX_solicitud_mensajes_solicitud" ON "${t}" ("solicitud_id")`);

    // SQLite: `notificaciones_rrhh.tipo` tiene un CHECK con la lista vieja de tipos; se reconstruye la tabla
    // (mismas columnas y filas) con los tipos nuevos de solicitudes. En Postgres la columna es varchar: no hace falta.
    if (!isPg && (await q.hasTable('notificaciones_rrhh'))) await this.ampliarTiposNotificacionSqlite(q);

    // Claves de configuración (las mismas del seed de configuracion-rrhh.handler): así aparecen en RRHH › Configuración
    // sin apretar «Cargar valores por defecto», que no anda desde un cliente HTTP. Llega apagado.
    if (await q.hasTable('configuraciones_rrhh')) {
      for (const [clave, valor, tipo, desc] of [
        ['SOLICITUDES_ACTIVAS', 'false', 'BOOLEAN', 'Permitir que los funcionarios pidan vales desde la app. Apagado solo bloquea pedir: lo abierto se sigue resolviendo'],
        ['VALE_SOLICITUD_PORCENTAJE_MAX', '50', 'NUMBER', 'Tope del vale pedido por la app: % del salario base por mes, menos lo ya pedido en el mes'],
      ]) {
        const ya = await q.query(`SELECT 1 FROM "configuraciones_rrhh" WHERE "clave" = ${isPg ? '$1' : '?'}`, [clave]);
        if (!ya.length) {
          await q.query(`INSERT INTO "configuraciones_rrhh" ("clave", "valor", "tipo", "descripcion", "activo") VALUES (${isPg ? '$1, $2, $3, $4, true' : '?, ?, ?, ?, 1'})`, [clave, valor, tipo, desc]);
        }
      }
    }
  }

  private static readonly TIPOS_NUEVOS = ['SOLICITUD_NUEVA', 'SOLICITUD_CONSULTA', 'SOLICITUD_RESUELTA', 'FICHA_CORRECCION'];

  private async ampliarTiposNotificacionSqlite(q: QueryRunner): Promise<void> {
    const [row] = await q.query(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'notificaciones_rrhh'`);
    const sql: string = row?.sql ?? '';
    const m = sql.match(/"tipo" varchar CHECK\( "tipo" IN \(([^)]*)\) \)/);
    if (!m) return; // sin CHECK: nada que ampliar
    const actuales = m[1].split(',').map((x) => x.trim().replace(/^'|'$/g, ''));
    const faltan = SolicitudesFuncionario1797604418835.TIPOS_NUEVOS.filter((t) => !actuales.includes(t));
    if (!faltan.length) return;
    const lista = [...actuales, ...faltan].map((t) => `'${t}'`).join(',');
    const nuevoSql = sql
      .replace(m[0], `"tipo" varchar CHECK( "tipo" IN (${lista}) )`)
      .replace(/^CREATE TABLE "notificaciones_rrhh"/, 'CREATE TABLE "temporary_notificaciones_rrhh"');
    const indices: { sql: string }[] = await q.query(
      `SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'notificaciones_rrhh' AND sql IS NOT NULL`,
    );
    const cols: { name: string }[] = await q.query(`PRAGMA table_info("notificaciones_rrhh")`);
    const lc = cols.map((c) => `"${c.name}"`).join(', ');
    await q.query(nuevoSql);
    await q.query(`INSERT INTO "temporary_notificaciones_rrhh"(${lc}) SELECT ${lc} FROM "notificaciones_rrhh"`);
    await q.query(`DROP TABLE "notificaciones_rrhh"`);
    await q.query(`ALTER TABLE "temporary_notificaciones_rrhh" RENAME TO "notificaciones_rrhh"`);
    for (const i of indices) await q.query(i.sql);
  }

  /**
   * Borra solo lo que crea esta migración. Antes de un down: exportar solicitudes_rrhh,
   * solicitud_mensajes y funcionario_ficha.
   */
  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS "IDX_solicitud_mensajes_solicitud"`);
    await q.query(`DROP TABLE IF EXISTS "solicitud_mensajes"`);
    await q.query(`DROP INDEX IF EXISTS "IDX_solicitudes_rrhh_func_estado"`);
    await q.query(`DROP INDEX IF EXISTS "IDX_solicitudes_rrhh_estado_tipo"`);
    await q.query(`DROP TABLE IF EXISTS "solicitudes_rrhh"`);
    await q.query(`DROP INDEX IF EXISTS "UQ_funcionario_ficha_funcionario"`);
    await q.query(`DROP TABLE IF EXISTS "funcionario_ficha"`);
    // SQLite: el CHECK ampliado de notificaciones_rrhh.tipo se deja (los tipos de más son inocuos).
    // Las claves SOLICITUDES_ACTIVAS y VALE_SOLICITUD_PORCENTAJE_MAX también quedan (sin tablas no hacen nada).
  }
}
