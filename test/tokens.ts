import { createLocalJWKSet, exportJWK, generateKeyPair, type JWTPayload, SignJWT } from 'jose';

// Faz o papel do Cognito nos testes: mesmo formato de token, chave própria.
export const url = new URL('https://mcp.exemplo.invalid/mcp');
export const emissor = 'https://cognito-idp.us-east-2.amazonaws.com/us-east-2_Exemplo';
export const escopo = `${url.href}/consultar`;

const doEmissor = await generateKeyPair('RS256', { extractable: true });
const deOutro = await generateKeyPair('RS256');
export const chaves = createLocalJWKSet({ keys: [{ ...(await exportJWK(doEmissor.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }] });

/** Token válido; `mudancas` troca declarações e `undefined` remove. */
export const emitir = (mudancas: JWTPayload = {}, { chaveErrada = false } = {}) => {
  const agora = Math.floor(Date.now() / 1000);
  const declaracoes = {
    iss: emissor,
    aud: url.href,
    sub: 'usuario-ficticio',
    client_id: 'cliente-ficticio',
    token_use: 'access',
    scope: `openid ${escopo}`,
    iat: agora,
    exp: agora + 300,
    ...mudancas,
  };
  return new SignJWT(JSON.parse(JSON.stringify(declaracoes)))
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .sign(chaveErrada ? deOutro.privateKey : doEmissor.privateKey);
};
