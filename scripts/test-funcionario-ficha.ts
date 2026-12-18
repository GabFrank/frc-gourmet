/**
 * Solicitudes del funcionario — fase A: ficha obligatoria, CI, teléfono y links de Google Maps.
 *
 * Uso: npm run test:funcionario-ficha
 */
import {
  coordenadasDeLinkMaps, coordenadasValidas, fichaFaltantes, linkGoogleMaps, normalizarCi, telefonoValido,
} from '../src/app/shared/utils/funcionario-ficha.util';

let passed = 0;
let failed = 0;
function ok(cond: boolean, name: string, extra?: any) {
  if (cond) { passed++; console.log(`  ✓ ${name}`); } else { failed++; console.error(`  ✗ ${name}`, extra !== undefined ? JSON.stringify(extra) : ''); }
}
const igual = (a: any, b: any) => JSON.stringify(a) === JSON.stringify(b);

console.log('\n[ficha] === faltantes ===');
const completa = {
  imageUrl: 'app://profile-images/1.jpg', nombre: 'ANA', apellido: 'PEREZ', documento: '1234567', telefono: '0981 123 456',
  lat: -25.3, lng: -57.6, emergenciaNombre: 'JUAN', emergenciaTelefono: '0982 000 111',
};
ok(fichaFaltantes(completa).length === 0, 'ficha completa → sin faltantes');
ok(igual(fichaFaltantes(null), ['FOTO', 'NOMBRE', 'APELLIDO', 'CI', 'TELEFONO', 'UBICACION', 'EMERGENCIA_NOMBRE', 'EMERGENCIA_TELEFONO']), 'null → faltan los 8');
ok(igual(fichaFaltantes({ ...completa, imageUrl: '  ' }), ['FOTO']), 'foto en blanco → FOTO');
ok(igual(fichaFaltantes({ ...completa, lat: 0, lng: 0 }), ['UBICACION']), 'GPS 0,0 → UBICACION');
ok(igual(fichaFaltantes({ ...completa, lat: '-25.3', lng: '' }), ['UBICACION']), 'lng vacía → UBICACION');
ok(igual(fichaFaltantes({ ...completa, emergenciaTelefono: '12' }), ['EMERGENCIA_TELEFONO']), 'teléfono de emergencia corto → falta');
ok(fichaFaltantes({ ...completa, lat: '-25.2822', lng: '-57.6351' }).length === 0, 'coordenadas en texto (como vienen de Postgres decimal) → válidas');

console.log('\n[ficha] === CI y teléfono ===');
ok(normalizarCi('1.234.567') === '1234567', 'CI con puntos → limpia');
ok(normalizarCi(' 4567890 ') === '4567890', 'CI con espacios → limpia');
ok(normalizarCi('1234') === null, 'CI de 4 dígitos → inválida');
ok(normalizarCi('12345A') === null, 'CI con letras → inválida');
ok(normalizarCi(null) === null && normalizarCi(undefined) === null, 'CI vacía → null');
ok(telefonoValido('+595 981 123456') && telefonoValido('(021) 555-123'), 'teléfonos con formato → válidos');
ok(!telefonoValido('abc123456') && !telefonoValido('12345') && !telefonoValido(''), 'letras, corto o vacío → inválido');

console.log('\n[ficha] === links de Google Maps ===');
const m = (s: string) => coordenadasDeLinkMaps(s);
ok(igual(m('https://www.google.com/maps/@-25.2822,-57.6351,17z'), { ok: true, lat: -25.2822, lng: -57.6351 }), '@lat,lng');
ok(igual(m('https://www.google.com/maps/place/Casa/@-25.30,-57.60,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d-25.2911!4d-57.6122'),
  { ok: true, lat: -25.2911, lng: -57.6122 }), '!3d!4d (lugar marcado) gana sobre @ (centro del mapa)');
ok(igual(m('https://maps.google.com/?q=-25.31,-57.59'), { ok: true, lat: -25.31, lng: -57.59 }), 'q=lat,lng');
ok(igual(m('https://www.google.com/maps/search/?api=1&query=-25.31%2C-57.59'), { ok: true, lat: -25.31, lng: -57.59 }), 'query= con coma codificada');
ok(igual(m('-25.2822, -57.6351'), { ok: true, lat: -25.2822, lng: -57.6351 }), 'texto «lat, lng» pegado');
ok(igual(m('https://maps.app.goo.gl/AbCdEf123'), { ok: false, motivo: 'LINK_CORTO' }), 'link corto → LINK_CORTO');
ok(igual(m('hola que tal'), { ok: false, motivo: 'SIN_COORDENADAS' }), 'basura → SIN_COORDENADAS');
ok(igual(m(''), { ok: false, motivo: 'VACIO' }), 'vacío → VACIO');
ok(igual(m('https://www.google.com/maps/@95.0,-57.6,17z'), { ok: false, motivo: 'SIN_COORDENADAS' }), 'latitud fuera de rango → rechazada');
ok(!coordenadasValidas(null, -57) && coordenadasValidas(-25, -57), 'coordenadasValidas');
ok(linkGoogleMaps(-25.3, '-57.6') === 'https://www.google.com/maps/search/?api=1&query=-25.3,-57.6', 'link para abrir en Google Maps');

console.log(`\n[ficha] RESULTADO: ${passed} passed, ${failed} failed.`);
process.exit(failed ? 1 : 0);
