# PLAN — Comanda completa en cocina + delivery a crédito desde otra terminal

Pedido de Gabriel (13/12/2026), investigado el mismo día (`/estacion/notas/inv-comanda-pagare-2026-12-13.md`).
Rama: `fix/comanda-completa-pagare-delivery` desde `develop` (3351674a). Sin migraciones.

## A. Comanda de cocina incompleta

### Causa (verificada en código y en producción, 30 días, 3.125 ítems)
1. `createVentaItem` dispara `autoPrintComandaIfNeeded` con un `setTimeout` fijo de 2,5 s (`ventas.handler.ts:5363`). El PdV (`pdv.component.ts:2201/2209/2390-2410`) y la app de mozos (`projects/mobile/.../tomar-pedido.page.ts:608/748/810`) guardan adicionales, observaciones, sabores y modificaciones **después**, en llamadas separadas. Si tardan más de 2,5 s, el ítem sale sin ellos y queda `impreso=true`: nunca se reimprime. Prod: 7 ítems con modificador guardado 0,4–4 s después de imprimir.
2. El temporizador imprime **todos** los ítems no impresos de la venta, así que se lleva el ítem siguiente a medio armar. Prod: 7 ítems.
3. No hay cola por impresora: `printTicketSpecs` (`ticket.utils.ts:657`) acepta trabajos superpuestos en la misma térmica (el comentario de `:652` ya registra cortes de papel). Tampoco hay exclusión entre el temporizador y el worker de reintentos (`retryPendingComandas`) sobre la misma venta.
4. `cargarDetalleDeItems` (`documentos-tickets.handler.ts:415`) traga el error de modificadores e imprime igual, sin avisar.
5. Editar/personalizar un ítem ya lanzado (`pdv.component.ts:1980`, `:2063`) no vuelve a imprimir nada. Prod: ~15 ítems con observaciones agregadas minutos u horas después que nunca llegaron a cocina.

### Cambios
- **A1. «Ítem en armado» explícito (servidor).** `createVentaItem` acepta el campo de transporte `comandaDiferida: true` (se quita antes de guardar). Con él, el ítem entra en un registro en memoria `itemsEnArmado` (Map id → timeout) y **no** se imprime todavía. Nuevo RPC `comanda-items-listos` `[{ ventaId, ventaItemIds }]` (permiso `VENTAS_PDV`): saca esos ítems del registro e imprime la comanda de la venta. Respaldo: si el cliente nunca avisa (se cayó, error), a los **15 s** el ítem sale del registro y se imprime igual con lo que tenga guardado, y se loguea un warning. Sin `comandaDiferida` (clientes viejos, tótem, pedidos online, scripts), el comportamiento es el actual (2,5 s) — compatibilidad.
- **A2. Nunca imprimir un ítem en armado.** `printComandaInternal` en modo automático (`soloItemsNoImpresos`, sin `forceReprint`) excluye los ids de `itemsEnArmado`. Así el temporizador de un ítem no arrastra al siguiente a medio armar. La reimpresión manual (`forceReprint`) no cambia.
- **A3. Exclusión por venta.** `printComandaInternal` corre serializado por `ventaId` (cadena de promesas en memoria). Evita que el hook, `comanda-items-listos` y el worker de reintentos impriman en paralelo la misma venta (duplicados o cortes).
- **A4. Cola por impresora.** `printTicketSpecs` serializa los trabajos por impresora (cadena de promesas por clave de impresora: id o interfaz). Un trabajo que falla no frena la cola. Aplica a todo lo que imprime por ahí (comanda, ticket, pagaré): con eso deja de haber trabajos superpuestos en la misma térmica.
- **A5. Clientes avisan cuando el ítem está completo.** PdV de escritorio (alta normal, por peso, pizza por sabores) y app de mozos mandan `comandaDiferida: true` y, en un `finally` después de guardar personalización/sabores, llaman `comanda-items-listos`. Si el guardado de un modificador falla, se muestra el error (como hoy) y el ítem igual se avisa listo para que no quede trabado.
- **A6. Reimprimir lo editado.** Al confirmar «Editar» o «Personalizar» sobre un ítem que ya estaba `impreso`, si cambió cantidad, adicionales, modificaciones u observaciones, se imprime en su sector una comanda solo de ese ítem con la leyenda **«*** MODIFICADO ***»** arriba (nueva opción `ventaItemIds` + `leyenda` en `printComandaInternal`, nuevo RPC `reimprimir-comanda-item-modificado`). Si no cambió nada, no imprime.
- **A7. Error de modificadores visible.** Si `cargarDetalleDeItems` falla, la comanda igual sale pero se agrega a `errors` («comanda sin adicionales/observaciones de N ítems: revisar») para que el toast de impresión lo muestre.

## B. Delivery a crédito desde una terminal sin caja

### Causa
- `delivery-listar-pdv` arma `venta` para la lista sin `cliente` (`delivery.handler.ts:325`); el diálogo de cobro toma `data.venta.cliente` (`cobrar-venta-dialog`, `:343`, `:1558`), así que el crédito queda bloqueado (no depende de la terminal). Además `delivery-editar` (`:532`) cambia el cliente del delivery sin actualizar `venta.cliente`.
- `cobrar-venta-credito` llama `printPagareCpcTicketInternal(ds, cpcId)` sin `dispositivoId` (`cuentas-por-cobrar.handler.ts:1327`), así que el pagaré va a la impresora general (la de la caja principal).

