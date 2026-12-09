/**
 * Idiomas del tótem (PLAN-totem-fase2 §2.4 y obs. 3 de la auditoría).
 * Uso: npm run test:totem-i18n
 */
import { TEXTOS, t, setIdioma, resetIdioma, idiomaActual } from '../projects/storefront/src/app/core/i18n';

let passed = 0, failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}

const claves = Object.keys(TEXTOS.es);
for (const idioma of ['pt', 'en'] as const) {
  const faltan = claves.filter((k) => !TEXTOS[idioma][k]);
  const sobran = Object.keys(TEXTOS[idioma]).filter((k) => !TEXTOS.es[k]);
  ok(faltan.length === 0, `${idioma}: tiene todas las claves del español`, faltan);
  ok(sobran.length === 0, `${idioma}: no tiene claves que el español no tenga`, sobran);
}
ok(idiomaActual() === 'es' && t('turno.listo') === 'Listo', 'arranca en español');
setIdioma('pt');
ok(t('turno.listo') === 'Pronto' && t('aviso.texto', { n: 5 }).includes('5 segundos'), 'portugués con variables');
(TEXTOS.pt as any)['solo.es'] = undefined;
(TEXTOS.es as any)['solo.es'] = 'Solo en español';
ok(t('solo.es') === 'Solo en español', 'clave faltante en pt → cae al español');
delete (TEXTOS.es as any)['solo.es'];
ok(t('no.existe') === 'no.existe', 'clave inexistente → la clave');
setIdioma('en');
ok(t('menu.agotado') === 'Sold out', 'inglés');
ok(setIdioma('fr') === 'es', 'idioma desconocido → español');
setIdioma('en');
resetIdioma();
ok(idiomaActual() === 'es', 'reset (inactividad o fin del turno) vuelve a español');

console.log(`\n${failed === 0 ? '✅' : '❌'} TOTEM i18n: ${passed} OK, ${failed} fallos.`);
process.exit(failed === 0 ? 0 : 1);
