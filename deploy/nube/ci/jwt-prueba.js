#!/usr/bin/env node
/**
 * Nube fase 0, prueba de contenedores (deploy/nube/ci/probar.sh): llaves y JWT de un
 * Cloudflare Access FALSO. Solo crypto nativo, sin dependencias. Nada de esto sirve fuera de la prueba.
 *
 *   node jwt-prueba.js generar <dir> <equipo> <aud>
 *
 * Deja en <dir>:
 *   jwks.json          llave pública buena (kid «k-prueba»), lo que sirve /cdn-cgi/access/certs
 *   persona.jwt        persona válida (email)
 *   otra-llave.jwt     mismo kid, firmado con OTRA llave            → 403
 *   vencido.jwt        venció hace 2 h (más que el margen de 60 s)   → 403
 *   aud-mala.jwt       aud distinto                                 → 403
 *   iss-malo.jwt       iss de otro equipo                           → 403
 *   kid-desconocido.jwt kid que no está en el JWKS                  → 403
 *   servicio.jwt       service token (common_name, sin email)
 */
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const KID = 'k-prueba';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

function firmar(claims, key, kid = KID) {
  const cab = b64({ alg: 'RS256', kid, typ: 'JWT' });
  const cuerpo = b64(claims);
  const s = crypto.createSign('RSA-SHA256');
  s.update(`${cab}.${cuerpo}`);
  return `${cab}.${cuerpo}.${s.sign(key).toString('base64url')}`;
}

function generar(dir, equipo, aud) {
  if (!dir || !equipo || !aud) throw new Error('uso: jwt-prueba.js generar <dir> <equipo> <aud>');
  const buena = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const otra = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const iss = `https://${equipo}.cloudflareaccess.com`;
  const ahora = Math.floor(Date.now() / 1000);
  const base = { aud: [aud], iss, iat: ahora, nbf: ahora - 5, exp: ahora + 6 * 3600, type: 'app' };
  const persona = { ...base, email: 'prueba@ejemplo.com', sub: 'persona-prueba' };
  const servicio = { ...base, common_name: 'servicio-prueba.access', sub: '' };

  const jwk = buena.publicKey.export({ format: 'jwk' });
  const jwks = { keys: [{ ...jwk, kid: KID, alg: 'RS256', use: 'sig' }] };
  const archivos = {
    'jwks.json': JSON.stringify(jwks),
    'persona.jwt': firmar(persona, buena.privateKey),
    'otra-llave.jwt': firmar(persona, otra.privateKey),
    'vencido.jwt': firmar({ ...persona, iat: ahora - 4 * 3600, nbf: ahora - 4 * 3600, exp: ahora - 2 * 3600 }, buena.privateKey),
    'aud-mala.jwt': firmar({ ...persona, aud: ['otra-aud'] }, buena.privateKey),
    'iss-malo.jwt': firmar({ ...persona, iss: 'https://otro-equipo.cloudflareaccess.com' }, buena.privateKey),
    'kid-desconocido.jwt': firmar(persona, buena.privateKey, 'k-que-no-existe'),
    'servicio.jwt': firmar(servicio, buena.privateKey),
  };
  fs.mkdirSync(dir, { recursive: true });
  for (const [nombre, texto] of Object.entries(archivos)) fs.writeFileSync(path.join(dir, nombre), texto, { mode: 0o644 });
  console.log(`jwt-prueba: ${Object.keys(archivos).length} archivos en ${dir} (iss ${iss}, aud ${aud})`);
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === 'generar') generar(...args);
else {
  console.error('uso: jwt-prueba.js generar <dir> <equipo> <aud>');
  process.exit(2);
}
