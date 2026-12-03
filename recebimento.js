/* =========================================================================
   RECEBIMENTO.JS — tela "Recebimento" do report DISTR e o envio das planilhas
   (Admin > Abastecimento). Fonte: três planilhas preenchidas à mão pelo time:
   Agendamento, Recebimento Distribuidora e Insumo. Cada envio grava um
   snapshot em dashboard_snapshots (a planilha inteira substitui a anterior);
   a conta é feita aqui, na leitura. Nome de colaborador não é lido.

   Regras: célula de data vazia = informação incompleta; traço "-" = etapa que
   não se aplica. Linha verde no Agendamento = carga recebida. Carga = mesmo
   Processo na mesma data. Cross docking = Agendamento com Destino DTC.
   Funções puras no fim (api) para o teste em node (testes-recebimento.js).
   ========================================================================= */
(function (global) {
'use strict';

var PAGINAS = { agenda: 'recebimento_agenda', distr: 'recebimento_distr', insumo: 'recebimento_insumo' };
var NOMES_ARQ = { agenda: 'Agendamento', distr: 'Recebimento Distribuidora', insumo: 'Insumo' };
var VERDE = '92D050';
var PRAZO_MAX = 180;
var MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
var MARCAS = [['miz', 'Mizuno'], ['oly', 'Olympikus'], ['ua', 'Under Armour'], ['sem', 'Sem marca']];

/* ---------- leitura de célula ---------- */
function norm(s) { return String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim(); }
function isoDe(a, m, d) { return a + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0'); }
// ISO 'aaaa-mm-dd', '-' (não se aplica) ou null (vazio / não é data)
function dataCel(v) {
  if (v == null) return null;
  if (typeof v === 'number') {
    if (v < 20000 || v > 80000) return null;
    return new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000).toISOString().slice(0, 10);
  }
  if (v instanceof Date) return isNaN(v) ? null : isoDe(v.getFullYear(), v.getMonth() + 1, v.getDate());
  var t = String(v).trim();
  if (/^-+$/.test(t)) return '-';
  var m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (m) return isoDe(m[3].length === 2 ? '20' + m[3] : m[3], +m[2], +m[1]);
  m = t.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : null;
}
// minutos desde 00:00, ou null
function horaCel(v) {
  if (typeof v === 'number') return Math.round((v % 1) * 1440);
  var m = String(v == null ? '' : v).match(/^\s*(\d{1,2})[:h](\d{2})/);
  return m ? (+m[1]) * 60 + (+m[2]) : null;
}
// número inteiro ou null ('-' e vazio)
function numCel(v) {
  if (typeof v === 'number') return Math.round(v);
  var t = String(v == null ? '' : v).trim().replace(/\./g, '').replace(',', '.');
  if (!t || isNaN(+t)) return null;
  return Math.round(+t);
}
function texto(v) { return v == null ? '' : String(v).trim(); }
function nfsDe(v) {
  if (typeof v === 'number') return [Math.round(v)];
  var t = texto(v);
  if (/^OT/i.test(t)) return [];
  return (t.match(/\d{3,9}/g) || []).map(Number);
}

/* ---------- classificação ---------- */
function marcaDe() {
  for (var i = 0; i < arguments.length; i++) {
    var t = norm(arguments[i]);
    if (/MIZ|\bMZ/.test(t)) return 'miz';
    if (/OLY|\bTO \d/.test(t)) return 'oly';
    if (/\bU\.? ?A\b|UNDER ARMOUR/.test(t)) return 'ua';
    if (/INSUMO/.test(t)) return 'ins';
  }
  return 'sem';
}
function materialDe(tipo) {
  var t = norm(tipo);
  var a = [['Calçado', /CAL|TENIS/], ['Vestuário', /VEST/], ['Acessório', /ACESS/], ['Meia', /MEIA/]].filter(function (p) { return p[1].test(t); });
  return a.length === 1 ? a[0][0] : 'Misto';
}

/* ---------- planilhas ---------- */
function acharCabecalho(linhas, exigidas) {
  for (var i = 0; i < Math.min(10, linhas.length); i++) {
    var cab = (linhas[i] || []).map(norm);
    if (exigidas.every(function (e) { return cab.indexOf(e) !== -1; })) return { i: i, cab: cab };
  }
  return null;
}
function colunas(cab, nomes) {
  var o = {};
  Object.keys(nomes).forEach(function (k) {
    o[k] = cab.indexOf(nomes[k]);
    if (o[k] === -1) throw new Error('Coluna "' + nomes[k] + '" não encontrada na planilha.');
  });
  return o;
}
function lerAgenda(linhas, verdes) {
  var h = acharCabecalho(linhas, ['DATA DE AGENDAMENTO', 'PROCESSO', 'DESTINO']);
  if (!h) throw new Error('Cabeçalho do Agendamento não encontrado.');
  var c = colunas(h.cab, { data: 'DATA DE AGENDAMENTO', proc: 'PROCESSO', itens: 'ITENS', vol: 'VOLUME', nfs: 'NFS/ OT', forn: 'FORNECEDOR', transp: 'TRANSPORTADORA', material: 'MATERIAL', destino: 'DESTINO' });
  var out = [];
  for (var i = h.i + 1; i < linhas.length; i++) {
    var r = linhas[i] || [];
    if (!texto(r[c.proc]) && !texto(r[c.nfs]) && numCel(r[c.vol]) == null) continue;
    out.push({ lin: i + 1, verde: !!(verdes && verdes[i]), data: dataCel(r[c.data]), proc: texto(r[c.proc]), itens: numCel(r[c.itens]), vol: numCel(r[c.vol]),
      nfs: texto(r[c.nfs]), nfl: nfsDe(r[c.nfs]), forn: texto(r[c.forn]), transp: texto(r[c.transp]), material: texto(r[c.material]), destino: texto(r[c.destino]) });
  }
  return out;
}
function lerDistr(linhas) {
  var h = acharCabecalho(linhas, ['DATA DE RECEBIMENTO', 'NFE', 'ITENS']);
  if (!h) throw new Error('Cabeçalho do Recebimento não encontrado.');
  var c = colunas(h.cab, { rec: 'DATA DE RECEBIMENTO', fimDesc: 'FIM DESCARREGAMENTO', ini: 'INICIO', fim: 'FIM', nf: 'NFE', itens: 'ITENS', vol: 'VOLUMES', forn: 'FORNECEDOR', fam: 'FAMILIA', tipo: 'TIPO DE MATERIAL',
    insp: 'DATA LIBERADA P/ INSPECAO', integ: 'DATA LIBERADA PARA INTEGRACAO', conf: 'DATA FINALIZADO CONFERENCIA', arm: 'DATA FINALIZADO ARMAZENAGEM', recusa: 'RECUSADA TOTAL', reprova: 'REPROVA DA QUALIDADE' });
  var out = [];
  for (var i = h.i + 1; i < linhas.length; i++) {
    var r = linhas[i] || [];
    if (numCel(r[c.nf]) == null && !dataCel(r[c.rec])) continue;
    out.push({ lin: i + 1, rec: dataCel(r[c.rec]), fimDesc: dataCel(r[c.fimDesc]), ini: horaCel(r[c.ini]), fim: horaCel(r[c.fim]), nf: numCel(r[c.nf]), itens: numCel(r[c.itens]) || 0, vol: numCel(r[c.vol]) || 0,
      forn: texto(r[c.forn]), fam: texto(r[c.fam]).replace(/\s+/g, ''), tipo: texto(r[c.tipo]), insp: dataCel(r[c.insp]), integ: dataCel(r[c.integ]), conf: dataCel(r[c.conf]), arm: dataCel(r[c.arm]),
      recusa: dataCel(r[c.recusa]), reprova: dataCel(r[c.reprova]) });
  }
  return out;
}
// aba NFS ABERTAS: só número da nota e status (a coluna de colaborador não é lida)
function lerAbertas(linhas) {
  var h = acharCabecalho(linhas, ['NF', 'STTS']);
  var o = {};
  if (!h) return o;
  var nf = h.cab.indexOf('NF'), st = h.cab.indexOf('STTS');
  linhas.slice(h.i + 1).forEach(function (r) { var n = numCel((r || [])[nf]); if (n != null) o[n] = texto(r[st]); });
  return o;
}
function lerInsumo(linhas) {
  var h = acharCabecalho(linhas, ['DATA', 'NFS', 'ITENS']);
  if (!h) throw new Error('Cabeçalho do Insumo não encontrado.');
  var c = colunas(h.cab, { data: 'DATA', nf: 'NFS', itens: 'ITENS', vol: 'VOLUME', forn: 'FORNECEDOR', integ: 'DATA DE INTEGRACAO' });
  var out = [];
  for (var i = h.i + 1; i < linhas.length; i++) {
    var r = linhas[i] || [], d = dataCel(r[c.data]);
    if (!d || d === '-') continue;
    out.push({ lin: i + 1, data: d, nf: texto(r[c.nf]), itens: numCel(r[c.itens]) || 0, vol: numCel(r[c.vol]) || 0, forn: texto(r[c.forn]), integ: dataCel(r[c.integ]) });
  }
  return out;
}
// Reconhece a planilha pelo cabeçalho e devolve { tipo, payload }
function lerPlanilha(XLSX, buffer) {
  var wb = XLSX.read(buffer, { type: 'array', cellStyles: true });
  var matriz = function (nome) {
    var ws = wb.Sheets[nome];
    if (!ws || !ws['!ref']) return [];
    var faixa = XLSX.utils.decode_range(ws['!ref']);
    faixa.s.r = 0; faixa.s.c = 0; faixa.e.c = Math.min(faixa.e.c, 25);
    return XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: true, range: faixa });
  };
  for (var s = 0; s < wb.SheetNames.length; s++) {
    var nome = wb.SheetNames[s], m = matriz(nome);
    if (acharCabecalho(m, ['DATA DE AGENDAMENTO', 'PROCESSO', 'DESTINO'])) {
      var ws = wb.Sheets[nome], verdes = {};
      for (var r = 0; r < m.length; r++) {
        for (var col = 0; col < 12; col++) {
          var cel = ws[XLSX.utils.encode_cell({ r: r, c: col })];
          var cor = cel && cel.s && cel.s.fgColor && cel.s.fgColor.rgb;
          if (cor && String(cor).toUpperCase().slice(-6) === VERDE) { verdes[r] = true; break; }
        }
      }
      var linhas = lerAgenda(m, verdes);
      if (!linhas.some(function (l) { return l.verde; })) throw new Error('Nenhuma linha verde no Agendamento. Envie o .xlsx original, com a cor das cargas recebidas.');
      return { tipo: 'agenda', payload: { linhas: linhas } };
    }
    if (acharCabecalho(m, ['DATA DE RECEBIMENTO', 'NFE', 'ITENS'])) {
      var ab = wb.SheetNames.filter(function (n) { return norm(n) === 'NFS ABERTAS'; })[0];
      return { tipo: 'distr', payload: { linhas: lerDistr(m), abertas: ab ? lerAbertas(matriz(ab)) : {} } };
    }
    if (acharCabecalho(m, ['DATA', 'NFS', 'ITENS', 'DATA DE INTEGRACAO'])) return { tipo: 'insumo', payload: { linhas: lerInsumo(m) } };
  }
  throw new Error('Planilha não reconhecida. Esperado: Agendamento, Recebimento Distribuidora ou Insumo.');
}

