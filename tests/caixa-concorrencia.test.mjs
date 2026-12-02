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
      value: '', disabled: false, innerText: '', classList: { add() {}, remove() {} }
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
    limitarHistorico: h => h.slice(-100),
    obterUnidade: () => 'navegantes',
    obterCaminhoUnidade: caminho => `lojas/navegantes/${caminho}`,
    nomeExibicao: nome => nome,
    mostrarToast: mensagem => eventos.push(mensagem),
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
