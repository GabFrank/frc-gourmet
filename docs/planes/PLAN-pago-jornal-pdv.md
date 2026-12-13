# PLAN — Pago de jornal en el PdV (jornaleros y entregadores)

Fecha: 13/12/2026 · Pedido: Gabriel (panel, 13/12) · Rama: `feat/pago-jornal-pdv` desde `develop`

## Problema (verificado en producción, solo lectura)
- Por la caja del PdV (`gastos_caja`) salen ~₲ 35,7 M en 30 días a 22 personas (~₲ 114 M desde septiembre).
- `gastos_caja` solo guarda `descripcion` libre («PAGO ANDRES», «CALUDIO»…): no hay vínculo con el funcionario, el mismo nombre se escribe de varias formas y los pagos se reparten entre PERSONAL y OTROS GASTOS.
- 10 de esas personas no están como funcionarios; 5 están con `es_jornalero=false` y sueldo 0. `es_jornalero`/`valor_jornal` existen en `funcionarios` pero ningún flujo los usa.
- `asistencias` está vacía desde septiembre: no se sabe qué días trabajó cada uno.
- Habitualidad: Antonia 56 días, Andrés 58, Lorenza 52 en tres meses (riesgo IPS / Ministerio de Trabajo, hoy invisible).

## Decisión del propietario (13/12)
1. Pantalla «Pago de jornal» en el PdV.
2. Datos de los jornaleros: se piden en el grupo (lo lleva el Gerente Don Franco) y se dan de alta como funcionarios jornaleros.
3. **Entregadores**: categoría especial en la pantalla que permite pagar a alguien **no registrado**, con el nombre en la descripción.

## Qué se cambia

### 1. Base de datos (migración `1795700000000-PagoJornalPdv`, aditiva)
`gastos_caja` suma columnas, todas nullable (las filas viejas quedan intactas):
- `tipo_pago` varchar(20) null: `JORNAL` | `ENTREGADOR` | null (gasto común, como hoy).
- `funcionario_id` int null (sin FK física, como el resto de la entidad).
- `turno_id` int null.
- `asistencia_id` int null (la asistencia que creó este pago).
- `beneficiario_nombre` varchar(120) null (entregador no registrado).
- Índice `(funcionario_id, fecha)`.
Seed idempotente: subcategorías **PERSONAL › JORNALES** y **PERSONAL › ENTREGADORES** en `gastos_categorias` (se crean solo si no existen; se buscan por nombre bajo PERSONAL, sin depender de ids).
`down`: borra índice y columnas; no borra las subcategorías si tienen gastos.

### 2. Backend (`electron/handlers/gastos-caja.handler.ts`)
Canal nuevo **`create-pago-jornal`** (permiso `VENTAS_PDV`), en la misma transacción (`enTransaccionSiPostgres` + `assertCajaOperableConAjuste`, igual que `create-gasto-caja`):
- **JORNAL**: exige `funcionarioId` activo y con `esJornalero=true`, `turnoId` (uno o varios turnos → un gasto por turno), `monto > 0` (precargado con `valorJornal`, editable). Crea el `GastoCaja` (categoría JORNALES, descripción `JORNAL <NOMBRE> – <TURNO> – dd/mm`) y una `Asistencia` (fecha de la caja, turno, estado PRESENTE, `metodoRegistro='PAGO_JORNAL'`, `registradoPor` = cajero). Si ya existe asistencia de ese funcionario/fecha/turno se reusa.
- **Anti-duplicado**: si ya hay un pago JORNAL ACTIVO del mismo funcionario, fecha y turno, se rechaza con mensaje claro, salvo `confirmarDuplicado: true` (la pantalla pregunta «Ya se le pagó este turno hoy, ¿pagar igual?»).
- **Extras / faltantes**: renglón opcional `extra` (monto + motivo) que se guarda como otro `GastoCaja` JORNAL atado al mismo funcionario, sin crear asistencia. Los faltantes no se descuentan del jornal (siguen por vales/penalizaciones, fuera de este alcance).
- **ENTREGADOR**: sin funcionario; exige `beneficiarioNombre` (texto, mayúsculas) y `monto`. Categoría ENTREGADORES, descripción `ENTREGADOR <NOMBRE> – dd/mm`. No crea asistencia.
- **`anular-gasto-caja`**: si el gasto tiene `asistencia_id` creada por el pago y ya no queda otro pago activo que la use, la asistencia se borra en la misma transacción.
- `get-gastos-caja` y el resumen de caja: sin cambios de forma (los pagos siguen siendo gastos de caja y descuentan del cajón igual que hoy); se agrega `funcionario` (solo id y nombre) al select.
- Canales nuevos de lectura: **`get-jornaleros-pdv`** (funcionarios activos con `esJornalero`, id, nombre, valorJornal, turnos asignados; sin salario ni datos sensibles, permiso `VENTAS_PDV`) y **`get-reporte-jornales`** (filtros desde/hasta, funcionario, tipo; agrupa por persona y por semana/mes: días trabajados, turnos, monto; permiso `RRHH_VER` o `FINANCIERO_CAJA_VER`).
- Alta en `api-channel-map` para que `gourmet-ops` (Gerente) pueda leerlos.

