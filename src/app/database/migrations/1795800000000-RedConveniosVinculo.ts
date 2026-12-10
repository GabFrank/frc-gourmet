import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Red de convenios, G3 alta/baja automática de funcionarios (#381, docs/planes/PLAN-red-convenios.md).
 *
 * ESTRICTAMENTE ADITIVO: una tabla nueva vacía. Estados como texto.
 */
export class RedConveniosVinculo1795800000000 implements MigrationInterface {
  name = 'RedConveniosVinculo1795800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isPg = queryRunner.connection.options.type === 'postgres';
    const pk = isPg ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT';
    const ts = isPg ? 'TIMESTAMP' : 'datetime';
    const ahora = isPg ? 'now()' : "datetime('now')";
    const falso = isPg ? 'false' : '0';
    if (await queryRunner.hasTable('convenio_vinculo')) return;
    await queryRunner.query(`CREATE TABLE "convenio_vinculo" (
      "id" ${pk},
      "empresa_par_id" integer NOT NULL,
      "tipo_doc" varchar(10) NOT NULL,
      "documento_canonico" varchar(40) NOT NULL,
      "id_remoto" varchar(60) NOT NULL,
      "nombre" varchar(200) NULL,
      "version" integer NOT NULL DEFAULT 0,
      "cliente_id" integer NULL,
      "estado" varchar(20) NOT NULL,
      "autorizacion_descuento" boolean NOT NULL DEFAULT ${falso},
      "fecha_autorizacion" varchar(30) NULL,
      "motivo_revision" varchar(300) NULL,
      "fecha_ingreso" varchar(10) NULL,
      "fecha_egreso" varchar(10) NULL,
      "alta_automatica" boolean NOT NULL DEFAULT ${falso},
      "created_at" ${ts} NOT NULL DEFAULT (${ahora}),
      "updated_at" ${ts} NOT NULL DEFAULT (${ahora})
    )`);
    await queryRunner.query(`CREATE UNIQUE INDEX "uq_convenio_vinculo_par_remoto" ON "convenio_vinculo" ("empresa_par_id", "id_remoto")`);
    await queryRunner.query(`CREATE INDEX "ix_convenio_vinculo_doc" ON "convenio_vinculo" ("tipo_doc", "documento_canonico")`);
    await queryRunner.query(`CREATE INDEX "ix_convenio_vinculo_cliente" ON "convenio_vinculo" ("cliente_id")`);
    await queryRunner.query(`CREATE INDEX "ix_convenio_vinculo_estado" ON "convenio_vinculo" ("estado")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "convenio_vinculo"`);
  }
}
