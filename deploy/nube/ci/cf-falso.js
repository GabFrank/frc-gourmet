#!/usr/bin/env node
/**
 * Nube fase 0, prueba de contenedores: Cloudflare Access FALSO. Sirve por HTTPS (certificado de
 * una CA de prueba que la app acepta por NODE_EXTRA_CA_CERTS) el JWKS que generó jwt-prueba.js
 * en GET /cdn-cgi/access/certs. En la red del compose de prueba se llama
 * prueba.cloudflareaccess.com (alias de red), así que la puerta (nube-acceso.ts) baja las
 * llaves de acá sin cambiar nada de la app. Lleva un contador de pedidos en GET /_pedidos.
 *
 *   node cf-falso.js <dir>    (dir con jwks.json, servidor.key y servidor.crt)
 */
'use strict';
const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');

const dir = process.argv[2] || '/w';
const puerto = Number(process.env.PUERTO || 443);
let pedidos = 0;

function atender(req, res) {
  const url = (req.url || '').split('?')[0];
  if (req.method === 'GET' && url === '/cdn-cgi/access/certs') {
    pedidos++;
    console.log(`[cf-falso] certs pedido ${pedidos}`);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(fs.readFileSync(path.join(dir, 'jwks.json')));
    return;
  }
  if (req.method === 'GET' && url === '/_pedidos') {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(String(pedidos));
    return;
  }
  res.writeHead(404);
  res.end();
}

const tls = { key: fs.readFileSync(path.join(dir, 'servidor.key')), cert: fs.readFileSync(path.join(dir, 'servidor.crt')) };
https.createServer(tls, atender).listen(puerto, () => console.log(`[cf-falso] https en :${puerto}`));
// También por HTTP en :8080, solo para el plan B (NUBE_CF_ACCESS_CERTS_URL=http://cf-falso:8080/cdn-cgi/access/certs)
// si la app no aceptara la CA de prueba por NODE_EXTRA_CA_CERTS.
http.createServer(atender).listen(8080, () => console.log('[cf-falso] http en :8080'));
