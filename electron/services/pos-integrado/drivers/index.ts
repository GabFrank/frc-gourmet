/**
 * Registro de drivers de POS integrado. Para sumar una empresa: escribir su driver (o su dialecto
 * de `rest-dos-pasos`) y agregarlo a `DRIVERS`. El id se guarda en `maquinas_pos.integracion`:
 * nunca se renombra (una máquina con un id desconocido se trata como manual).
 */
import { DriverPos, DriverPosInfo } from '../tipos';
import { CATALOGO_OPERACIONES_POS } from '../../../../src/app/shared/utils/pos-operaciones.util';
import { driverFeitianDinelco } from './dialectos/feitian-dinelco';
import { driverBancardCajaPosA2 } from './dialectos/bancard-cajapos-a2';

const DRIVERS: DriverPos[] = [driverFeitianDinelco, driverBancardCajaPosA2];

export function driverPorId(id: string | null | undefined): DriverPos | undefined {
  return id ? DRIVERS.find((d) => d.id === id) : undefined;
}

export function infoDriver(d: DriverPos): DriverPosInfo {
  const capacidades = [...d.capacidades];
  return {
    id: d.id,
    nombre: d.nombre,
    empresa: d.empresa,
    puertoPorDefecto: d.puertoPorDefecto,
    campos: d.campos,
    capacidades,
    operacionesCobro: CATALOGO_OPERACIONES_POS.filter((o) => o.esCobro && d.capacidades.has(o.codigo)).map((o) => o.codigo),
    advertencias: d.advertencias ?? [],
  };
}

export function listarDrivers(): DriverPosInfo[] {
  return DRIVERS.map(infoDriver);
}
