# PLAN — Búsqueda de clientes paginada y con crédito disponible (PdV / Delivery)

Pedido de Gabriel, 13/12/2026 22:58 (vía Gerente Don Franco).

## Problema

1. **Crear delivery → «Buscar cliente»** (`BuscarClienteDialogComponent`) trae TODOS los clientes
   con `get-clientes` sin filtros y filtra en memoria. Sin paginación: lento con muchos clientes
   (Don Franco tiene cientos de fichas de convenio) y en la PC Delivery viaja todo por RPC.
   El mismo diálogo lo usa el PdV en «Asociar cliente» (`pdv.component.ts` `asociarCliente`).
2. Esa lista no dice si el cliente tiene **crédito** ni **cuánto le queda disponible**.
3. **Diálogo de pago del PdV** (`CobrarVentaDialogComponent`): el autocomplete de cliente carga
   todos los activos y muestra solo «· crédito». Gabriel quiere ver el **saldo disponible** de
   cada cliente con crédito.

## Regla de «disponible»

Misma regla que el cobro a crédito (`cuentas-por-cobrar.handler.ts` ~L1150, decisión 2026-11-09):
`disponible = max(0, limite_credito − saldoActual − reservadoWeb)`, donde `reservadoWeb` son los
pedidos online a crédito aún sin aceptar (`credito-tienda.utils.ts`). Si `credito = false` o
`limite_credito <= 0`, el cliente **no tiene crédito** (se muestra «sin crédito» / nada).
Así lo que ve el cajero coincide con lo que el sistema le va a dejar vender.

## Cambios

### Backend (`electron/handlers/personas.handler.ts`)
- Canal nuevo **`get-clientes-paginated`** `(params: { termino?, page=0, pageSize=20 (máx 100), activo?, soloCredito? })`
  → `{ items, total }`.
  - Misma búsqueda unificada que `get-clientes` (nombre, apellido, documento, razón social, RUC)
    **más teléfono** (`persona.telefono`), que hoy filtra el diálogo en memoria.
  - Orden `persona.nombre ASC`, `skip/take` en SQL, `getManyAndCount`.
  - Cada item sale «liviano»: id, razon_social, ruc, credito, limite_credito, saldoActual,
    activo, persona {id, nombre, apellido, documento, telefono, direccion}, tipo_cliente {id, nombre}
    y **`creditoDisponible`** (number | null; null = sin crédito).
  - `reservadoWeb` se calcula **en una sola consulta agrupada** para los ids de la página
    (no N+1), reutilizando los mismos filtros que `reservadoWeb()` (se extrae a
    `reservadoWebPorClientes(m, ids)` en `credito-tienda.utils.ts`, y `reservadoWeb` pasa a
    usarla o queda igual con test que verifica que coinciden).
- `get-clientes` **no se toca** (lo usan otras pantallas).
- Sin cambios de base de datos ni migraciones. Solo lectura.

### Puente
- `preload.ts` (`getClientesPaginated`), regenerar `src/app/web/api-channel-map.generated.ts`
  con `node scripts/generate-mobile-api-map.js`, `RepositoryService` (abstracto),
  `repository-ipc.service.ts` y stub en `repository-http.service.ts` (igual que `getClientes`).
- Verificar en `rpc-router.ts` que el canal nuevo pasa por RPC desde terminales (PC Delivery)
  con el mismo permiso/política que `get-clientes`.

### Frontend
- **`BuscarClienteDialogComponent`**: búsqueda del lado del servidor con debounce 300 ms
  (más Enter / botón buscar), `mat-paginator` (20 por página), indicador de carga.
  Columnas: NOMBRE (nombre + apellido / razón social), RUC/CI, TELÉFONO, **CRÉDITO**
  (chip «Disp. ₲ X / límite ₲ Y», rojo si disponible = 0, «—» sin crédito). Devuelve el mismo
  objeto `Cliente` que hoy (los que llaman no cambian; si `seleccionarCliente` del delivery
  necesita más campos, se pide `get-cliente` por id al elegir).
- **`CobrarVentaDialogComponent`**: el autocomplete deja de cargar todos los clientes; busca
  en el servidor (`getClientesPaginated`, pageSize 20, debounce 250 ms, desde 1 carácter;
  vacío = primeros 20). Cada opción muestra «· crédito disp. ₲ X» (rojo si 0). El chip del cliente
  seleccionado muestra también el disponible. La preselección usa `data.venta.cliente`
  directamente (ya no lo busca en la lista completa).
- Formato de montos con el pipe/format de guaraníes que ya usa el diálogo.

## Pruebas
- **Unit (backend)**: `get-clientes-paginated` — paginado (total y skip/take), búsqueda por
  nombre/RUC/teléfono, `creditoDisponible` = límite − saldo − reservado web, null sin crédito o
  límite 0, nunca negativo, pageSize tope 100.
- **Unit (front)**: specs de `BuscarClienteDialog` (llama paginado con término y página, muestra
  crédito) y del autocomplete de `CobrarVentaDialog` (busca en servidor, no llama `getClientes`).
- **build, check, test:all** (3 suites en paralelo): no puede sumar fallas sobre la línea base de develop.
- **UI en sandbox con copia de Don Franco** (capturas al propietario):
  1. Crear delivery → Buscar cliente: paginar, buscar «Sosa» y por teléfono, ver chip de crédito.
  2. PdV → Asociar cliente (mismo diálogo).
  3. **Toca cobro**: en el diálogo de pago buscar un cliente con crédito, ver disponible, asignarlo
     y **cobrar a crédito de verdad** una venta de prueba (y una venta normal en efectivo con
     factura) para confirmar que el cobro y la facturación siguen iguales (regla incidente alpha.159).

## Riesgos
- Cambiar el autocomplete del cobro: si la búsqueda en servidor falla, el cajero no puede
  asignar cliente → se maneja el error con snackbar y la lista vacía, sin bloquear el cobro normal.
- Latencia RPC desde PC Delivery: debounce + pageSize 20 la reducen respecto a hoy (hoy viaja todo).
- El disponible es informativo; la validación real sigue en el backend del cobro a crédito.

## Vuelta atrás
Revertir el squash-commit del PR (sin migraciones ni datos tocados). `get-clientes` queda intacto.
