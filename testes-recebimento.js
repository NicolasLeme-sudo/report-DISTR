/* ============================================================================
   TESTES — recebimento.js (rode com: node testes-recebimento.js)
   ============================================================================ */
const R = require('./recebimento.js');
let falhas = 0;
function ok(c, n) { console.log((c ? '  ok  ' : '  XX  ') + n); if (!c) falhas++; }
function eq(a, b, n) { const x = JSON.stringify(a) === JSON.stringify(b); if (!x) console.log('        esperado ' + JSON.stringify(b) + ', veio ' + JSON.stringify(a)); ok(x, n); }
function secao(t) { console.log('\n=== ' + t + ' ==='); }

secao('célula');
eq(R.dataCel(46279), '2026-09-14', 'serial do Excel vira data');
eq(R.dataCel('14/09/2026'), '2026-09-14', 'dd/mm/aaaa vira ISO');
eq([R.dataCel('-'), R.dataCel(''), R.dataCel(null)], ['-', null, null], 'traço = não se aplica; vazio = incompleto');
eq([R.numCel('-'), R.numCel(12.4)], [null, 12], 'item "-" fica sem número');
eq(R.nfsDe('234093/ 234094'), [234093, 234094], 'célula com duas notas');
eq(R.nfsDe('OT 829324'), [], 'OT não é nota');

secao('marca');
eq([R.marcaDe('MZ 157/26'), R.marcaDe('TO 040/26'), R.marcaDe('UA 020/26'), R.marcaDe('Vestuario U.A.')], ['miz', 'oly', 'ua', 'ua'], 'pelo processo ou material');
eq([R.marcaDe('Vestuário'), R.marcaDe('VESTUARIO')], ['sem', 'sem'], '"vestuário" sozinho não é Under Armour');
eq(R.marcaDe('Vestuário', 'MIZUNO CORPORATION JAPAN'), 'miz', 'sem marca no material, usa o fornecedor');

secao('planilhas');
const cabA = ['Data de agendamento', 'Processo', 'Itens', 'Volume', 'NFS/ OT', 'Fornecedor', 'Transportadora', 'Material', 'Destino'];
const agenda = R.lerAgenda([cabA,
  [46344, 'MZ 1/26', 100, 10, 111, 'Mizuno', 'T', 'Calcado Miz', 'Distribuidora'],     // 18/11 recebida
  [46349, 'UA 2/26', 200, 20, 222, 'UA', 'T', 'Meia U.A.', 'Distribuidora'],           // 23/11 atrasada
  [46349, 'UA 2/26', 50, 5, 223, 'UA', 'T', 'Meia U.A.', 'Distribuidora'],             // mesma carga
  ['-', 'TO 3/26', 70, 7, null, '', 'T', 'Meias', 'Distribuidora'],                    // sem data
  [46344, 'Cross Docking', 1000, 90, 'OT 1', 'Vulcabras - CE', 'T', '-', 'DTC'],
  [46344, 'Transferencia', '-', 40, 'OT 2', 'Vulcabras - CE', 'T', '-', 'DTC'],
], { 1: true, 5: true, 6: true });
const cabR = ['Data de Recebimento', 'Fim descarregamento', 'Inicio', 'Fim', 'Nfe', 'Itens', 'Volumes', 'Fornecedor', 'Familia ', 'Tipo de material ', 'Data liberada p/ inspeção', 'Hora', 'Data liberada para integração', 'Hora', 'Data Finalizado Conferência', 'DATA Finalizado Armazenagem', 'Recusada total ', 'Reprova da qualidade '];
const distr = R.lerDistr([cabR,
  [46344, 46344, 0.4, 0.5, 111, 100, 10, 'Mizuno', 102, 'Calcado Miz', 46344, '', 46345, '', 46346, 46348, '-', '-'],
  [46344, 46344, 0.5, 0.4, 333, 40, 4, 'Hoahi', 68, 'Meia Oly', 46344, '', null, '', null, null, '-', 46345],
]);
const insumo = R.lerInsumo([['DATA', 'NFS', 'Itens', 'Volume', 'Fornecedor', 'Transportadora', 'Material', 'Data de integração'],
  [46344, 9, 5, 50, 'Gráfica', 'x', 'Etiqueta', null], [46344, 10, 8, 1, 'Água', 'x', 'Água', 46346]]);
eq([agenda.length, distr.length, insumo.length], [6, 2, 2], 'linhas lidas');
eq([distr[0].rec, distr[0].arm, distr[1].integ], ['2026-11-18', '2026-11-22', null], 'datas');

secao('contas');
const m = R.montar({ agenda, distr, insumo }, '2026-11-25');
eq([m.pendente.itens, m.pendente.nfs, m.pendente.cargas], [250, 2, 1], 'agendado não recebido: verde sai; duas linhas do mesmo processo = 1 carga');
eq([m.agendaDias[0].r.itens, m.agendaDias[0].r.marcas], [250, { ua: 1 }], 'atrasados');
eq([m.agendaDias[6].r.itens, m.agendaDias[6].r.semNf], [70, 1], 'sem data');
eq(m.agendaDias.slice(2, 6).map(d => d.data), ['2026-11-26', '2026-11-27', '2026-11-30', '2026-12-01'], 'próximos dias pulam o fim de semana');
eq([m.etapas.armazenada.nf, m.etapas.liberada.nf, m.etapas.liberada.it], [1, 1, 40], 'etapa pela primeira data que falta');
eq([m.reprovas, m.recusas, m.tempoTotal.media], [1, 0, 4], 'reprova, recusa e tempo total');
eq([m.total.cross.it, m.total.cross.n, m.total.cross.semit], [1000, 2, 1], 'cross docking = destino DTC recebido');
eq([m.mesRef, m.recMes.it, m.total.distr.marcas.miz.fam['102']], ['2026-11', 140, [100, 1]], 'mês de referência e família');

const errado = R.montar({ agenda: [], insumo: [], distr: [Object.assign({}, distr[0], { nf: 444, rec: '2025-11-18' }), distr[0]] }, '2026-11-25');
eq(errado.tempoTotal.media, 4, 'ano digitado errado não entra no tempo médio');

secao('corrigir na base');
const e = R.erros({ agenda, distr, insumo });
const de = nf => e.lista.find(x => x.nf === nf);
ok(/Falta data de integração, conferência, armazenagem/.test(de('333').problemas[0]), 'datas vazias');
ok(de('333').problemas.some(p => /Hora final/.test(p)), 'hora fora de ordem');
ok(!de('111'), 'nota completa e igual à agenda não entra');
ok(de('9').problemas.length === 2, 'insumo sem integração e itens menor que volumes');
eq(R.planilhaDeErros(e).length, e.lista.length + 1, 'Excel com cabeçalho');

console.log(falhas ? '\n' + falhas + ' falha(s)' : '\ntudo ok');
process.exit(falhas ? 1 : 0);