/* ---------- contas ---------- */
function ehData(v) { return !!v && v !== '-'; }
function dias(a, b) { return Math.round((Date.parse(b) - Date.parse(a)) / 86400000); }
function somar(l, k) { return l.reduce(function (t, x) { return t + (x[k] || 0); }, 0); }
function unicos(l) { var o = {}; l.forEach(function (x) { o[x] = 1; }); return Object.keys(o).length; }
function quantil(v, q) {
  if (!v.length) return null;
  var a = v.slice().sort(function (x, y) { return x - y; }), p = (a.length - 1) * q, i = Math.floor(p);
  return a[i] + ((a[Math.min(i + 1, a.length - 1)] - a[i]) * (p - i));
}
function estat(v) { return { n: v.length, media: v.length ? v.reduce(function (s, x) { return s + x; }, 0) / v.length : null, mediana: quantil(v, 0.5), p90: quantil(v, 0.9) }; }
function intervalos(l, de, ate) {
  // data fora de ordem ou intervalo acima de PRAZO_MAX é ano digitado errado: fica só no card de correção
  return l.filter(function (x) { return ehData(x[de]) && ehData(x[ate]) && x[ate] >= x[de]; })
    .map(function (x) { return dias(x[de], x[ate]); }).filter(function (n) { return n <= PRAZO_MAX; });
}
function etapaDe(r) {
  if (ehData(r.recusa)) return 'recusada';
  if (r.arm) return 'armazenada';
  if (r.conf) return 'conferida';
  if (r.integ) return 'integrada';
  if (r.insp) return 'liberada';
  return 'descarregada';
}
function chaveCarga(a) { return ehData(a.data) ? a.data + '|' + a.proc : 'sd|' + a.proc + '|' + a.transp; }
function resumoAgenda(l) {
  var cargas = {};
  l.forEach(function (a) { var k = chaveCarga(a); if (!cargas[k]) cargas[k] = marcaDe(a.proc, a.material, a.forn); });
  var marcas = {};
  Object.keys(cargas).forEach(function (k) { marcas[cargas[k]] = (marcas[cargas[k]] || 0) + 1; });
  var nfs = [];
  l.forEach(function (a) { nfs = nfs.concat(a.nfl); });
  return { itens: somar(l, 'itens'), vol: somar(l, 'vol'), nfs: unicos(nfs), cargas: Object.keys(cargas).length, marcas: marcas, semNf: l.filter(function (a) { return !a.nfl.length; }).length, linhas: l.length };
}
function maisDias(iso, n) { return new Date(Date.parse(iso + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10); }
function semanaDe(iso) { return new Date(iso + 'T12:00:00Z').getUTCDay(); }

function grupoDistr(l) {
  var g = { it: somar(l, 'itens'), nf: l.length, vol: somar(l, 'vol'), marcas: {} };
  MARCAS.forEach(function (m) {
    var s = l.filter(function (r) { var k = marcaDe(r.tipo, r.forn); return (k === 'ins' ? 'sem' : k) === m[0]; });
    var fam = {};
    s.forEach(function (r) { var f = r.fam || 's/f'; if (!fam[f]) fam[f] = [0, 0]; fam[f][0] += r.itens; fam[f][1]++; });
    g.marcas[m[0]] = { it: somar(s, 'itens'), nf: s.length, fam: fam };
  });
  return g;
}
function grupoCross(l) { return { it: somar(l, 'itens'), n: l.length, semit: l.filter(function (a) { return a.itens == null; }).length }; }
function grupoIns(l) { return { it: somar(l, 'itens'), nf: l.length }; }

// dados = { agenda:[], distr:[], insumo:[] }; hoje = 'aaaa-mm-dd'
function montar(dados, hoje) {
  var ag = dados.agenda || [], rec = dados.distr || [], ins = dados.insumo || [];
  var recebidas = {};
  rec.forEach(function (r) { if (r.nf != null) recebidas[r.nf] = true; });
  var pend = ag.filter(function (a) {
    return norm(a.destino) === 'DISTRIBUIDORA' && !a.verde && !(a.nfl.length && a.nfl.every(function (n) { return recebidas[n]; }));
  });
  var comData = pend.filter(function (a) { return ehData(a.data); });
  var semData = pend.filter(function (a) { return !ehData(a.data); });
  var proximos = [];
  for (var i = 1; i <= 21 && proximos.length < 4; i++) {
    var d = maisDias(hoje, i), fds = semanaDe(d) === 0 || semanaDe(d) === 6;
    if (!fds || comData.some(function (a) { return a.data === d; })) proximos.push(d);
  }
  var agendaDias = [{ tipo: 'atraso', r: resumoAgenda(comData.filter(function (a) { return a.data < hoje; })) },
    { tipo: 'hoje', data: hoje, r: resumoAgenda(comData.filter(function (a) { return a.data === hoje; })) }]
    .concat(proximos.map(function (p) { return { tipo: 'dia', data: p, r: resumoAgenda(comData.filter(function (a) { return a.data === p; })) }; }))
    .concat([{ tipo: 'semdata', r: resumoAgenda(semData) }]);

  var datasRec = rec.map(function (r) { return r.rec; }).filter(function (d) { return ehData(d) && d <= hoje; }).sort();
  var ultimo = datasRec[datasRec.length - 1] || hoje;
  var mesRef = ultimo.slice(0, 7), ano = mesRef.slice(0, 4);

  var etapas = {};
  ['descarregada', 'liberada', 'integrada', 'conferida', 'armazenada', 'recusada'].forEach(function (e) {
    var l = rec.filter(function (r) { return etapaDe(r) === e; });
    etapas[e] = { it: somar(l, 'itens'), nf: l.length };
  });

  var cross = ag.filter(function (a) { return norm(a.destino) === 'DTC' && a.verde && ehData(a.data); });
  var meses = [];
  for (var m = 1; m <= 12; m++) {
    var pre = ano + '-' + String(m).padStart(2, '0');
    var noMes = function (v) { return ehData(v) && v.slice(0, 7) === pre; };
    meses.push({ mes: pre, nome: MESES[m - 1],
      distr: grupoDistr(rec.filter(function (r) { return noMes(r.rec); })),
      cross: grupoCross(cross.filter(function (a) { return noMes(a.data); })),
      ins: grupoIns(ins.filter(function (x) { return noMes(x.data); })) });
  }
  var total = { mes: ano, nome: 'ano', distr: grupoDistr(rec), cross: grupoCross(cross.filter(function (a) { return a.data.slice(0, 4) === ano; })), ins: grupoIns(ins.filter(function (x) { return x.data.slice(0, 4) === ano; })) };
  var ateMes = 0;
  meses.forEach(function (x, i) { if (x.distr.it || x.cross.it) ateMes = i; });

  var famMat = {};
  rec.forEach(function (r) { var f = r.fam || 's/f', mt = materialDe(r.tipo); if (!famMat[f]) famMat[f] = {}; famMat[f][mt] = (famMat[f][mt] || 0) + 1; });
  var familias = {};
  Object.keys(famMat).forEach(function (f) {
    familias[f] = f.indexOf('/') !== -1 ? 'Mista' : Object.keys(famMat[f]).sort(function (a, b) { return famMat[f][b] - famMat[f][a]; })[0];
  });

  var insMes = ins.filter(function (x) { return x.data.slice(0, 7) === mesRef; });
  return {
    hoje: hoje, ultimoRec: ultimo, mesRef: mesRef,
    pendente: Object.assign(resumoAgenda(comData), { de: comData.map(function (a) { return a.data; }).sort()[0] || null, ate: comData.map(function (a) { return a.data; }).sort().pop() || null }),
    agendaDias: agendaDias,
    recMes: grupoDistr(rec.filter(function (r) { return ehData(r.rec) && r.rec.slice(0, 7) === mesRef; })),
    etapas: etapas,
    tempoTotal: estat(intervalos(rec, 'rec', 'arm')),
    tempos: [['Descarga → integração', estat(intervalos(rec, 'rec', 'integ'))], ['Integração → conferência', estat(intervalos(rec, 'integ', 'conf'))], ['Conferência → armazenagem', estat(intervalos(rec, 'conf', 'arm'))]],
    reprovas: rec.filter(function (r) { return ehData(r.reprova); }).length,
    recusas: rec.filter(function (r) { return ehData(r.recusa); }).length,
    ano: ano, meses: meses.slice(0, ateMes + 1), mesesTodos: meses, total: total, familias: familias,
    insumos: { aguardando: ins.filter(function (x) { return x.integ == null; }).length, lancamentos: ins.length, mes: grupoIns(insMes), tempo: estat(intervalos(ins.map(function (x) { return { a: x.data, b: x.integ }; }), 'a', 'b')) },
  };
}

/* ---------- informação incompleta ou divergente ---------- */
function brData(v) { return ehData(v) ? v.slice(8, 10) + '/' + v.slice(5, 7) + '/' + v.slice(0, 4) : ''; }
function erros(dados) {
  var ag = dados.agenda || [], rec = dados.distr || [], ins = dados.insumo || [], abertas = dados.abertas || {};
  var mapa = {}, ordem = [];
  function add(chave, base, tipo, cat, problema) {
    var e = mapa[chave];
    if (!e) { e = mapa[chave] = { nf: base.nf, planilhas: [], processo: base.processo, data: base.data, forn: base.forn, itens: base.itens, vol: base.vol, tipos: {}, cats: {}, problemas: [] }; ordem.push(chave); }
    if (e.planilhas.indexOf(base.aba) === -1) e.planilhas.push(base.aba);
    e.tipos[tipo] = 1; e.cats[cat] = 1;
    e.problemas.push(problema + ' (' + base.aba + ', linha ' + base.lin + ')');
  }
  var anos = {};
  rec.forEach(function (r) { if (ehData(r.rec)) { var a = r.rec.slice(0, 4); anos[a] = (anos[a] || 0) + 1; } });
  var anoBase = Object.keys(anos).sort(function (a, b) { return anos[b] - anos[a]; })[0];
  var vistos = {}, porNf = {}, corte = '';
  rec.forEach(function (r) {
    var base = { nf: String(r.nf == null ? 'sem NF' : r.nf), aba: 'Recebimento', lin: r.lin, processo: '', data: r.rec, forn: r.forn, itens: r.itens, vol: r.vol };
    var k = 'R' + (r.nf == null ? 'l' + r.lin : r.nf);
    if (ehData(r.rec) && r.rec > corte && r.rec.slice(0, 4) === anoBase) corte = r.rec;
    var falta = [['inspeção', r.insp], ['integração', r.integ], ['conferência', r.conf], ['armazenagem', r.arm]].filter(function (p) { return p[1] == null; }).map(function (p) { return p[0]; });
    if (falta.length) {
      var fin = /^FINAL/.test(norm(abertas[r.nf])) ? '; NFS ABERTAS marca como finalizada' : '';
      add(k, base, 'Incompleta', 'semData', 'Falta data de ' + falta.join(', ') + fin);
    }
    if (r.nf != null) {
      if (vistos[r.nf]) add(k, base, 'Divergência', 'repetida', 'Nota repetida (já está na linha ' + vistos[r.nf] + ')');
      else { vistos[r.nf] = r.lin; porNf[r.nf] = r; }
    }
    if (ehData(r.rec) && r.rec.slice(0, 4) !== anoBase) add(k, base, 'Divergência', 'ordem', 'Ano do recebimento diferente de ' + anoBase);
    else if (ehData(r.rec)) {
      if (ehData(r.insp) && r.insp < r.rec) add(k, base, 'Divergência', 'ordem', 'Inspeção antes do recebimento');
      if (ehData(r.fimDesc) && r.fimDesc < r.rec) add(k, base, 'Divergência', 'ordem', 'Fim da descarga antes do recebimento');
    }
    if (ehData(r.integ) && ehData(r.conf) && r.conf < r.integ) add(k, base, 'Divergência', 'ordem', 'Conferência antes da integração');
    if (r.ini != null && r.fim != null && r.fim < r.ini) add(k, base, 'Divergência', 'ordem', 'Hora final da descarga menor que a inicial');
    if (marcaDe(r.tipo) === 'sem') add(k, base, 'Incompleta', 'outros', 'Tipo de material sem a marca');
  });
  var grupos = {};
  ag.filter(function (a) { return norm(a.destino) === 'DISTRIBUIDORA'; }).forEach(function (a) {
    if (a.nfl.length) { var g = a.nfl.join('/'); (grupos[g] = grupos[g] || []).push(a); }
    else if (a.verde && ehData(a.data) && a.data <= corte && !/^OT/i.test(a.nfs)) {
      add('S' + a.lin, { nf: 'sem NF', aba: 'Agendamento', lin: a.lin, processo: a.proc, data: a.data, forn: a.forn, itens: a.itens || 0, vol: a.vol || 0 }, 'Incompleta', 'outros', 'Carga marcada como recebida sem NF ou OT');
    }
  });
  Object.keys(grupos).forEach(function (g) {
    var ls = grupos[g], p = ls[0], nfl = p.nfl, it = somar(ls, 'itens'), vol = somar(ls, 'vol');
    var achadas = nfl.filter(function (n) { return porNf[n]; });
    var k = nfl.length === 1 ? 'R' + nfl[0] : 'A' + g;
    var base = { nf: nfl.join(' / '), aba: 'Agendamento', lin: p.lin, processo: p.proc, data: p.data, forn: p.forn, itens: it, vol: vol };
    var noPeriodo = ehData(p.data) && p.data <= corte;
    if (achadas.length < nfl.length) {
      if (p.verde && noPeriodo) add(k, base, 'Divergência', 'agenda', 'Recebida na agenda, mas a nota ' + nfl.filter(function (n) { return !porNf[n]; }).join(', ') + ' não está no Recebimento');
      return;
    }
    var itR = 0, volR = 0, dtR = '';
    achadas.forEach(function (n) { itR += porNf[n].itens; volR += porNf[n].vol; if (ehData(porNf[n].rec) && (!dtR || porNf[n].rec < dtR)) dtR = porNf[n].rec; });
    if (it !== itR) add(k, base, 'Divergência', 'agenda', 'Itens: agenda ' + it + ' x recebimento ' + itR);
    if (vol !== volR) add(k, base, 'Divergência', 'agenda', 'Volumes: agenda ' + vol + ' x recebimento ' + volR);
    if (ehData(p.data) && dtR && Math.abs(dias(p.data, dtR)) > 1) add(k, base, 'Divergência', 'agenda', 'Data: agenda ' + brData(p.data) + ' x recebimento ' + brData(dtR));
  });
  var vi = {};
  ins.forEach(function (x) {
    var k = 'I' + x.nf + '|' + x.forn;
    var base = { nf: x.nf, aba: 'Insumo', lin: x.lin, processo: '', data: x.data, forn: x.forn, itens: x.itens, vol: x.vol };
    if (x.integ == null) add(k, base, 'Incompleta', 'insumo', 'Falta data de integração');
    if (ehData(x.integ) && x.integ < x.data) add(k, base, 'Divergência', 'ordem', 'Integração antes da entrada');
    if (vi[k]) add(k, base, 'Divergência', 'repetida', 'Nota repetida (já está na linha ' + vi[k] + ')'); else vi[k] = x.lin;
    if (x.itens < x.vol) add(k, base, 'Divergência', 'outros', 'Itens menor que volumes');
  });
  var lista = ordem.map(function (k) { return mapa[k]; }).sort(function (a, b) { return String(b.data || '').localeCompare(String(a.data || '')); });
  var cats = {};
  lista.forEach(function (e) { Object.keys(e.cats).forEach(function (c) { cats[c] = (cats[c] || 0) + 1; }); });
  return { lista: lista, itens: somar(lista, 'itens'), cats: cats,
    incompletas: lista.filter(function (e) { return e.tipos.Incompleta; }).length,
    divergentes: lista.filter(function (e) { return e.tipos['Divergência']; }).length,
    ambos: lista.filter(function (e) { return e.tipos.Incompleta && e.tipos['Divergência']; }).length };
}
function planilhaDeErros(res) {
  var cab = ['Nota ou OT', 'Planilha', 'Processo', 'Data', 'Fornecedor', 'Itens', 'Volumes', 'Status', 'O que corrigir'];
  return [cab].concat(res.lista.map(function (e) {
    return [e.nf, e.planilhas.join(' + '), e.processo, brData(e.data), e.forn, e.itens, e.vol,
      ['Incompleta', 'Divergência'].filter(function (t) { return e.tipos[t]; }).join(' e '), e.problemas.join('; ')];
  }));
}

/* =========================================================================
   TELA
   ========================================================================= */
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function fmt(n) { return Math.round(n || 0).toLocaleString('pt-BR'); }
function dec(n) { return n == null ? '–' : (Math.round(n * 10) / 10).toLocaleString('pt-BR'); }
function ddmm(iso) { return ehData(iso) ? iso.slice(8, 10) + '/' + iso.slice(5, 7) : ''; }
function mesCurto(pre) { return MESES[+pre.slice(5, 7) - 1].slice(0, 3) + '/' + pre.slice(2, 4); }
function pl(n, um, varios) { return fmt(n) + ' ' + (n === 1 ? um : varios); }
var COR = { miz: '--brand-miz', oly: '--brand-oly', ua: '--brand-ua', ins: '--rec-ins', sem: '--text-muted', acc: '--accent', cross: '--rec-cross' };
function cor(k) { return 'var(' + COR[k] + ')'; }

var TRUCK = 'data:image/png;base64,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';
var CSS = [
  '.rec{--rec-ins:#2FA84F;--rec-cross:#D9701E;display:flex;flex-direction:column;gap:12px;min-width:0;font-variant-numeric:tabular-nums}',
  '[data-tema="claro"] .rec{--rec-ins:#2E8B3E;--rec-cross:#C8600F}',
  '.rec .fontes{font-size:11.5px;color:var(--text-muted)}',
  '.rec .p{background:var(--bg-card);border:1px solid var(--border);border-radius:8px;padding:14px 16px;display:flex;flex-direction:column;gap:12px;min-width:0}',
  '.rec .t{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}.rec .t b{font-size:13px}.rec .t span{font-size:11.5px;color:var(--text-muted)}',
  '.rec .kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px}',
  '.rec .kpi{background:var(--bg-card);border:1px solid var(--border);border-radius:8px;padding:12px 14px;display:flex;flex-direction:column;gap:3px;min-width:0}',
  '.rec .kpi.warn{border-color:var(--amber)}.rec .kpi.ok{border-color:var(--olive)}.rec .kpi.warn .v{color:var(--amber)}.rec .kpi.ok .v{color:var(--olive)}',
  '.rec .kpi .l{font-size:11px;letter-spacing:.07em;text-transform:uppercase;color:var(--text-muted)}.rec .kpi .v{font-size:25px;font-weight:600}.rec .kpi .s{font-size:12px;color:var(--text-label)}',
  '.rec .duo{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:12px}',
  '.rec .fl{display:grid;grid-template-columns:170px minmax(0,1fr) 170px;gap:10px;align-items:center;font-size:12.5px}',
  '.rec .fl small{display:block;color:var(--text-muted);font-size:11px}.rec .fl .bar{height:16px;background:var(--bg-input);border-radius:4px;overflow:hidden}.rec .fl .bar i{display:block;height:100%}',
  '.rec .fl .vl{text-align:right;font-weight:600}.rec .fl .vl small{display:inline;font-weight:400}',
  '.rec table{width:100%;border-collapse:collapse;font-size:12.5px}.rec th{font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--text-muted);text-align:left;padding:7px 10px;border-bottom:1px solid var(--border)}',
  '.rec td{padding:8px 10px;border-bottom:1px solid var(--border)}.rec th.n,.rec td.n{text-align:right}.rec tr.tot td{font-weight:700}',
  '.rec .nota{font-size:11.5px;color:var(--text-muted);margin:0}',
  '.rec .dias{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:6px}',
  '.rec .dia{background:var(--bg-input);border:1px solid var(--border);border-radius:6px;padding:8px;display:flex;flex-direction:column;gap:3px;font-size:11px;color:var(--text-muted);min-width:0}',
  '.rec .dia b{font-size:13px;color:var(--text)}.rec .dia .big{font-size:18px;font-weight:600;color:var(--text)}.rec .dia.hoje{border-color:var(--accent)}.rec .dia.atraso{border-color:var(--red)}',
  '.rec .trucks{display:flex;flex-direction:column;gap:6px;margin-top:auto;padding-top:6px}.rec .fila{display:flex;justify-content:center;gap:8px}',
  '.rec .qt{display:flex;flex-direction:column;align-items:center;gap:2px}.rec .qt em{font-style:normal;font-size:14px;font-weight:700;line-height:1.2}',
  '.rec .tk{display:block;width:30px;height:16.4px;background:currentColor;-webkit-mask:url(' + TRUCK + ') center/contain no-repeat;mask:url(' + TRUCK + ') center/contain no-repeat}',
  '.rec .leg{display:flex;gap:12px;flex-wrap:wrap;font-size:11px;color:var(--text-label)}.rec .leg i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:5px;vertical-align:-1px}',
  '.rec .cols{display:flex;align-items:flex-end;gap:8px;height:150px;padding-top:8px;border-bottom:1px solid var(--border)}',
  '.rec .col{flex:1;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;gap:4px;height:100%;min-width:0;cursor:pointer;border-radius:4px}',
  '.rec .col:hover,.rec .col.on{background:var(--bg-input)}.rec .col:focus-visible{outline:2px solid var(--accent)}.rec .col svg{display:block;flex:none;width:100%;max-width:32px}',
  '.rec .col em{font-style:normal;font-size:10.5px;color:var(--text-label);white-space:nowrap}.rec .meses{display:flex;gap:8px}.rec .meses span{flex:1;text-align:center;font-size:10.5px;color:var(--text-muted)}',
  // card estreito: o número de itens fica em pé para não encavalar
  '.rec .grafico{container-type:inline-size}@container (max-width:780px){.rec .cols{height:190px;gap:4px}.rec .meses{gap:4px}.rec .col em{writing-mode:vertical-rl;transform:rotate(180deg);font-size:10px}}',
  '.rec .mixwrap{position:relative;display:flex;flex-direction:column;min-width:0}.rec .mixwrap>.p{flex:1}.rec .mixwrap>.p>*{flex:none}',
  '.rec .mixwrap.aberto>.p{position:absolute;top:0;left:0;right:0;min-height:100%;z-index:30;border-color:var(--accent);box-shadow:0 18px 40px rgba(0,0,0,.45)}',
  '.rec .mes{display:flex;align-items:center;gap:6px;font-size:11px;color:var(--text-muted)}.rec .mes select{font:600 12px inherit;background:var(--bg-input);color:var(--text);border:1px solid var(--border);border-radius:6px;padding:4px 8px;cursor:pointer}',
  '.rec .orig{display:inline-flex;align-items:center;gap:8px}.rec .tag{display:inline-block;font-size:11px;font-weight:600;padding:1px 10px;border-radius:99px;color:var(--bg-card);white-space:nowrap}',
  '.rec .abre{flex:none;width:22px;height:22px;display:inline-flex;align-items:center;justify-content:center;background:var(--bg-input);color:var(--text);border:1px solid var(--border);border-radius:5px;font-size:12px;line-height:1;padding:0;cursor:pointer}',
  '.rec .abre.vazio{background:none;border-color:transparent;cursor:default}.rec .abre[aria-expanded="true"]{background:var(--accent);border-color:var(--accent);color:#fff;transform:rotate(180deg)}',
  '.rec tr.n1 td,.rec tr.n2 td{font-size:12px;padding-top:5px;padding-bottom:5px;background:var(--bg-input)}.rec tr.n1 td:first-child{padding-left:30px}.rec tr.n2 td{color:var(--text-label)}.rec tr.n2 td:first-child{padding-left:72px}',
  '.rec .corr{border-color:var(--red)}.rec .corr .topo{display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap}',
  '.rec .corr .l{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--red);font-weight:600}.rec .corr .v{font-size:28px;font-weight:600}.rec .corr .s{font-size:12px;color:var(--text-label)}',
  '.rec .mot{display:flex;gap:8px;flex-wrap:wrap}.rec .mot span{font-size:12px;background:var(--bg-input);border:1px solid var(--border);border-radius:5px;padding:4px 10px;color:var(--text-label)}.rec .mot b{color:var(--text)}',
  '.rec .rec-btn{font:600 13px inherit;background:var(--accent);color:#fff;border:0;border-radius:6px;padding:10px 18px;cursor:pointer}',
  '.rec-tip{position:fixed;z-index:1000;background:var(--bg-input);color:var(--text);border:1px solid var(--border);border-radius:8px;padding:10px 12px;box-shadow:0 8px 24px rgba(0,0,0,.35);font-size:11.5px;max-width:calc(100vw - 16px);pointer-events:none;--rec-cross:#D9701E}',
  '[data-tema="claro"] .rec-tip{--rec-cross:#C8600F}.rec-tip[hidden]{display:none}.rec-tip .th{font-weight:600;font-size:13px;margin-bottom:8px}.rec-tip .corpo{display:flex;align-items:center;gap:14px}',
  '.rec-tip svg{display:block;flex:none}.rec-tip svg text{fill:var(--text);text-anchor:middle}.rec-tip .legs{display:flex;flex-direction:column;gap:10px}.rec-tip .item{display:flex;flex-direction:column;gap:1px;white-space:nowrap}',
  '.rec-tip .item i{display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:5px}.rec-tip .item b{font-size:16px}.rec-tip .item span{color:var(--text-label)}',
  '@media (max-width:900px){.rec .duo{grid-template-columns:minmax(0,1fr)}.rec .dias{grid-template-columns:repeat(4,minmax(0,1fr))}}',
  '@media (max-width:560px){.rec .dias{grid-template-columns:repeat(2,minmax(0,1fr))}.rec .fl{grid-template-columns:minmax(0,1fr) auto}.rec .fl .bar{display:none}.rec .mixwrap>.p{padding-left:8px;padding-right:8px}.rec .mix th{font-size:9.5px;letter-spacing:0}.rec .mix td,.rec .mix th{padding-left:4px;padding-right:4px}.rec .mix tr.n1 td:first-child{padding-left:14px}.rec .mix tr.n2 td:first-child{padding-left:30px}.rec .mix .tag{padding:1px 7px}}',
].join('\n');

function htmlKpi(cls, l, v, s) { return '<div class="kpi ' + cls + '"><span class="l">' + esc(l) + '</span><span class="v">' + v + '</span><span class="s">' + esc(s) + '</span></div>'; }
function htmlFunil(m) {
  var e = m.etapas, p = m.pendente;
  var aberto = [p.itens, e.descarregada.it, e.liberada.it, e.integrada.it, e.conferida.it];
  var max = Math.max.apply(null, aberto.concat([1]));
  var L = [['1 Agendada', 'sem recebimento', p.itens, pl(p.nfs, 'NF', 'NFs'), 'var(--accent)'],
    ['2 Descarregada', 'sem liberação p/ inspeção', e.descarregada.it, pl(e.descarregada.nf, 'nota', 'notas'), 'var(--amber)'],
    ['3 Liberada p/ inspeção', 'aguardando integração', e.liberada.it, pl(e.liberada.nf, 'nota', 'notas'), 'var(--red)'],
    ['4 Integrada', 'aguardando conferência', e.integrada.it, pl(e.integrada.nf, 'nota', 'notas'), 'var(--accent)'],
    ['5 Conferida', 'aguardando armazenagem', e.conferida.it, pl(e.conferida.nf, 'nota', 'notas'), 'var(--accent)']];
  return L.map(function (l) {
    return '<div class="fl"><div>' + l[0] + '<small>' + l[1] + '</small></div><div class="bar"><i style="width:' + (l[2] / max * 100).toFixed(1) + '%;background:' + l[4] + '"></i></div><div class="vl">' + fmt(l[2]) + ' <small>itens · ' + l[3] + '</small></div></div>';
  }).join('') + '<div class="fl"><div>6 Armazenada<small>concluídas</small></div><div class="bar"><i style="width:100%;background:var(--olive)"></i></div><div class="vl">' + fmt(e.armazenada.it) + ' <small>itens · ' + pl(e.armazenada.nf, 'nota', 'notas') + '</small></div></div>';
}
function htmlTrucks(marcas) {
  var q = ['miz', 'oly', 'ua', 'ins', 'sem'].filter(function (k) { return marcas[k]; });
  if (!q.length) return '';
  var filas = q.length <= 3 ? [q] : [q.filter(function (k) { return k !== 'ins' && k !== 'sem'; }), q.filter(function (k) { return k === 'ins' || k === 'sem'; })];
  return '<div class="trucks">' + filas.filter(function (f) { return f.length; }).map(function (f) {
    return '<div class="fila">' + f.map(function (k) { return '<span class="qt" style="color:' + cor(k) + '"><i class="tk"></i><em>' + marcas[k] + '</em></span>'; }).join('') + '</div>';
  }).join('') + '</div>';
}
function htmlDias(m) {
  var SEM = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  return m.agendaDias.map(function (d) {
    var t = d.tipo === 'atraso' ? 'Atrasados' : d.tipo === 'semdata' ? 'Sem data' : (d.tipo === 'hoje' ? 'Hoje' : SEM[semanaDe(d.data)]) + ' · ' + ddmm(d.data);
    var r = d.r;
    var corpo = r.linhas
      ? '<span class="big">' + fmt(r.itens) + '</span><span>itens</span><span>' + pl(r.nfs, 'NF', 'NFs') + ' · ' + fmt(r.vol) + ' vol</span>' + (r.semNf ? '<span>' + pl(r.semNf, 'linha', 'linhas') + ' sem NF</span>' : '') + htmlTrucks(r.marcas)
      : '<span class="big">0</span><span>itens</span><span>sem agenda</span>';
    return '<div class="dia' + (d.tipo === 'atraso' ? ' atraso' : d.tipo === 'hoje' ? ' hoje' : '') + '"><b>' + t + '</b>' + corpo + '</div>';
  }).join('');
}
function htmlColunas(m) {
  var max = Math.max.apply(null, m.meses.map(function (x) { return x.distr.it + x.cross.it; }).concat([1]));
  return m.meses.map(function (x, i) {
    var tot = x.distr.it + x.cross.it, h = Math.max(tot ? 2 : 0, Math.round(tot / max * 118)), hc = tot ? Math.round(x.cross.it / tot * h) : 0;
    var parcial = x.mes === m.mesRef;
    return '<div class="col" tabindex="0" data-m="' + i + '" aria-label="' + x.nome + ': ' + fmt(tot) + ' itens"><em>' + fmt(tot) + '</em><svg height="' + h + '" viewBox="0 0 32 ' + h + '" preserveAspectRatio="none"' + (parcial ? ' style="opacity:.6"' : '') + '><g shape-rendering="crispEdges">' +
      (hc ? '<rect x="0" y="0" width="32" height="' + hc + '" style="fill:var(--rec-cross)"/>' : '') + '<rect x="0" y="' + hc + '" width="32" height="' + (h - hc) + '" style="fill:var(--accent)"/></g>' +
      '<path d="M0 0H5 A5 5 0 0 0 0 5Z M32 0H27 A5 5 0 0 1 32 5Z" style="fill:var(--bg-card)"/></svg></div>';
  }).join('');
}
function htmlTela(m, e, fontes) {
  var p = m.pendente, rm = m.recMes, ref = mesCurto(m.mesRef), c = m.etapas.conferida, ins = m.insumos;
  var opcoes = '<option value="">Ano todo</option>' + m.mesesTodos.map(function (x, i) { return (x.distr.nf || x.cross.n || x.ins.nf) ? '<option value="' + i + '">' + x.nome + '</option>' : ''; }).join('');
  var cat = function (k, t) { return '<span>' + t + ' <b>' + fmt(e.cats[k] || 0) + '</b></span>'; };
  return '<div class="fontes">' + fontes + '</div>' +
    '<div class="kpis">' +
    htmlKpi('warn', 'Agendado, não recebido', fmt(p.itens) + ' itens', pl(p.cargas, 'carga', 'cargas') + ' · ' + pl(p.nfs, 'NF', 'NFs') + (p.de ? ' · de ' + ddmm(p.de) + ' a ' + ddmm(p.ate) : '')) +
    htmlKpi('', 'Recebido em ' + ref, fmt(rm.it) + ' itens', pl(rm.nf, 'nota', 'notas') + ' · ' + fmt(rm.vol) + ' vol') +
    htmlKpi('', 'Conferência → armazenagem', fmt(c.it) + ' itens', pl(c.nf, 'nota parada', 'notas paradas')) +
    htmlKpi('ok', 'Tempo médio total', dec(m.tempoTotal.media) + ' d', 'descarga → armazenada') +
    htmlKpi('', 'Reprovas ' + m.ano, pl(m.reprovas, 'nota', 'notas'), pl(m.recusas, 'recusa total', 'recusas totais')) +
    '</div>' +
    '<div class="duo"><div class="p"><div class="t"><b>Total por etapa</b><span>itens parados em cada etapa · notas</span></div>' + htmlFunil(m) + '</div>' +
    '<div class="p"><div class="t"><b>Tempo em cada etapa</b><span>dias corridos</span></div><table><thead><tr><th>Etapa</th><th class="n">Média</th><th class="n">Mediana</th><th class="n">P90</th></tr></thead><tbody>' +
    m.tempos.map(function (t) { return '<tr><td>' + t[0] + '</td><td class="n">' + dec(t[1].media) + '</td><td class="n">' + dec(t[1].mediana) + '</td><td class="n">' + dec(t[1].p90) + '</td></tr>'; }).join('') +
    '</tbody></table></div></div>' +
    '<div class="p"><div class="t"><b>Agenda dos próximos 7 dias</b><span>cor = marca · número = cargas</span></div><div class="dias">' + htmlDias(m) + '</div>' +
    '<div class="leg">' + [['miz', 'Mizuno'], ['oly', 'Olympikus'], ['ua', 'Under Armour'], ['ins', 'Insumos'], ['sem', 'Sem marca definida']].map(function (x) { return '<span><i style="background:' + cor(x[0]) + '"></i>' + x[1] + '</span>'; }).join('') + '</div></div>' +
    '<div class="duo"><div class="p grafico"><div class="t"><b>Recebido por mês</b><span>itens no topo de cada coluna</span></div><div class="cols">' + htmlColunas(m) + '</div>' +
    '<div class="meses">' + m.meses.map(function (x) { return '<span>' + x.nome.slice(0, 3) + (x.mes === m.mesRef ? '*' : '') + '</span>'; }).join('') + '</div>' +
    '<div class="leg"><span><i style="background:var(--accent)"></i>Recebimento DISTR</span><span><i style="background:var(--rec-cross)"></i>Cross docking</span></div>' +
    '<p class="nota">*Mês em andamento: Recebimento lançado até ' + ddmm(m.ultimoRec) + '.</p></div>' +
    '<div class="mixwrap"><div class="p mix"><div class="t"><b class="mix-titulo"></b><label class="mes">Mês <select class="mix-mes">' + opcoes + '</select></label></div>' +
    '<table><thead><tr><th>Origem</th><th class="n">Itens</th><th class="n">Notas / cargas</th></tr></thead><tbody class="mix-corpo"></tbody></table></div></div></div>' +
    '<div class="p"><div class="t"><b>Insumos</b><span>itens · notas</span></div><div class="kpis">' +
    htmlKpi(ins.aguardando ? 'warn' : '', 'Aguardando integração', pl(ins.aguardando, 'nota', 'notas'), 'de ' + fmt(ins.lancamentos) + ' lançamentos') +
    htmlKpi('', 'Recebido em ' + ref, fmt(ins.mes.it) + ' itens', pl(ins.mes.nf, 'nota', 'notas')) +
    htmlKpi('', 'Tempo até integrar', dec(ins.tempo.media) + ' d', 'média · mediana ' + dec(ins.tempo.mediana) + ' d') + '</div></div>' +
    '<div class="p corr"><div class="topo"><div><div class="l">Informação incompleta ou com divergência, corrigir na base</div><div class="v">' + fmt(e.itens) + ' itens</div>' +
    '<div class="s">' + pl(e.lista.length, 'nota ou OT', 'notas ou OTs') + ' · ' + fmt(e.incompletas) + ' com informação faltando · ' + fmt(e.divergentes) + ' com divergência (' + fmt(e.ambos) + ' nos dois casos)</div></div>' +
    '<button type="button" class="rec-btn baixar">Baixar Excel</button></div>' +
    '<div class="mot">' + cat('semData', 'Recebimento sem data em alguma etapa') + cat('insumo', 'Insumo sem data de integração') + cat('agenda', 'Agenda diferente do recebimento') + cat('ordem', 'Datas ou horas fora de ordem') + cat('repetida', 'Nota repetida') + cat('outros', 'Outros: sem NF, sem marca, itens menor que volumes') + '</div>' +
    '<div class="s">Um traço "-" na planilha significa que a etapa não se aplica e não conta como erro.</div></div>';
}

/* ---------- Mix: card que cresce sobre o que está abaixo ---------- */
function ligarMix(raiz, m) {
  var wrap = raiz.querySelector('.mixwrap'), corpo = wrap.querySelector('.mix-corpo'), sel = wrap.querySelector('.mix-mes'), titulo = wrap.querySelector('.mix-titulo');
  var abertos = {};
  function linha(o) {
    var abre = o.chave ? '<button type="button" class="abre" data-k="' + o.chave + '" aria-expanded="' + (!!abertos[o.chave]) + '" aria-label="Detalhar ' + esc(o.nome) + '">▾</button>' : (o.cls === 'n2' ? '' : '<span class="abre vazio"></span>');
    var nome = o.cor ? '<span class="tag" style="background:' + cor(o.cor) + '">' + esc(o.nome) + '</span>' : esc(o.nome);
    return '<tr class="' + (o.cls || '') + '"><td><span class="orig">' + abre + nome + '</span></td><td class="n">' + fmt(o.it) + '</td><td class="n">' + fmt(o.q) + '</td></tr>';
  }
  function desenha() {
    var x = sel.value === '' ? m.total : m.mesesTodos[+sel.value];
    titulo.textContent = x === m.total ? 'Mix de ' + m.ano : 'Mix de ' + x.nome + '/' + m.ano.slice(2);
    var h = linha({ nome: 'Recebimento DISTR', cor: 'acc', it: x.distr.it, q: x.distr.nf, chave: 'distr' });
    if (abertos.distr) MARCAS.forEach(function (k) {
      var d = x.distr.marcas[k[0]];
      if (!d.nf && k[0] === 'sem') return;
      h += linha({ cls: 'n1', nome: k[1], cor: k[0], it: d.it, q: d.nf, chave: d.nf ? k[0] : null });
      if (abertos[k[0]]) Object.keys(d.fam).sort(function (a, b) { return d.fam[b][0] - d.fam[a][0]; }).forEach(function (f) {
        h += linha({ cls: 'n2', nome: 'Família ' + f + ' · ' + (m.familias[f] || ''), it: d.fam[f][0], q: d.fam[f][1] });
      });
    });
    h += linha({ nome: 'Cross docking', cor: 'cross', it: x.cross.it, q: x.cross.n, chave: 'cross' });
    if (abertos.cross) {
      h += linha({ cls: 'n1', nome: 'Marca não informada no Agendamento', it: x.cross.it, q: x.cross.n });
      if (x.cross.semit) h += '<tr class="n1"><td colspan="3">' + pl(x.cross.semit, 'carga sem itens informados', 'cargas sem itens informados') + '</td></tr>';
    }
    h += linha({ nome: 'Insumos', cor: 'ins', it: x.ins.it, q: x.ins.nf });
    h += linha({ cls: 'tot', nome: 'Total recebido', it: x.distr.it + x.cross.it + x.ins.it, q: x.distr.nf + x.cross.n + x.ins.nf });
    corpo.innerHTML = h;
  }
  function ajusta() {
    var algum = Object.keys(abertos).some(function (k) { return abertos[k]; });
    if (algum && !wrap.classList.contains('aberto')) { wrap.style.height = wrap.offsetHeight + 'px'; wrap.classList.add('aberto'); }
    if (!algum) { wrap.classList.remove('aberto'); wrap.style.height = ''; }
  }
  function recolhe() { abertos = {}; ajusta(); desenha(); }
  corpo.addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-k]');
    if (!b) return;
    ev.stopPropagation();
    var k = b.getAttribute('data-k');
    abertos[k] = !abertos[k];
    if (k === 'distr' && !abertos.distr) MARCAS.forEach(function (x) { abertos[x[0]] = false; });
    ajusta(); desenha();
    var f = corpo.querySelector('[data-k="' + k + '"]'); if (f) f.focus({ preventScroll: true });
  });
  sel.addEventListener('change', desenha);
  desenha();
  return { recolhe: recolhe, aberto: function () { return wrap.classList.contains('aberto'); }, cartao: wrap.firstChild };
}

