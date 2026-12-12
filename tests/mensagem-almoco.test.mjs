import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { acumular } from '../netlify/functions/totem-cliente.mjs';

const codigoPainel = await readFile(new URL('../marketing.js', import.meta.url), 'utf8');

for (const [unidade, quantidade] of [['navegantes', 1], ['picarras', 9]]) {
  test(`${unidade}: caixa e totem enviam a mesma mensagem após ${quantidade} almoço(s)`, async () => {
    const cpf = 'cliente-teste';
    const cliente = { cpf, nome: 'Ana Silva', telefone: '47999999999', almocos: quantidade - 1 };
    let textoTotem;
    const db = {
      ref(caminho) {
        if (caminho === `lojas/${unidade}/clientes/${cpf}`) return {
          on(_evento, callback) { queueMicrotask(callback); },
          off() {},
          async transaction(atualizar) {
            const novo = atualizar({ ...cliente });
            return { committed: true, snapshot: { val: () => novo } };
          }
        };
        if (caminho.startsWith(`lojas/${unidade}/fila_mensagens/`)) return {
          async transaction(atualizar) { textoTotem = atualizar(null).texto; }
        };
        throw new Error(`Caminho inesperado: ${caminho}`);
      }
    };
    await acumular(db, unidade, cpf);

    let textoCaixa;
    const contexto = { console, window: {} };
    vm.runInNewContext(codigoPainel, contexto);
    contexto.window.enviarParaFilaRobo = (_cpf, _telefone, texto) => { textoCaixa = texto; };
    contexto.window.checarEAvisarAlmoco({ ...cliente, almocos: quantidade });

    assert.equal(textoCaixa, textoTotem);
    assert.match(textoCaixa, /Que bom receber você hoje/);
    assert.match(textoCaixa, new RegExp(`${quantidade} de 10 almoços`));
    assert.match(textoCaixa, quantidade === 9 ? /Falta \*1 almoço\*/ : /Faltam \*9 almoços\*/);
    assert.match(textoCaixa, /R\$ 50 de desconto.*próxima visita/);
  });
}

for (const unidade of ['navegantes', 'picarras']) {
  test(`${unidade}: após o 10º almoço, caixa e totem avisam sobre o saldo acumulado`, async () => {
    const cpf = 'cliente-teste';
    const cliente = { cpf, nome: 'Ana Silva', telefone: '47999999999', almocos: 12 };
    let textoTotem;
    const db = { ref(caminho) {
      if (caminho === `lojas/${unidade}/clientes/${cpf}`) return {
        on(_evento, callback) { queueMicrotask(callback); }, off() {},
        async transaction(atualizar) {
          const novo = atualizar({ ...cliente });
          return { committed: true, snapshot: { val: () => novo } };
        }
      };
      if (caminho.startsWith(`lojas/${unidade}/fila_mensagens/`)) return {
        async transaction(atualizar) { textoTotem = atualizar(null).texto; }
      };
      throw new Error(`Caminho inesperado: ${caminho}`);
    } };
    await acumular(db, unidade, cpf);
    let textoCaixa;
    const contexto = { console, window: {} };
    vm.runInNewContext(codigoPainel, contexto);
    contexto.window.enviarParaFilaRobo = (_cpf, _telefone, texto) => { textoCaixa = texto; };
    contexto.window.checarEAvisarAlmoco({ ...cliente, almocos: 13 });
    assert.equal(textoCaixa, textoTotem);
    assert.match(textoCaixa, /Que bom receber você aqui hoje/);
    assert.match(textoCaixa, /13 almoços/);
    assert.match(textoCaixa, /desconto de \*R\$ 50\* continua disponível e ficou guardado para a próxima visita/);
  });
}

test('falha no WhatsApp não desfaz almoço já gravado no totem', async () => {
  const cpf = 'cliente-teste';
  const cliente = { cpf, nome: 'Ana Silva', telefone: '47999999999', almocos: 12 };
  let gravado;
  const db = { ref(caminho) {
    if (caminho === `lojas/navegantes/clientes/${cpf}`) return {
      on(_evento, callback) { queueMicrotask(callback); }, off() {},
      async transaction(atualizar) {
        gravado = atualizar({ ...cliente });
        return { committed: true, snapshot: { val: () => gravado } };
      }
    };
    if (caminho.startsWith('lojas/navegantes/fila_mensagens/')) return {
      async transaction() { throw new Error('fila indisponível'); }
    };
    throw new Error(`Caminho inesperado: ${caminho}`);
  } };
  const antigo = console.error;
  console.error = () => {};
  try {
    const resposta = await acumular(db, 'navegantes', cpf);
    assert.equal(gravado.almocos, 13);
    assert.equal(resposta.almocos, 13);
    assert.equal(resposta.avisoEnfileirado, false);
  } finally { console.error = antigo; }
});

for (const unidade of ['navegantes', 'picarras']) {
  test(`${unidade}: 11º almoço mantém o crédito e gera aviso`, async () => {
    const cpf = 'cliente-teste';
    const cliente = { cpf, nome: 'Ana Silva', telefone: '47999999999', almocos: 10,
      historico: Array.from({ length: 10 }, (_, i) => `0${i + 1}/11/2026 às 12:00`) };
    let remoto = structuredClone(cliente);
    let aviso;
    const db = { ref(caminho) {
      if (caminho === `lojas/${unidade}/clientes/${cpf}`) return {
        on(_evento, callback) { queueMicrotask(callback); }, off() {},
        async transaction(atualizar) {
          remoto = atualizar(structuredClone(remoto));
          return { committed: true, snapshot: { val: () => structuredClone(remoto) } };
        }
      };
      if (caminho.startsWith(`lojas/${unidade}/fila_mensagens/`)) return {
        async transaction(atualizar) { aviso = atualizar(null); }
      };
      throw new Error(`Caminho inesperado: ${caminho}`);
    } };
    const resposta = await acumular(db, unidade, cpf);
    assert.equal(resposta.almocos, 11);
    assert.equal(remoto.historico.length, 11);
    assert.equal(resposta.avisoEnfileirado, true);
    assert.match(aviso.texto, /11 almoços/);
    assert.match(aviso.texto, /ficou guardado para a próxima visita/);
    assert.equal(aviso.status, 'pendente');
  });
}

test('totem preserva o histórico completo ao ultrapassar 100 almoços acumulados', async () => {
  const cpf = 'cliente-teste';
  let remoto = { cpf, nome: 'Ana Silva', telefone: '47999999999', almocos: 100,
    historico: Array.from({ length: 100 }, (_, i) => `Visita ${i + 1}`) };
  const db = { ref(caminho) {
    if (caminho === `lojas/navegantes/clientes/${cpf}`) return {
      on(_evento, callback) { queueMicrotask(callback); }, off() {},
      async transaction(atualizar) {
        remoto = atualizar(structuredClone(remoto));
        return { committed: true, snapshot: { val: () => structuredClone(remoto) } };
      }
    };
    if (caminho.startsWith('lojas/navegantes/fila_mensagens/')) return {
      async transaction(atualizar) { atualizar(null); }
    };
    throw new Error(`Caminho inesperado: ${caminho}`);
  } };
  await acumular(db, 'navegantes', cpf);
  assert.equal(remoto.almocos, 101);
  assert.equal(remoto.historico.length, 101);
  assert.equal(remoto.historico[0], 'Visita 1');
});