### Cambios
- **B1.** `delivery-listar-pdv` incluye `venta.cliente` (id, nombre, RUC, tipo de convenio y lo que el diálogo de crédito ya lee) cargando la relación.
- **B2.** `delivery-editar`: si cambia el cliente y la venta está ABIERTA y sin cobros, actualiza también `venta.cliente` en la misma transacción. Con cobros o concluida, no se toca (igual que hoy).
- **B3.** `cobrar-venta-credito` resuelve `resolveRequestDeviceId(_event)` antes del `setImmediate` y le pasa `dispositivoId` al pagaré. `getPrinterByRol` ya prioriza la impresora del dispositivo y cae a la general si ese dispositivo no tiene una: en ese caso el comportamiento es el de hoy. El **ticket de venta** sigue donde está (Gabriel: lo de cobro va en la caja; solo el pagaré es la excepción).
- Requisito operativo: la terminal del delivery tiene que tener su impresora cargada en Dispositivos y alcanzable por red desde el servidor (la imprime el servidor). Se verifica en el local antes de dar por cerrado.

## Pruebas
- **Unitarias / handler (nuevas):**
  - ítem con `comandaDiferida` no se imprime antes de `comanda-items-listos`; sale completo con adicional y observación guardados 5 s después del alta;
  - respaldo de 15 s imprime si nunca llega el aviso;
  - dos ítems seguidos: el primero listo no arrastra al segundo en armado;
  - sin `comandaDiferida` → comportamiento actual (no se rompe tótem/pedido online);
  - exclusión por venta: hook + worker concurrentes no duplican;
  - cola por impresora: dos trabajos simultáneos salen en orden, sin solaparse; uno que falla no frena el siguiente;
  - edición de ítem impreso imprime «MODIFICADO» solo de ese ítem; sin cambios no imprime;
  - `delivery-listar-pdv` trae `venta.cliente`; `delivery-editar` sincroniza el cliente solo con venta abierta sin cobros;
  - `cobrar-venta-credito` pasa el `dispositivoId` del pedido al pagaré y cae a la general si el dispositivo no tiene impresora.
- Suites existentes de lo tocado (comanda, KDS, delivery, crédito, impresión) y `test:all` una vez al final (línea base de develop: 3 suites por entorno; no sumar fallas). `build` y `check`.
- **Prueba de punta a punta en la copia de Don Franco (sandbox, modo oscuro, con capturas al propietario):** mesa con 3 ítems (uno con adicional + observación, una pizza por sabores) lanzados rápido con latencia simulada de 4 s en el guardado de modificadores → la comanda (impresora de prueba a archivo) sale completa; editar uno → sale «MODIFICADO». Delivery a crédito de un cliente con convenio desde un dispositivo sin caja → el diálogo muestra el cliente, **se cobra a crédito de verdad y se factura**, y el pagaré sale en la impresora de ese dispositivo (archivo) y no en la general.
- En el local, después del merge: probar con la térmica real de cocina y la de delivery.

## Riesgos
- Registro en memoria: si el proceso del servidor se reinicia con un ítem en armado, se pierde el respaldo de 15 s; el ítem queda «nunca intentado» y sale con el próximo ítem de la venta o por reimpresión manual (igual que hoy cuando falla). Aceptable y raro.
- Un cliente viejo (terminal sin actualizar) sigue con el comportamiento de 2,5 s hasta que se actualice: no empeora.
- La cola por impresora hace que una impresora colgada demore los trabajos siguientes **de esa** impresora hasta su timeout actual; las otras impresoras no se afectan.
- Pagaré en la terminal del delivery: si su impresora no es alcanzable por red, el pagaré falla igual que hoy falla cualquier impresión (log + toast); el cobro ya está commiteado y se puede reimprimir el pagaré desde Cuentas por cobrar.

## Cómo se vuelve atrás
Un solo squash-merge: revert por PR a develop → sale una alpha que vuelve al comportamiento anterior. Sin migraciones ni datos que deshacer. Medida de emergencia sin release: ninguna necesaria (los clientes sin `comandaDiferida` ya usan el camino viejo).

## Observaciones de la auditoría del plan (se aplican al implementar)
- **Compatibilidad y vuelta atrás:** la app de mozos (`projects/mobile`) se sirve desde el mismo servidor y viaja en la misma alpha. Aun así, el `finally` que llama `comanda-items-listos` tolera el error (si el RPC no existe, loguea y sigue: el ítem sale por el respaldo o por el camino viejo), y `createVentaItem` quita `comandaDiferida` antes de guardar. Un servidor viejo ignora el campo porque TypeORM descarta las propiedades que no son columnas; se cubre con una prueba.
- **Permiso:** `comanda-items-listos` usa el mismo permiso que `createVentaItem` (`VENTAS_PDV`, que ya tienen GERENTE, CAJERO y MOZO según `test-roles-pdv-e2e`). Se suma al test de roles.
- **Sandbox sin efectos fuera:** la copia de Don Franco corre sin facturación electrónica real (SIFEN desactivado o en ambiente de prueba) y sin envíos de WhatsApp ni correo a clientes; se verifica antes de cobrar.
- **Un solo proceso:** Gourmet corre un único proceso de servidor (Electron main en la PC del servidor); las exclusiones en memoria valen para ese caso. Las cadenas por venta y por impresora se borran del Map cuando terminan (sin fuga de memoria).
- **Más de 15 s guardando:** si el aviso llega después de que el respaldo ya imprimió, `comanda-items-listos` detecta los modificadores guardados después de la impresión e imprime ese ítem con «*** MODIFICADO ***» (mismo camino que A6).
- **B1:** solo se agregan `cliente.id`, nombre, RUC y los campos que lee el diálogo de crédito; el RPC mantiene su permiso actual.