/* ---------- tooltip em rosca ---------- */
function htmlRosca(x, ano) {
  var total = x.distr.it + x.cross.it, r = 51, C = 2 * Math.PI * r, ini = 0;
  var seg = [['acc', 'Recebimento DISTR', x.distr.it, pl(x.distr.nf, 'nota', 'notas')], ['cross', 'Cross docking', x.cross.it, pl(x.cross.n, 'carga', 'cargas')]];
  var arcos = seg.map(function (s) {
    var f = total ? s[2] / total : 0, a = f > 0 ? '<circle cx="62" cy="62" r="' + r + '" fill="none" stroke-width="18" stroke-dasharray="' + Math.max(f * C - 2, 0.5) + ' ' + C + '" stroke-dashoffset="' + (-ini * C) + '" transform="rotate(-90 62 62)" style="stroke:' + cor(s[0]) + '"/>' : '';
    ini += f; return a;
  }).join('');
  var legs = seg.map(function (s) {
    var pc = (total ? s[2] / total * 100 : 0).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    return '<div class="item"><span><i style="background:' + cor(s[0]) + '"></i>' + s[1] + '</span><b>' + pc + '%</b><span>' + fmt(s[2]) + ' itens · ' + s[3] + '</span></div>';
  }).join('');
  return '<div class="th">' + x.nome + '/' + ano.slice(2) + '</div><div class="corpo"><svg width="124" height="124" viewBox="0 0 124 124">' + arcos + '<text x="62" y="62" font-size="14" font-weight="700">' + fmt(total) + '</text><text x="62" y="77" font-size="10">itens</text></svg><div class="legs">' + legs + '</div></div>';
}
var tip = null, mix = null, ouvindo = false;
function fechaTip() { if (!tip) return; tip.hidden = true; var on = document.querySelector('.rec .col.on'); if (on) on.classList.remove('on'); }
function ligarColunas(raiz, m) {
  if (!tip) { tip = document.createElement('div'); tip.className = 'rec-tip'; tip.setAttribute('role', 'tooltip'); tip.hidden = true; document.body.appendChild(tip); }
  [].forEach.call(raiz.querySelectorAll('.col[data-m]'), function (col) {
    var abre = function () {
      fechaTip(); col.classList.add('on'); tip.innerHTML = htmlRosca(m.meses[+col.getAttribute('data-m')], m.ano); tip.hidden = false;
      var r = col.getBoundingClientRect(), w = tip.offsetWidth, a = tip.offsetHeight, W = document.documentElement.clientWidth, H = window.innerHeight;
      var x = r.right + 8, y = r.top + r.height / 2 - a / 2;
      if (x + w > W - 8) x = r.left - w - 8;
      if (x < 8) { x = Math.max(8, (W - w) / 2); y = r.top - a - 8; if (y < 8) y = r.bottom + 8; }
      tip.style.left = x + 'px'; tip.style.top = Math.max(8, Math.min(y, H - a - 8)) + 'px';
    };
    col.addEventListener('pointerenter', abre);
    col.addEventListener('pointerleave', function (ev) { if (ev.pointerType === 'mouse') fechaTip(); });
    col.addEventListener('focus', abre);
    col.addEventListener('blur', fechaTip);
    col.addEventListener('click', abre);
  });
  if (ouvindo) return;
  ouvindo = true;
  document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') { fechaTip(); if (mix && mix.aberto()) mix.recolhe(); } });
  document.addEventListener('click', function (ev) { if (mix && mix.aberto() && ev.target.isConnected && !mix.cartao.contains(ev.target)) mix.recolhe(); });
  document.addEventListener('pointerdown', function (ev) { if (!ev.target.closest || !ev.target.closest('.rec .col')) fechaTip(); });
  window.addEventListener('scroll', fechaTip, { passive: true });
}

