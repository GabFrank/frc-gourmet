# PLAN — PWA Gourmet: «Mis créditos en la red» (issue #425)

## Problema
Los funcionarios de Don Franco no ven en la PWA de Gourmet cuánto crédito tienen en las empresas de la red
de convenios (Bodega, Farmacia), cuánto usaron y qué compras tienen abiertas. La PWA de Comercial ya lo
muestra para sus funcionarios (tarjeta «Crédito en <empresa>» + lista en Mis finanzas). Gabriel pidió
paridad (29/12 y 30/12).

## Fuente de datos (todo local, sin llamar a la otra empresa)
Gourmet es la EMPLEADORA de su personal, así que ya tiene en su base lo necesario:
- `red_limites` rol `EMPLEADORA`, `id_remoto_funcionario = String(funcionario.id)`: límite que Don Franco
  fija por empresa (lo manda a la vendedora con LIMITE_ASIGNADO).
- `red_ventas` rol `EMPLEADORA`, `funcionario_id`: compras que Bodega/Farmacia le mandan (VENTA_CONVENIO),
  con `monto`, `monto_descontado`, `estado`, `numero_comprobante`, `fecha`, `periodo`.
- `red_empresas_par`: nombre de la empresa, `activa`.

Cálculo por empresa par activa:
- **Límite** = `red_limites.limite` (si no hay fila: 0 → «sin crédito habilitado todavía»).
- **Pendiente de cada venta** = `max(0, monto − monto_descontado)`.
- **Usado** = suma del pendiente de ventas en estado `VIGENTE`, `PENDIENTE_VINCULO` o `EN_RECLAMO`
  (las `ANULADA` y `NO_DESCONTAR` no cuentan: no se le descuentan al funcionario).
- **Disponible** = `max(0, límite − usado)`.
- Lista: las ventas con pendiente > 0 en esos estados, más recientes primero (tope 100), con comprobante,
  fecha, estado y pendiente. Sin detalle de productos (eso es la #424).
- `cantidadCompras` = cantidad de abiertas con pendiente > 0 (las mismas que la lista antes del tope).
- **Usado se calcula sobre TODAS las ventas abiertas** (agregado SQL aparte), nunca sobre la lista topada.

Nota: el saldo que controla la caja de Bodega/Farmacia es el de su propio central; lo que muestra Gourmet
es la vista de la empleadora y puede ir unos minutos atrás si la venta todavía no viajó. La pantalla dice que el
valor es referencial y que el límite real lo controla la caja de cada empresa.

## Cambios
1. **Servicio** `electron/services/red/red-mis-creditos.ts`: `misCreditosRed(m, funcionarioId)` →
   `[{ empresaParId, empresa, limite, usado, disponible, compras: [...] }]`. Solo pares activos y solo los
   que tienen límite o compras (para no mostrar tarjetas vacías de empresas donde no está sumado).
2. **Handler** `red-mis-creditos` (en `red-venta.handler.ts`): `ensurePermission(RRHH_DR_MIS_DATOS)` +
   `funcionarioDeSesion` (identidad de la sesión, nunca un id que venga del cliente). Solo lectura.
   Se elige `RRHH_DR_MIS_DATOS` porque ya es «ver lo mío», lo tiene el rol COLABORADOR_DR y no depende de
   las solicitudes (que están apagadas). Sin permisos nuevos ni migraciones.
3. **Sin preload ni api-channel-map**: la PWA llama por el passthrough `callIpc` → `/api/rpc`, igual que los
   canales dr-*/ft-*/sol-* (decidido al implementar; probado en sandbox con backend real).
4. **PWA** `projects/mobile`: página nueva `rrhh/mis-creditos` («Mis créditos»), entrada en el menú RRHH
   con el mismo permiso. Una tarjeta por empresa (límite / usado / disponible, barra de uso) y debajo la
   lista de compras abiertas. Estado vacío: «Todavía no tenés crédito habilitado en la red».
5. Sin cambios en el contrato de la red, en la caja ni en el cobro/factura.

## Pruebas
- Unit/integración del servicio con SQLite en memoria (patrón de las suites de red): límite sin ventas;
  ventas en cada estado (ANULADA y NO_DESCONTAR excluidas); descuento parcial (monto_descontado);
  par inactivo excluido; funcionario sin nada → lista vacía; otro funcionario no se mezcla;
  más de 100 compras abiertas (usado sobre todas); monto_descontado > monto (pendiente 0); usado > límite
  (disponible 0); compras sin fila de límite (límite 0).
- Handler: sin permiso → FORBIDDEN; con sesión resuelve el funcionario propio.
- Spec de la página mobile (render de tarjeta y estado vacío).
- Suites de red completas + build + check + test:all (no sumar fallas sobre la línea base).
- UI: levantar la PWA en sandbox con datos de prueba, capturas al propietario.
- No toca cobro, factura ni punto de venta → no aplica la prueba de cobrar/facturar.

## Riesgos
- Ningún funcionario de Don Franco tiene todavía límite ni alta en Bodega/Farmacia (falta «Enviar altas a
  la red»): la pantalla saldrá vacía hasta que eso pase. Esperado.
- Rendimiento: consulta por funcionario con índice `ix_red_ventas_funcionario`; despreciable.
- Exposición: solo datos del funcionario de la sesión.

## Vuelta atrás
Cambio aditivo (servicio, canal y página nuevos, sin migración). Revertir el squash-commit en develop;
la siguiente alpha lo saca (la PWA toma la versión nueva al recargar, como cualquier release). No deja datos.
