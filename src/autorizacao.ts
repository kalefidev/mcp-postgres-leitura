import { getOAuthProtectedResourceMetadataUrl, OAuthError, OAuthErrorCode, requireBearerAuth } from '@modelcontextprotocol/server';
import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose';

export interface OpcoesDeAutorizacao {
  /** Endereço público do servidor. É também o público (`aud`) exigido do token. */
  url: URL;
  /** Emissor dos tokens: um user pool do Cognito. */
  emissor: string;
  /** Chaves públicas do emissor. Por padrão, buscadas nele e guardadas em memória. */
  chaves?: JWTVerifyGetKey;
}

// Falhas ao obter as chaves, não do token: responder 401 mandaria refazer o login à toa.
const FALHA_NAS_CHAVES = new Set(['ERR_JOSE_GENERIC', 'ERR_JWKS_TIMEOUT', 'ERR_JWKS_INVALID']);

/** O servidor como recurso OAuth: metadados públicos (RFC 9728) e conferência do token de cada requisição. */
export function criarAutorizacao({ url, emissor, chaves = createRemoteJWKSet(new URL(`${emissor}/.well-known/jwks.json`)) }: OpcoesDeAutorizacao) {
  const escopo = `${url.href}/consultar`;
  const urlDosMetadados = getOAuthProtectedResourceMetadataUrl(url);

  const verifyAccessToken = async (token: string) => {
    const { payload } = await jwtVerify(token, chaves, {
      algorithms: ['RS256'],
      issuer: emissor,
      audience: url.href,
      requiredClaims: ['exp', 'sub'],
    }).catch((erro) => {
      if (!(erro instanceof errors.JOSEError) || FALHA_NAS_CHAVES.has(erro.code)) throw erro;
      throw new OAuthError(OAuthErrorCode.InvalidToken, 'Invalid, expired or issued for another server');
    });
    if (payload.token_use !== 'access') throw new OAuthError(OAuthErrorCode.InvalidToken, 'Not an access token');
    return {
      token: '', // não segue para as tools: ninguém depois daqui tem como repassá-lo
      clientId: String(payload.client_id),
      scopes: String(payload.scope ?? '').split(' '),
      expiresAt: payload.exp!,
      extra: { quem: payload.sub },
    };
  };

  return {
    caminhoDosMetadados: new URL(urlDosMetadados).pathname,
    metadados: {
      resource: url.href,
      authorization_servers: [emissor],
      scopes_supported: [escopo],
      bearer_methods_supported: ['header'],
      resource_name: 'mcp-postgres-leitura',
    },
    /** Devolve quem chamou, ou a resposta 401/403 com o desafio `WWW-Authenticate`. */
    exigirToken: requireBearerAuth({ verifier: { verifyAccessToken }, requiredScopes: [escopo], resourceMetadataUrl: urlDosMetadados }),
  };
}