/* ---------- carga ---------- */
var estado = { raiz: null, snapshot: null, rodando: false };
function hojeLocal() { var d = new Date(); return isoDe(d.getFullYear(), d.getMonth() + 1, d.getDate()); }
function quando(iso) { var d = new Date(iso); return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) + ' ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }); }
function injetarCss() {
  if (document.getElementById('recCss')) return;
  var s = document.createElement('style'); s.id = 'recCss'; s.textContent = CSS; document.head.appendChild(s);
}
async function carregar(sb) {
  var chaves = Object.keys(PAGINAS);
  var res = await Promise.all(chaves.map(function (k) { return sb.from('dashboard_snapshots').select('payload, gerado_em').eq('pagina', PAGINAS[k]).order('gerado_em', { ascending: false }).limit(1); }));
  var o = {};
  res.forEach(function (r, i) { if (r.error) throw r.error; o[chaves[i]] = (r.data && r.data[0]) || null; });
  return o;
}
function desenharTela(snaps) {
  var raiz = estado.raiz;
  var faltam = Object.keys(PAGINAS).filter(function (k) { return !snaps[k]; });
  estado.snapshot = Object.keys(PAGINAS).map(function (k) { return snaps[k] && snaps[k].gerado_em; }).filter(Boolean).sort().pop() || null;
  if (faltam.length === 3) {
    raiz.innerHTML = '<div class="loading-msg">Nenhuma planilha enviada ainda. Envie Agendamento, Recebimento Distribuidora e Insumo em Admin › Abastecimento › Recebimento.</div>';
    return;
  }
  var dados = { agenda: snaps.agenda ? snaps.agenda.payload.linhas : [], distr: snaps.distr ? snaps.distr.payload.linhas : [], abertas: snaps.distr ? snaps.distr.payload.abertas : {}, insumo: snaps.insumo ? snaps.insumo.payload.linhas : [] };
  var m = montar(dados, hojeLocal()), e = erros(dados);
  var fontes = Object.keys(PAGINAS).map(function (k) { return NOMES_ARQ[k] + ': ' + (snaps[k] ? 'enviada ' + quando(snaps[k].gerado_em) : '<b>não enviada</b>'); }).join(' · ');
  raiz.innerHTML = '<div class="rec">' + htmlTela(m, e, fontes) + '</div>';
  mix = ligarMix(raiz, m);
  ligarColunas(raiz, m);
  raiz.querySelector('.baixar').addEventListener('click', function () {
    if (!global.XLSX) { alert('Biblioteca de planilhas não carregou. Recarregue a página.'); return; }
    var ws = global.XLSX.utils.aoa_to_sheet(planilhaDeErros(e));
    ws['!cols'] = [22, 24, 18, 12, 40, 10, 10, 22, 110].map(function (w) { return { wch: w }; });
    ws['!autofilter'] = { ref: ws['!ref'] };
    var wb = global.XLSX.utils.book_new();
    global.XLSX.utils.book_append_sheet(wb, ws, 'Corrigir na base');
    global.XLSX.writeFile(wb, 'recebimento-corrigir-na-base.xlsx');
  });
}
async function iniciar(idRaiz, sb) {
  estado.raiz = document.getElementById(idRaiz);
  injetarCss();
  if (estado.rodando) return;
  estado.rodando = true;
  try {
    desenharTela(await carregar(sb));
    if (global.atualizarSubtituloSecao) global.atualizarSubtituloSecao('recebimento');
  } catch (e) {
    console.error(e);
    estado.raiz.innerHTML = '<div class="loading-msg">Erro ao carregar o Recebimento: ' + esc(e.message || e) + '</div>';
  } finally { estado.rodando = false; }
}

