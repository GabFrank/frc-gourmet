# PLAN — Aguinaldo como documento aparte y mes trabajado en las liquidaciones

Fecha: 2026-12-07 · Autor: CEO FRC Gourmet · Estado: borrador para auditoría

## 1. Problema (verificado en código y en producción el 07/12/2026)

1. **El aguinaldo se mete solo en el sueldo.** `generar-liquidacion-borrador`
   (`electron/handlers/liquidacion-sueldo.handler.ts`, paso 8) agrega el ítem
   AGUINALDO cuando `periodo` termina en `-12`. No hay forma de sacarlo desde la
   pantalla (el detalle solo deja borrar ítems manuales), ni de pagarlo aparte.
2. **El monto se congela parcial.** Si el `Aguinaldo` del año no existe, se crea
   con `SUM(totalHaberes de liquidaciones APROBADA/PAGADA del año) / 12` y no se
   recalcula al regenerar. En Don Franco (07/12) quedaron Ester ₲ 1.014.667,
   Gladys ₲ 1.031.500 y Fermina ₲ 1.014.833, con 4 meses: faltan noviembre y
   diciembre. Además usa `totalHaberes`, que incluye todo HABER (vacaciones
   vendidas, el propio aguinaldo, etc.).
3. **El período es el mes de pago, no el trabajado.** El diálogo propone el mes
   actual y Don Franco lo usa así: el sueldo de octubre quedó como `2026-11`, el
   de noviembre como `2026-12`. Consecuencias:
   - el sistema cree que noviembre es diciembre y suma el aguinaldo;
   - horas extra, bonos y penalizaciones se toman por fecha **dentro del mes del
     período**: en `2026-12` entran las de diciembre (aún no ocurridas) y las de
     noviembre no entran nunca. Los vales sí, porque no dependen de la fecha;
   - generar noviembre como `2026-11` choca con la liquidación ya PAGADA.

## 2. Referencia: FRC Comercial (consultado al CEO FRC Comercial, develop 06/12)

- `Aguinaldo` es un documento aparte por funcionario y año: CALCULADO → APROBADO → PAGADO.
- No se puede aprobar antes de `MES_AGUINALDO` (config, 12): nunca se congela un parcial.
- La liquidación suma el aguinaldo solo si está APROBADO y sin `liquidacion_id`.
- Pago separado: egreso propio de caja (origen `RRHH_AGUINALDO`), recibo propio,
  anulación vuelve a APROBADO. Pagado aparte **no netea** vales ni préstamos.
- Sin pago parcial. Sin IPS sobre el aguinaldo.
- La intención documentada (aún no del todo en su código) es base = lo percibido
  remunerativo del año / 12.

Copiamos el modelo, con dos diferencias: en Gourmet la inclusión en el sueldo es
una **elección explícita** al generar (no automática), y el cálculo usa lo
percibido + lo que falta del año.

## 3. Solución

### 3.1 Mes trabajado (`periodo_trabajado`)
- Columna nueva `liquidaciones_sueldo.periodo_trabajado` (`varchar(7)`, nullable).
- `periodo` sigue siendo el mes de pago y la clave de unicidad (no cambia nada
  de lo histórico ni de los reportes por período).
- Horas extra, bonos y penalizaciones se buscan con los límites de
  `periodo_trabajado ?? periodo`. `fechaInicio/fechaFin` de la liquidación
  pasan a ser los del mes trabajado.
- Diálogo de generar: dos campos, «Mes de pago» (por defecto el actual) y
  «Mes trabajado» (por defecto el anterior). Se muestran los dos en la lista,
  el detalle y el recibo.
- Liquidaciones viejas: `periodo_trabajado = NULL` → se comportan como hoy.
  **Sin backfill** (regla: sin arreglos retroactivos).
- Guarda: no dos liquidaciones no anuladas del mismo funcionario con el mismo
  mes trabajado (aviso claro).

### 3.2 Aguinaldo como documento aparte
- Migración: en `aguinaldos` agregar `monto_percibido`, `monto_proyectado`,
  `monto_anterior`, `recalculado_en`, `aprobado_por_id`, `fecha_aprobacion`,
  `fuente_pago` (CAJA_MAYOR|CUENTA_BANCARIA), `movimiento_id`,
  `cuenta_bancaria_id`, `observacion`. En `caja_mayor_movimientos` agregar
  `aguinaldo_id` (nullable), como ya existe `liquidacion_sueldo_id`.
- **Cálculo** (`calcularAguinaldo(funcionario, anio)`, función pura + tests):
  - percibido = suma de ítems HABER remunerativos (SALARIO_BASE, HORA_EXTRA,
    BONO_MANUAL, COMISION) de liquidaciones APROBADA/PAGADA cuyo mes trabajado
    (o período, si es NULL) cae en el año;
  - proyectado = salario base × meses del año aún no liquidados (proporcional
    desde `fechaIngreso`, hasta diciembre inclusive);
  - monto = (percibido + proyectado) / 12, redondeado a guaraníes.
  - Recalcular pisa solo CALCULADO y guarda `monto_anterior`/`recalculado_en`.
- **Aprobar** (`aprobar-aguinaldo`): solo desde el mes `MES_AGUINALDO` (config
  RRHH, 12 por defecto); recalcula antes de aprobar y congela. Volver a
  CALCULADO permitido mientras no esté pagado.
