// Erro cuja mensagem pode chegar ao modelo: ajuda a corrigir a consulta e não
// carrega detalhe interno nem valor de linha.
export class ErroDeConsulta extends Error {
  override name = 'ErroDeConsulta';
  constructor(
    readonly codigo: string,
    mensagem: string,
  ) {
    super(mensagem);
  }
}

const MENSAGENS: Record<string, string> = {
  '25006': 'O servidor é somente leitura: escreva um SELECT.',
  '42501':
    'Sem permissão para uma tabela, coluna ou função usada na consulta. Veja o que está liberado com descrever_tabela, cite as colunas pelo nome e evite SELECT *.',
  '57014': 'A consulta passou do tempo limite. Filtre mais, agregue menos linhas ou veja o plano com explicar_consulta.',
};

// Erros sobre o texto da consulta: a mensagem do Postgres só cita o que o próprio
// modelo escreveu. A "hint" fica de fora porque pode sugerir nome de coluna bloqueada.
const DO_TEXTO = new Set(['42601', '42703', '42P01', '42883', '42702', '42725', '42803', '42804', '42P10']);

export function traduzirErro(erro: unknown): ErroDeConsulta {
  if (erro instanceof ErroDeConsulta) return erro;
  const { code, message } = erro as { code?: unknown; message?: string };
  const codigo = typeof code === 'string' ? code : 'interno';
  if (MENSAGENS[codigo]) return new ErroDeConsulta(codigo, MENSAGENS[codigo]);
  if (DO_TEXTO.has(codigo)) return new ErroDeConsulta(codigo, `Consulta inválida: ${message}`);
  if (/^22/.test(codigo)) {
    return new ErroDeConsulta(codigo, `Valor inválido numa conversão ou cálculo da consulta (código ${codigo}).`);
  }
  return new ErroDeConsulta(codigo, `Não foi possível executar a consulta (código ${codigo}).`);
}