/* ---------- Admin ---------- */
var adminLigado = false;
var CAMPOS = { agenda: 'Agenda', distr: 'Distr', insumo: 'Insumo' };
// arquivos = { agenda?: File, distr?: File, insumo?: File } — um campo por planilha
async function processar(sb, arquivos, avisar) {
  if (!global.XLSX) throw new Error('Biblioteca de planilhas (XLSX) não carregou. Recarregue a página.');
  var lidos = [], chaves = Object.keys(CAMPOS).filter(function (k) { return arquivos[k]; });
  for (var i = 0; i < chaves.length; i++) {
    var arq = arquivos[chaves[i]];
    avisar('Lendo ' + arq.name + '…');
    var r = lerPlanilha(global.XLSX, await arq.arrayBuffer());
    if (r.tipo !== chaves[i]) throw new Error(arq.name + ' é a planilha de ' + NOMES_ARQ[r.tipo] + ', mas está no campo de ' + NOMES_ARQ[chaves[i]] + '.');
    if (!r.payload.linhas.length) throw new Error(arq.name + ': nenhuma linha reconhecida.');
    r.payload.arquivo = arq.name;
    avisar(NOMES_ARQ[r.tipo] + ': ' + fmt(r.payload.linhas.length) + ' linhas' + (r.tipo === 'agenda' ? ' · ' + fmt(r.payload.linhas.filter(function (l) { return l.verde; }).length) + ' recebidas (verde)' : ''));
    lidos.push(r);
  }
  for (var j = 0; j < lidos.length; j++) {
    var g = await sb.from('dashboard_snapshots').insert({ pagina: PAGINAS[lidos[j].tipo], payload: lidos[j].payload });
    if (g.error) throw g.error;
    avisar(NOMES_ARQ[lidos[j].tipo] + ' gravada.');
  }
}
function ligarAdmin(sb) {
  var $ = function (id) { return document.getElementById(id); };
  if (adminLigado || !$('inputRecebAgenda')) return;
  adminLigado = true;
  var arqs = {};
  var estadoBotao = function () {
    $('btnProcessarReceb').disabled = !Object.keys(CAMPOS).some(function (k) { return arqs[k]; });
    Object.keys(CAMPOS).forEach(function (k) {
      var t = $('dropzoneReceb' + CAMPOS[k] + 'Texto');
      if (arqs[k]) t.textContent = '✓ ' + arqs[k].name;
      else t.innerHTML = 'Clique para selecionar o .xlsx de <strong>' + NOMES_ARQ[k] + '</strong>';
    });
  };
  Object.keys(CAMPOS).forEach(function (k) {
    var input = $('inputReceb' + CAMPOS[k]);
    $('dropzoneReceb' + CAMPOS[k]).addEventListener('click', function (e) { if (e.target !== input) input.click(); });
    input.addEventListener('change', function (e) { arqs[k] = (e.target.files && e.target.files[0]) || null; estadoBotao(); });
  });
  $('btnProcessarReceb').addEventListener('click', async function () {
    var log = $('logReceb'), ok = $('okReceb');
    ok.style.display = 'none'; log.textContent = '';
    var escrever = function (t) { log.textContent += t + '\n'; log.scrollTop = log.scrollHeight; };
    $('btnProcessarReceb').disabled = true;
    try {
      await processar(sb, arqs, escrever);
      ok.textContent = '✔ Planilhas gravadas. A aba Recebimento já usa esses dados.';
      ok.style.display = '';
      Object.keys(CAMPOS).forEach(function (k) { arqs[k] = null; $('inputReceb' + CAMPOS[k]).value = ''; });
      estadoBotao();
      if (estado.raiz) iniciar(estado.raiz.id, sb);
    } catch (e) {
      escrever('ERRO: ' + (e && e.message ? e.message : String(e))); console.error(e);
      $('btnProcessarReceb').disabled = false;
    }
  });
  estadoBotao();
}

var api = {
  iniciar: iniciar, ligarAdmin: ligarAdmin, dataSnapshot: function () { return estado.snapshot; }, aoSairDaTela: function () { fechaTip(); if (mix && mix.aberto()) mix.recolhe(); },
  dataCel: dataCel, numCel: numCel, nfsDe: nfsDe, marcaDe: marcaDe, lerAgenda: lerAgenda, lerDistr: lerDistr, lerInsumo: lerInsumo, lerAbertas: lerAbertas,
  lerPlanilha: lerPlanilha, montar: montar, erros: erros, planilhaDeErros: planilhaDeErros, etapaDe: etapaDe,
};
global.Recebimento = api;
if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