- **Pagar aparte** (`pagar-aguinaldo`): solo APROBADO y sin `liquidacion_id`.
  Mismo patrón que `pagar-liquidacion-sueldo`: Caja Mayor (EGRESO_SALARIO con
  `aguinaldo_id`, observación «AGUINALDO <año> - <funcionario>») o cuenta
  bancaria (SALIDA_MANUAL). Monto entero, sin neteo, sin IPS. → PAGADO.
- **Anular pago** (`anular-pago-aguinaldo`): revierte el movimiento y vuelve a
  APROBADO. La anulación directa del movimiento desde Caja Mayor se bloquea si
  tiene `aguinaldo_id` (igual que hoy con liquidaciones).
- **Dentro del sueldo (opcional):** casilla «Incluir aguinaldo aprobado» en el
  diálogo de generar (por defecto apagada). Se elimina la regla `-12`. Si está
  marcada y hay aguinaldo APROBADO sin liquidación, entra como HABER y al pagar
  pasa a PAGADO (como hoy). Sin la casilla, regenerar el borrador **saca** el
  ítem automático.
- **Recibo** PDF propio (`export-recibo-aguinaldo-pdf`), estilo del recibo de liquidación.
- **Pantalla Aguinaldos:** columnas percibido / proyectado / monto / estado;
  acciones Calcular año, Aprobar, Pagar (diálogo fuente igual al de
  liquidación), Anular pago, Recibo.
- **Permisos nuevos** (migración + seed): `RRHH_AGUINALDO_APROBAR`,
  `RRHH_AGUINALDO_PAGAR`. Calcular sigue con `RRHH_LIQUIDACION_GENERAR`.
- API web/mobile: canales nuevos en el channel map generado.

### 3.3 Fuera de alcance
- Pago consolidado (varios aguinaldos en un solo pago), pago parcial.
- Reporte para IPS/MTESS (tampoco existe en Comercial).
- Corregir liquidaciones ya pagadas.

## 4. Transición en Don Franco (las 3 liquidaciones de hoy)
- Con la versión nueva instalada: regenerar los 3 borradores `2026-12` con mes
  trabajado `2026-11` y sin la casilla → sale el aguinaldo y entran las horas
  extra/bonos de noviembre. Los `Aguinaldo` CALCULADO se recalculan al aprobar.
- Si hay que pagar antes de la versión nueva: borrar el ítem AGUINALDO por API
  (`eliminar-item-liquidacion`, con aprobación y backup JSON previo) y **no**
  regenerar esos borradores.

## 5. Fases
1. Migración + entidades + `calcularAguinaldo` + handlers (calcular, aprobar,
   pagar, anular, recibo) + `periodo_trabajado` en generar + tests.
2. Pantallas: diálogo de generar, lista/detalle de liquidaciones, Aguinaldos.
Una sola rama `feat/aguinaldo-separado` desde develop, un PR.

## 6. Pruebas
- Unit: `calcularAguinaldo` (ingreso a mitad de año, meses faltantes, exclusión
  de VACACION_VENTA/AGUINALDO, recálculo que no pisa APROBADO).
- Handlers (Postgres de la estación): generar con mes trabajado distinto del de
  pago (horas extra de noviembre entran, las de diciembre no); generar sin
  casilla no trae aguinaldo; con casilla trae solo APROBADO; aprobar antes de
  `MES_AGUINALDO` falla; pagar por Caja Mayor y por banco; anular pago revierte
  saldo y estado; anular el movimiento desde Caja Mayor queda bloqueado; pagar
  la liquidación con aguinaldo incluido lo marca PAGADO y anularla lo devuelve.
- UI en modo oscuro con la copia `donfranco_copia`: generar las 3 de prueba con
  mes trabajado 2026-11, calcular/aprobar/pagar un aguinaldo y ver saldo de Caja
  Mayor y recibo. Capturas al propietario.
- build, check, test:all (sin fallas nuevas sobre la línea base). No toca cobro,
  factura ni punto de venta.

## 7. Riesgos y vuelta atrás
- **Pago duplicado** (aparte y dentro del sueldo): `pagar-aguinaldo` exige
  `liquidacion_id` NULL y la inclusión en sueldo exige estado APROBADO sin
  liquidación; ambos en la misma transacción con lock de la fila. Test dedicado.
- **Caja descuadrada:** reutiliza `actualizarSaldoCajaMayor`/`ajustarSaldoCuentaBancaria`
  ya probados; anular revierte con el mismo helper. Test de saldo antes/después.
- **Liquidaciones históricas:** columnas nuevas nullable, sin backfill; con
  `periodo_trabajado` NULL el comportamiento es idéntico al actual.
- **Vuelta atrás:** revert del PR por squash; la migración tiene `down()` que
  borra las columnas y los permisos nuevos. Un aguinaldo pagado aparte con la
  versión nueva queda como movimiento EGRESO_SALARIO normal en Caja Mayor
  (el saldo no se pierde al revertir). Instalación en Don Franco solo con OK.

## 8. Decisiones del propietario
1. Base del aguinaldo: percibido remunerativo + proyectado hasta diciembre (recomendado) o solo lo percibido.
2. Default de «Mes trabajado» = mes anterior (recomendado).
3. Casilla «Incluir aguinaldo» apagada por defecto (recomendado).
4. Levantar la pausa de implementaciones para esto.
