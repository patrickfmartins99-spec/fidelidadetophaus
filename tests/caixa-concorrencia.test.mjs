import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const codigo = (await readFile(new URL('../clientes.js', import.meta.url), 'utf8')).replace(/^import .*;\r?\n/m, '');

function montar(clienteInicial) {
  let remoto = structuredClone(clienteInicial);
  const eventos = [];
  const elementos = new Map();
  const elemento = id => {
    if (!elementos.has(id)) elementos.set(id, {
      value: '', disabled: false, innerText: '', reset() {}, classList: { add() {}, remove() {} }
    });
    return elementos.get(id);
  };
  const window = {
    addEventListener() {}, db: {}, PATH_CLIENTES: 'lojas/navegantes/clientes',
    clientesMap: { [clienteInicial.cpf]: structuredClone(clienteInicial) },
    operacoesAtivas: {}, isProcessing: false,
    firebaseRef(_db, caminho) { return caminho; },
    firebaseOnValue(_ref, callback) { callback(); return () => eventos.push('listener removido'); },
    async firebaseRunTransaction(ref, atualizar, opcoes) {
      if (ref.includes('contadores/protocolo')) return { committed: true, snapshot: { val: () => 7 } };
      assert.equal(opcoes.applyLocally, false);
      const proximo = atualizar(structuredClone(remoto));
      if (proximo !== undefined) remoto = structuredClone(proximo);
      return { committed: proximo !== undefined, snapshot: { val: () => structuredClone(remoto) } };
    },
    jaRegistrouHoje: c => Boolean(c.ultimaVisitaTimestamp && new Date(c.ultimaVisitaTimestamp).toDateString() === new Date().toDateString()),
    limitarHistorico: h => h,
    obterUnidade: () => 'navegantes',
    obterCaminhoUnidade: caminho => `lojas/navegantes/${caminho}`,
    nomeExibicao: nome => nome,
    mostrarToast: mensagem => eventos.push(mensagem),
    fecharModal() {},
    logAuditoria() {},
    checarEAvisarAlmoco: c => { eventos.push(`aviso ${c.almocos}`); return Promise.resolve(); },
    dispararImpressao: (_nome, _cpf, datas) => eventos.push(`cupom ${datas.length}`)
  };
  const contexto = { window, document: { getElementById: elemento }, console: { log() {}, error() {} }, Date,
    Promise, setTimeout: () => 1, clearTimeout() {} };
  vm.runInNewContext(codigo, contexto);
  window.dispararImpressao = (_nome, _cpf, datas) => eventos.push(`cupom ${datas.length}`);
  return { window, eventos, elemento, remoto: () => structuredClone(remoto),
    alterarRemoto: mudar => { remoto = mudar(structuredClone(remoto)); } };
}

test('caixa registra o 101º almoço sem apagar datas anteriores', async () => {
  const ambiente = montar({ cpf: '123', nome: 'Ana Silva', almocos: 100,
    historico: Array.from({ length: 100 }, (_, i) => `Visita ${i + 1}`), premiosResgatados: 0 });
  ambiente.window.processarConfirmacao(ambiente.window.clientesMap['123']);
  await aguardar();
  assert.equal(ambiente.remoto().almocos, 101);
  assert.equal(ambiente.remoto().historico.length, 101);
  assert.equal(ambiente.remoto().historico[0], 'Visita 1');
  assert.equal(ambiente.eventos.includes('aviso 101'), true);
});

