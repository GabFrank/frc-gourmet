# Verificación independiente (Python, sin el código de Gourmet) de los mensajes LOTE_* contra contrato-lote.md de Comercial (PR #759).
import json, hashlib, unicodedata, subprocess, sys
db = sys.argv[1]
def q(sql): return subprocess.check_output(['psql','-h','127.0.0.1','-U','postgres',db,'-Atc',sql]).decode().strip().splitlines()
CAB = ['uuid','version','rucAcreedora','rucEmpleadora','tipo','periodo','idRemotoFuncionario','inicio','corte','monedaIso','total','hash','items']
ITEM = ['itemUuid','tipo','idRemoto','documento','nombre','ventaCreditoId','sucursalId','cuotaId','cuotaSucursalId','fechaVenta','monto','ajusteDe']
def s(v): return '' if v is None else str(v)
def h(p):
    l = ['|'.join(['v1',s(p['uuid']),s(p['version']),s(p['rucAcreedora']),s(p['rucEmpleadora']),s(p['tipo']),s(p['periodo']),s(p['inicio']),s(p['corte']),s(p['monedaIso']),s(p['total'])])]
    for i in sorted(p['items'], key=lambda x: x['itemUuid']):
        n = unicodedata.normalize('NFC', s(i['nombre']).strip())
        l.append('|'.join([s(i['itemUuid']),s(i['tipo']),s(i['idRemoto']),s(i['documento']),n,s(i['ventaCreditoId']),s(i['sucursalId']),s(i['cuotaId']),s(i['cuotaSucursalId']),s(i['fechaVenta']),s(i['monto']),s(i['ajusteDe'])]))
    return hashlib.sha256('\n'.join(l).encode()).hexdigest()
def v3java(name):
    b = bytearray(hashlib.md5(name.encode()).digest()); b[6] = (b[6] & 0x0f) | 0x30; b[8] = (b[8] & 0x3f) | 0x80
    x = b.hex(); return f'{x[:8]}-{x[8:12]}-{x[12:16]}-{x[16:20]}-{x[20:]}'
fallas = 0
def ok(c, m):
    global fallas
    print(('  ✓ ' if c else '  ✗ ') + m); fallas += (not c)
for row in q("SELECT payload FROM red_envios WHERE tipo='LOTE_PROPUESTO' ORDER BY id"):
    p = json.loads(row)
    ok(sorted(p.keys()) == sorted(CAB), f"LOTE_PROPUESTO {p['uuid'][:8]} v{p['version']}: campos exactos del contrato")
    ok(all(sorted(i.keys()) == sorted(ITEM) for i in p['items']), f"  {len(p['items'])} ítems con los 12 campos del contrato")
    ok(h(p) == p['hash'], '  hash v1 recalculado según el contrato = hash enviado')
    ok(str(sum(int(i['monto']) for i in p['items'])) == p['total'] and isinstance(p['total'], str), '  total como texto en escala 0 = suma de ítems')
    ok(all(isinstance(i['monto'], str) and '.' not in i['monto'] for i in p['items']), '  montos como texto sin decimales')
    ok(len(p['inicio']) == 16 and p['corte'].endswith('T00:00'), f"  fechas LocalDateTime sin zona: {p['inicio']} → {p['corte']}")
for row in q("SELECT payload FROM red_envios WHERE tipo='LOTE_APLICADO' ORDER BY id"):
    p = json.loads(row)
    ok(sorted(p.keys()) == sorted(['uuid','version','hash','deudaUuid']), 'LOTE_APLICADO: campos exactos')
    ok(p['deudaUuid'] == v3java(f"convenio-lote-deuda:{p['uuid']}:{p['version']}"), '  deudaUuid = UUID.nameUUIDFromBytes de Java (recalculado en Python)')
for t, k in [('LOTE_ANULACION_PEDIDA', ['uuid','version','motivo']), ('LOTE_CONFIRMADO', ['uuid','version','hash']), ('LOTE_OBSERVADO', ['uuid','version','items']), ('LOTE_ANULADO', ['uuid','motivo']), ('LOTE_ANULACION_RECHAZADA', ['uuid','motivo'])]:
    for row in q(f"SELECT payload FROM red_envios WHERE tipo='{t}'"):
        ok(sorted(json.loads(row).keys()) == sorted(k), f'{t}: campos exactos')
print('fallas', fallas); sys.exit(1 if fallas else 0)
