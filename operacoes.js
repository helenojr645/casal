// Operacoes de edicao do app do casal. O MESMO codigo roda no celular (aplica na hora, sem esperar o servidor)
// e no servidor (aplica de verdade, com trava). Cada operacao devolve um texto curto para o historico e o Telegram.
// Conflito: quando a operacao traz 'esperado' e o valor atual mudou (o outro mexeu antes), recusa em vez de sobrescrever.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./motor.js'));
  else root.Operacoes = factory(root.Motor);
})(typeof self !== 'undefined' ? self : this, function (M) {
  'use strict';
  var NOMES_MES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
  function mesCurto(m) { return NOMES_MES[+m.slice(5, 7) - 1] + '/' + m.slice(2, 4); }
  function brl(v) {
    var s = Math.abs(v).toFixed(2).split('.');
    return (v < 0 ? '-' : '') + 'R$ ' + s[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + s[1];
  }
  function Conflito(msg) { var e = new Error(msg); e.conflito = true; return e; }
  function Invalido(msg) { var e = new Error(msg); e.invalido = true; return e; }
  function regra(estado, id) {
    for (var i = 0; i < estado.regras.length; i++) if (estado.regras[i].id === id) return estado.regras[i];
    throw Invalido('Conta nao encontrada: ' + id);
  }
  function num(v, nome) {
    if (typeof v !== 'number' || !isFinite(v) || v < 0 || v > 1e7) throw Invalido('Valor invalido em ' + nome);
    return Math.round(v * 100) / 100;
  }
  function mes(v) { if (!/^\d{4}-\d{2}$/.test(v || '')) throw Invalido('Mes invalido'); return v; }
  function data(v) { if (!/^\d{4}-\d{2}-\d{2}$/.test(v || '')) throw Invalido('Data invalida'); return v; }
  function confere(atual, esperado, oque) {
    if (esperado === undefined) return;
    var a = atual == null ? null : Math.round(atual * 100), b = esperado == null ? null : Math.round(esperado * 100);
    if (a !== b) throw Conflito(oque + ' mudou enquanto você editava (agora está ' + (atual == null ? 'vazio' : brl(atual)) + '). Confira e tente de novo.');
  }
  // id que vem do celular: formato fixo e sem repetir (nao pode colidir com conta existente nem com outro lancamento)
  function idNovo(e, id, prefixo) {
    if (id == null) return novoId(prefixo);
    if (!new RegExp('^' + prefixo + '-[a-z0-9]{4,24}$').test(id)) throw Invalido('Identificador invalido');
    var usados = (e.regras || []).map(function (r) { return r.id; }).concat((e.avulsos || []).map(function (a) { return a.id; }));
    if (usados.indexOf(id) >= 0) throw Invalido('Identificador repetido');
    return id;
  }
  // divisao.boleto aceita texto ('boleto') ou lista (['boleto','condominio']): o grupo do boleto do ape
  function idsBoleto(D) { var b = D && D.boleto; return Array.isArray(b) ? b : (b ? [b] : []); }
  // Protecao da migracao das contas (aluguel e condominio separados a partir de estado.contasDesde):
  //  'fora'     = o mes e anterior ao inicio da conta (ela nao existia): nada de valor nem confirmacao;
  //  'semValor' = conta do grupo do boleto num mes ANTERIOR a migracao (o boleto antigo ainda e o combinado):
  //               pode confirmar, mas SEM trocar o valor (senao o condominio some do mes);
  //  null       = normal.
  function guardaMigracao(e, rg, m) {
    if (rg.inicio && m < rg.inicio.slice(0, 7) && !(e.confirmacoes && e.confirmacoes[rg.id + '|' + m])) return 'fora';
    if (e.contasDesde && m < e.contasDesde && idsBoleto(e.divisao).indexOf(rg.id) >= 0) return 'semValor';
    return null;
  }
  function novoId(prefixo) { return prefixo + '-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e6).toString(36); }

  var OPS = {
    // Total da fatura do mes (substitui, nunca soma). No cartao dividido, junto vai a parte da Ma.
    fatura: function (e, o) {
      var rg = regra(e, o.regra), m = mes(o.mes), v = num(o.valor, 'valor');
      var antes = M.valorDoMes(rg, m);
      confere(antes.origem === 'informado' ? antes.valor : null, o.esperado, 'A fatura');
      M.alterarSoEsteMes(rg, m, v);
      var txt = 'atualizou a ' + rg.nome + ' de ' + mesCurto(m) + ': ' + (antes.valor == null ? '' : brl(antes.valor) + ' → ') + brl(v);
      if (o.parteMa != null && e.divisao && e.divisao.cartaoMa === rg.id) {
        var pm = num(o.parteMa, 'parte da Ma');
        if (pm > v) throw Invalido('A parte da Ma não pode ser maior que a fatura');
        e.divisao.parteMa[m] = pm; txt += ' (parte da Ma ' + brl(pm) + ')';
      }
      return txt;
    },
    // Valor de uma conta: so neste mes, ou deste mes em diante
    valor: function (e, o) {
      var rg = regra(e, o.regra), m = mes(o.mes), v = num(o.valor, 'valor'), antes = M.valorDoMes(rg, m).valor;
      confere(antes, o.esperado, rg.nome);
      if (o.daquiPraFrente) M.alterarDaquiPraFrente(rg, m, v); else M.alterarSoEsteMes(rg, m, v);
      return 'mudou ' + rg.nome + ' ' + (o.daquiPraFrente ? 'de ' + mesCurto(m) + ' em diante' : 'só em ' + mesCurto(m)) + ': ' + (antes == null ? '' : brl(antes) + ' → ') + brl(v);
    },
    // Pago / recebido de fato (substitui o previsto, nunca desconta duas vezes)
    confirmar: function (e, o) {
      var rg = regra(e, o.regra), m = mes(o.mes), id = rg.id + '|' + m;
      e.confirmacoes = e.confirmacoes || {};
      if (e.confirmacoes[id] && o.esperado === undefined) throw Conflito(rg.nome + ' de ' + mesCurto(m) + ' já foi confirmada pelo outro.');
      var cf = { por: o.autor || null };
      if (o.valor != null) cf.valor = num(o.valor, 'valor');
      if (o.data) cf.data = data(o.data);
      if (o.pagoEm) cf.pagoEm = data(o.pagoEm); // quando foi pago (so informacao; o motor ignora, nao muda o ciclo do movimento)
      e.confirmacoes[id] = cf;
      var v = cf.valor != null ? cf.valor : M.valorDoMes(rg, m).valor;
      return (rg.tipo === 'entrada' ? 'marcou como recebido: ' : 'marcou como pago: ') + rg.nome + ' de ' + mesCurto(m) + (v != null ? ' (' + brl(v) + ')' : '');
    },
    desconfirmar: function (e, o) {
      var rg = regra(e, o.regra), m = mes(o.mes);
      if (!e.confirmacoes || !e.confirmacoes[rg.id + '|' + m]) throw Conflito('Isso já estava desmarcado.');
      delete e.confirmacoes[rg.id + '|' + m];
      return 'desmarcou ' + rg.nome + ' de ' + mesCurto(m);
    },
    // Gasto ou entrada fora do cartao (Pix, dinheiro, boleto avulso). valor > 0 = gasto.
    avulso: function (e, o) {
      var nome = String(o.nome || '').trim().slice(0, 60);
      if (!nome) throw Invalido('Escreva o que foi');
      var v = num(o.valor, 'valor'), d = data(o.data), entrada = !!o.entrada;
      var caixa = o.caixa === 'ma' ? 'ma' : 'heleno';
      e.avulsos = e.avulsos || [];
      e.avulsos.push({ id: idNovo(e, o.id, 'av'), nome: nome, caixa: caixa, valor: entrada ? v : -v, data: d, casa: !!o.casa, por: o.autor || null });
      return (entrada ? 'lançou uma entrada: ' : 'lançou um gasto: ') + nome + ' ' + brl(v) + ' em ' + d.slice(8, 10) + '/' + d.slice(5, 7);
    },
    removerAvulso: function (e, o) {
      var lista = e.avulsos || [], i = lista.map(function (a) { return a.id; }).indexOf(o.id);
      if (i < 0) throw Conflito('Esse lançamento já foi apagado.');
      var a = lista.splice(i, 1)[0];
      return 'apagou o lançamento ' + a.nome + ' ' + brl(Math.abs(a.valor));
    },
    // Quanto da renda da Ma foi para gastos fora do cartao no mes (entra no comeco da fila dela)
    porFora: function (e, o) {
      var m = mes(o.mes), v = num(o.valor, 'valor'), D = e.divisao;
      var antes = D.porFora && m in D.porFora ? D.porFora[m] : null;
      confere(antes, o.esperado, 'O gasto por fora');
      D.porFora = D.porFora || {}; D.porFora[m] = v;
      return 'informou os gastos da Ma fora do cartão em ' + mesCurto(m) + ': ' + brl(v);
    },
    // Conta nova recorrente (todo mes)
    novaConta: function (e, o) {
      var nome = String(o.nome || '').trim().slice(0, 50);
      if (!nome) throw Invalido('Dê um nome para a conta');
      var dia = Math.round(o.dia);
      if (!(dia >= 1 && dia <= 31)) throw Invalido('Dia de vencimento entre 1 e 31');
      var m = mes(o.inicio), v = num(o.valor, 'valor'), tipo = o.natureza === 'entrada' ? 'entrada' : 'saida';
      var dono = ['heleno', 'ma', 'casa'].indexOf(o.dono) >= 0 ? o.dono : 'heleno';
      if (o.fatura && tipo === 'entrada') throw Invalido('Fatura de cartão não pode ser entrada');
      var rg = { id: idNovo(e, o.id, 'ct'), nome: nome, caixa: dono === 'ma' ? 'ma' : 'heleno', dono: dono, tipo: tipo,
        grupo: o.fatura ? 'fatura' : 'fixa', casa: dono === 'casa', estimado: !!o.estimado || !!o.fatura,
        data: o.diaUtil ? { dia: dia, ajuste: 'proximo' } : { dia: dia }, inicio: m, vigencias: [{ desde: m, valor: v }], porMes: {} };
      e.regras.push(rg);
      return 'criou a conta ' + nome + ' (' + brl(v) + ', dia ' + dia + ')';
    },
    // Marca feita NO APP na tela "A pagar" (item do robo de boletos). Com regra: faz o mesmo que confirmar/desconfirmar
    // (sem lancar conflito se ja estava assim) e guarda a marca em estado.marcasContas para o robo consumir.
    // Sem regra (fonte fora do mapa): so registra a marca.
    marcarConta: function (e, o) {
      var id = String(o.itemId == null ? '' : o.itemId);
      if (!/^[A-Za-z0-9:|._-]{1,80}$/.test(id) || id === '__proto__') throw Invalido('Conta invalida');
      if (typeof o.pago !== 'boolean') throw Invalido('Pago ou nao pago?');
      var pago = o.pago, dt = o.data ? data(o.data) : null, txt, nome = String(o.nome || 'uma conta').slice(0, 40);
      if (o.regra) {
        var rg = regra(e, o.regra), m = mes(o.mes), chave = rg.id + '|' + m, ja = !!(e.confirmacoes && e.confirmacoes[chave]);
        var g = guardaMigracao(e, rg, m);
        if (pago) {
          if (g === 'fora') txt = 'marcou como pago: ' + rg.nome + ' de ' + mesCurto(m);
          else if (!ja && M.valorDoMes(rg, m).valor == null) txt = 'marcou como pago: ' + rg.nome + ' de ' + mesCurto(m) + ' (sem valor ainda: fica só a marca)';
          else if (ja) txt = 'marcou como pago: ' + rg.nome + ' de ' + mesCurto(m) + ' (já estava confirmada)';
          // a confirmacao do app NUNCA carrega valor (o valor so entra pela travaValor do robo) nem muda a data do movimento
          else txt = OPS.confirmar(e, { regra: rg.id, mes: m, pagoEm: dt, autor: o.autor });
        } else txt = ja ? OPS.desconfirmar(e, { regra: rg.id, mes: m }) : 'desmarcou ' + rg.nome + ' de ' + mesCurto(m);
      } else txt = (pago ? 'marcou como pago: ' : 'desmarcou: ') + nome;
      var marcas = e.marcasContas = e.marcasContas || {};
      marcas[id] = { pago: pago, data: dt, quando: new Date().toISOString() };
      var ids = Object.keys(marcas);
      if (ids.length > 200) ids.sort(function (a, b) { return marcas[a].quando < marcas[b].quando ? -1 : 1; }).slice(0, ids.length - 200).forEach(function (k) { delete marcas[k]; });
      return txt;
    },
    // Encerrar uma recorrencia: o ultimo mes que vale. O historico fica.
    encerrar: function (e, o) {
      var rg = regra(e, o.regra), m = mes(o.ultimoMes);
      if (e.divisao && (e.divisao.cartaoMa === rg.id || idsBoleto(e.divisao).indexOf(rg.id) >= 0 || e.divisao.receitasMa.indexOf(rg.id) >= 0))
        throw Invalido(rg.nome + ' faz parte da regra de divisão e não pode ser encerrada aqui');
      M.encerrar(rg, m);
      return 'encerrou ' + rg.nome + ' a partir de ' + mesCurto(M.somaMeses(m, 1));
    }
  };

  // Aplica a operacao NO PROPRIO objeto estado (quem chama passa uma copia se quiser preservar o original).
  function aplicar(estado, op) {
    var f = op && typeof op.tipo === 'string' && Object.prototype.hasOwnProperty.call(OPS, op.tipo) ? OPS[op.tipo] : null;
    if (!f) throw Invalido('Operacao desconhecida');
    return f(estado, op);
  }
  // Migracao "Contas" -> app do casal (admin migrarContas; NAO e uma operacao do app). Os valores vem por parametro,
  // nunca daqui. Idempotente: rodar 2x com os mesmos parametros deixa o estado igual ao de 1x.
  //  - boleto vira "Aluguel + IPTU" (valor novo de 'desde' em diante); cria condominio (dia 10) e gas (sem valor ainda);
  //  - divisao.boleto = ['boleto','condominio']; divisao.outras += 'gas'; estado.contasDesde = 'desde'.
  function migrarContas(e, p) {
    p = p || {};
    var desde = mes(p.desde), alu = num(p.aluguel, 'aluguel'), con = num(p.condominio, 'condominio');
    if (!(alu > 0) || !(con > 0)) throw Invalido('Aluguel e condominio precisam ser maiores que zero');
    var primeira = !e.contasDesde;
    function vig(rg, valor, cortaDepois) {
      rg.vigencias = (rg.vigencias || []).filter(function (v) { return cortaDepois ? v.desde < desde : v.desde !== desde; });
      rg.vigencias.push({ desde: desde, valor: valor });
      rg.vigencias.sort(function (a, b) { return a.desde < b.desde ? -1 : 1; });
    }
    var rb = regra(e, 'boleto');
    rb.nome = 'Aluguel + IPTU';
    vig(rb, alu, primeira);
    if (primeira && rb.porMes) Object.keys(rb.porMes).forEach(function (m) { // valores antigos (combinados) de 'desde' em diante saem
      if (m >= desde) { delete rb.porMes[m].valor; if (!rb.porMes[m].data) delete rb.porMes[m]; }
    });
    var rc = null, rgas = null;
    e.regras.forEach(function (x) { if (x.id === 'condominio') rc = x; if (x.id === 'gas') rgas = x; });
    if (!rc) { rc = { id: 'condominio', nome: 'Condomínio', caixa: 'heleno', dono: 'casa', tipo: 'saida', casa: true, grupo: 'fixa', data: { dia: 10 }, inicio: desde, vigencias: [], porMes: {} }; e.regras.push(rc); }
    vig(rc, con, false);
    if (!rgas) e.regras.push({ id: 'gas', nome: 'Gás (Comgás)', caixa: 'heleno', dono: 'casa', tipo: 'saida', casa: true, grupo: 'fixa', estimado: true, data: { dia: 15 }, inicio: desde, vigencias: [], porMes: {} });
    e.divisao = e.divisao || {};
    var lista = idsBoleto(e.divisao).slice();
    ['boleto', 'condominio'].forEach(function (id) { if (lista.indexOf(id) < 0) lista.push(id); });
    e.divisao.boleto = lista;
    e.divisao.outras = e.divisao.outras || [];
    if (e.divisao.outras.indexOf('gas') < 0) e.divisao.outras.push('gas');
    e.contasDesde = desde;
    return 'migrou aluguel, condomínio e gás para contas separadas a partir de ' + mesCurto(desde);
  }
  return { aplicar: aplicar, tipos: Object.keys(OPS), brl: brl, mesCurto: mesCurto, idsBoleto: idsBoleto, guardaMigracao: guardaMigracao, migrarContas: migrarContas };
});