test('almoço extra informa a data corrigida e o saldo persistido', async () => {
  const ambiente = montar({ cpf: '123', nome: 'Ana Silva', telefone: '47999999999',
    almocos: 11, historico: Array(11).fill('01/11/2026 às 12:00'), premiosResgatados: 0 });
  ambiente.window.validarCPFReal = () => true;
  ambiente.window.cargoLogado = 'gerente';
  ambiente.window.usuarioLogado = { email: 'gerente@exemplo.com' };
  ambiente.elemento('atrasado-cpf').value = '123';
  ambiente.elemento('atrasado-data').value = '2026-11-20';
  ambiente.elemento('atrasado-qtd').value = '2';
  ambiente.window.enviarParaFilaRobo = async (_cpf, _telefone, texto) => {
    ambiente.eventos.push(texto);
    return true;
  };
  ambiente.window.registrarAlmocoAtrasado();
  await aguardar();
  assert.equal(ambiente.remoto().almocos, 13);
  assert.equal(ambiente.remoto().historico.length, 13);
  assert.equal(ambiente.remoto().historicoAtrasados.length, 1);
  const aviso = ambiente.eventos.find(item => item.includes('não tinham sido contabilizados'));
  assert.ok(aviso, JSON.stringify(ambiente.eventos));
  assert.match(aviso, /2 almoços.*20\/11\/2026/s);
  assert.match(aviso, /13 almoços/);
  assert.match(aviso, /desconto de \*R\$ 50\* continua disponível/);
  assert.match(aviso, /Já corrigimos o registro/);
  assert.ok(aviso.length < 290);
});

test('almoço extra de hoje não afirma que houve falha anterior', async () => {
  const ambiente = montar({ cpf: '123', nome: 'Ana Silva', telefone: '47999999999',
    almocos: 10, historico: Array(10).fill('01/11/2026 às 12:00'), premiosResgatados: 0 });
  ambiente.window.validarCPFReal = () => true;
  ambiente.window.cargoLogado = 'gerente';
  ambiente.window.usuarioLogado = { email: 'gerente@exemplo.com' };
  ambiente.elemento('atrasado-cpf').value = '123';
  ambiente.elemento('atrasado-data').value = new Date().toLocaleDateString('sv-SE');
  ambiente.elemento('atrasado-qtd').value = '1';
  ambiente.window.enviarParaFilaRobo = async (_cpf, _telefone, texto) => {
    ambiente.eventos.push(texto);
    return true;
  };
  ambiente.window.registrarAlmocoAtrasado();
  await aguardar();
  const aviso = ambiente.eventos.find(item => item.includes('almoço extra'));
  assert.ok(aviso, JSON.stringify(ambiente.eventos));
  assert.doesNotMatch(aviso, /não havia sido contabilizado/);
  assert.match(aviso, /11 almoços/);
});

test('mesclagem preserva almoço concorrente e não transfere duas vezes', async () => {
  const remoto = {
    '123': { cpf: '123', nome: 'Origem', almocos: 11, historico: Array(11).fill('Origem') },
    '456': { cpf: '456', nome: 'Destino', almocos: 6, historico: Array(6).fill('Destino') }
  };
  const avisos = [];
  const elementos = new Map();
  const elemento = id => {
    if(!elementos.has(id)) elementos.set(id, { value: '', disabled: false, innerText: '' });
    return elementos.get(id);
  };
  elemento('mescla-cpf-origem').value = '123';
  elemento('mescla-cpf-destino').value = '456';
  const window = {
    db: {}, PATH_CLIENTES: 'lojas/navegantes/clientes',
    clientesMap: { '123': { ...remoto['123'], almocos: 10 }, '456': { ...remoto['456'], almocos: 5 } },
    validarCPFReal: () => true, formatarCPF: cpf => cpf,
    confirmar() {}, confirmacaoDupla: (_titulo, _texto, confirmar) => confirmar(),
    firebaseRef(_db, caminho) { return caminho; },
    async firebaseUpdate(ref, campos) { Object.assign(remoto[ref.split('/').at(-1)], campos); },
    mostrarToast(mensagem) { avisos.push(mensagem); }, fecharModal() {}, logAuditoria() {}, addEventListener() {}
  };
  vm.runInNewContext(codigo, { window, document: { getElementById: elemento }, console, Date, Promise,
    setTimeout, clearTimeout });
  window.confirmacaoDupla = (_titulo, _texto, confirmar) => confirmar();
  window.transacionarCliente = async (cpf, atualizar) => {
    const proximo = atualizar(structuredClone(remoto[cpf]));
    if(proximo === undefined) return { committed: false };
    remoto[cpf] = structuredClone(proximo);
    return { committed: true, snapshot: { val: () => structuredClone(remoto[cpf]) } };
  };
  window.executarMesclagem();
  await aguardar();
  assert.equal(remoto['123'].arquivado, true, JSON.stringify(avisos));
  assert.equal(remoto['123'].mesclagemConcluida, true);
  assert.equal(remoto['456'].almocos, 17);
  assert.equal(remoto['456'].historico.length, 17);
  window.executarMesclagem();
  await aguardar();
  assert.equal(remoto['456'].almocos, 17);
});