### 3. PdV (Angular)
- En «Utilitarios» del PdV, tarjeta nueva **«Pago de jornal»** junto a «Gastos».
- Diálogo con dos pestañas:
  - **Jornalero**: buscador de funcionario (solo jornaleros activos), chips de turno (precarga los turnos asignados), monto precargado con el jornal × turnos y editable, extra opcional con motivo, resumen y botón Pagar. Aviso si ese día/turno ya se pagó.
  - **Entregador**: nombre (obligatorio, con autocompletar de nombres ya usados en ENTREGADOR para no escribirlos de cinco formas), monto, observación.
- El diálogo «Gastos» actual queda igual (para lo que no es personal).

### 4. RRHH › Jornales (reporte)
- Página nueva bajo RRHH: tabla por persona (días, turnos, total) y detalle por semana/mes, exportable.
- **Alerta de habitualidad**: marca a quien superó N días pagados en los últimos 30 (N en `configuracion_rrhh`, por defecto 15). Es solo un aviso, no bloquea pagos.
- Entregadores aparecen aparte, agrupados por nombre.

### 5. Documentación
- Skill `frc-gourmet-expert` (sección gastos de caja / RRHH) y página `gourmet-api-guia` (canales nuevos).

## Fuera de alcance
- Migrar retroactivamente los gastos viejos de texto libre (sin arreglos retroactivos). Opcional después: un reporte que sugiera el funcionario por similitud de nombre, sin escribir.
- Liquidación mensual de jornaleros y descuento de faltantes.
- Alta de los 10 jornaleros faltantes: la hace el Gerente con los datos del grupo (API `create-funcionario`, con aprobación), no este PR.

## Pruebas
- Unitarias (jest) del handler: JORNAL crea gasto + asistencia en una transacción; rechaza no jornalero / inactivo / monto 0; anti-duplicado y `confirmarDuplicado`; varios turnos → varios gastos; extra sin asistencia; ENTREGADOR exige nombre y no crea asistencia; anular borra la asistencia solo si no la usa otro pago; caja cerrada → error como hoy.
- Migración: `up`/`down`/`up` en la copia de Don Franco (Postgres) sin tocar los `gastos_caja` existentes; seed idempotente.
- Prueba de punta a punta en la copia de Don Franco: abrir caja, pagar jornal (día y noche) y un entregador, ver que descuentan del cajón en el resumen de cierre, anular uno, reporte RRHH con alerta. Capturas al propietario.
- `build`, `check`, `test:all` (3 suites en paralelo): sin fallas nuevas respecto de develop.
- No toca cobro ni facturación; sí toca el arqueo de caja (los pagos son gastos de caja) → se verifica el cierre de caja en la prueba de punta a punta.

## Riesgos
- **Arqueo de caja**: el pago sigue siendo un `GastoCaja` con el mismo flujo de descuento → mismo comportamiento que hoy. Cubierto por prueba de cierre.
- **Cajeros sin jornaleros cargados**: si el Gerente aún no los dio de alta, la pestaña Jornalero queda vacía; se muestra «No hay jornaleros cargados» y el gasto común sigue disponible. No se bloquea nada.
- **Datos personales**: `get-jornaleros-pdv` no devuelve salario, IPS ni cuenta bancaria.
- **Terminales con versión vieja**: no conocen el canal nuevo; siguen con «Gastos» como hoy.

## Cómo se vuelve atrás
- Revert del PR por PR nuevo; la migración `down` quita columnas e índice. Los gastos creados con la pantalla quedan como gastos comunes (descripción y monto intactos); las asistencias creadas quedan (son datos válidos) o se borran con `metodo_registro='PAGO_JORNAL'` con respaldo y OK.

## Observaciones de la auditoría (aplicadas al implementar)
- `metodo_registro` es varchar libre (sin enum ni CHECK): `PAGO_JORNAL` no requiere migración; se verifica igual en la copia.
- Columna `asistencia_creada_por_pago` boolean en `gastos_caja`: al anular solo se borra la asistencia si la creó el pago; nunca una preexistente de RRHH.
- Si el monto se aparta de `valor_jornal`, se exige motivo (`monto_motivo`) y queda guardado con el usuario que pagó; se marca en el reporte.
- Anti-duplicado con `SELECT … FOR UPDATE` sobre el funcionario dentro de la transacción (Postgres) + prueba de dos pagos simultáneos.
- Despliegue: la alpha se instala sola; respaldo JSON de `gastos_caja` y `asistencias` antes de abrir la versión en Don Franco. Antes de un `down`, exportar los gastos con `tipo_pago` no nulo.
- Prueba de arqueo: el cierre de caja debe cuadrar al guaraní con la suma de pagos de la prueba. La copia de Don Franco vive solo en la estación (acceso del bot), no se comparte.
- Transición: el reporte muestra cuántos pagos de PERSONAL siguen saliendo por «Gastos» libre; cuando estén todos dados de alta, el propietario decide si se cierra ese camino.