async function aguardar() {
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
}

for (const unidade of ['navegantes', 'picarras']) {
  test(`${unidade}: caixa soma sobre saldo atualizado por outro aparelho`, async () => {
    const ambiente = montar({ cpf: '123', nome: 'Ana Silva', almocos: 10,
      historico: Array(10).fill('01/11/2026 às 12:00'), premiosResgatados: 0 });
    ambiente.window.PATH_CLIENTES = `lojas/${unidade}/clientes`;
    ambiente.alterarRemoto(c => ({ ...c, almocos: 11, historico: [...c.historico, '30/11/2026 às 12:00'] }));
    ambiente.window.processarConfirmacao(ambiente.window.clientesMap['123']);
    await aguardar();
    assert.equal(ambiente.remoto().almocos, 12);
    assert.equal(ambiente.remoto().historico.length, 12);
    assert.equal(ambiente.eventos.includes('aviso 12'), true);
  });
}

test('resgate consome dez créditos e preserva almoço concorrente', async () => {
  const ambiente = montar({ cpf: '123', nome: 'Ana Silva', almocos: 20,
    historico: Array(20).fill('01/11/2026 às 12:00'), premiosResgatados: 0 });
  ambiente.alterarRemoto(c => ({ ...c, almocos: 21, historico: [...c.historico, '30/11/2026 às 12:00'] }));
  ambiente.window.efetuarResgateEImprimir(ambiente.window.clientesMap['123']);
  await aguardar();
  assert.equal(ambiente.remoto().almocos, 11, JSON.stringify(ambiente.eventos));
  assert.equal(ambiente.remoto().historico.length, 11);
  assert.equal(ambiente.remoto().premiosResgatados, 1);
  assert.equal(ambiente.eventos.includes('cupom 10'), true);
});

test('caixa impede segundo almoço normal após lançamento concorrente no totem', async () => {
  const ambiente = montar({ cpf: '123', nome: 'Ana Silva', almocos: 10,
    historico: Array(10).fill('01/11/2026 às 12:00'), premiosResgatados: 0 });
  ambiente.alterarRemoto(c => ({ ...c, almocos: 11, ultimaVisitaTimestamp: Date.now() }));
  ambiente.window.processarConfirmacao(ambiente.window.clientesMap['123']);
  await aguardar();
  assert.equal(ambiente.remoto().almocos, 11);
  assert.equal(ambiente.eventos.some(item => item.includes('já registrado hoje')), true);
});

test('dois resgates no mesmo dia não consomem o segundo ciclo', async () => {
  const hoje = new Date().toLocaleDateString('pt-BR');
  const ambiente = montar({ cpf: '123', nome: 'Ana Silva', almocos: 22,
    historico: Array(22).fill('01/11/2026 às 12:00'), premiosResgatados: 1,
    historicoResgates: [{ dataResgate: `${hoje}, 12:00:00`, datas: Array(10).fill('01/10/2026 às 12:00') }] });
  ambiente.window.efetuarResgateEImprimir(ambiente.window.clientesMap['123']);
  await aguardar();
  assert.equal(ambiente.remoto().almocos, 22);
  assert.equal(ambiente.remoto().premiosResgatados, 1);
  assert.equal(ambiente.eventos.some(item => item.includes('Já houve um resgate')), true);
});
