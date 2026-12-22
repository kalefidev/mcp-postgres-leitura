#!/usr/bin/env bash
# Publica o código da Lambda (depois de `npm run empacotar`) e confere se o servidor responde.
# Uso: MCP_URL=https://.../mcp scripts/publicar.sh
set -euo pipefail
cd "$(dirname "$0")/.."
: "${MCP_URL:?defina MCP_URL}"

rm -f pacote.zip
(cd pacote && zip -qr ../pacote.zip .)
bash scripts/trava-custo.sh aws lambda update-function-code --region us-east-2 \
  --function-name mcp-postgres-leitura --zip-file fileb://pacote.zip --query CodeSize --output text
aws lambda wait function-updated --region us-east-2 --function-name mcp-postgres-leitura

espera() { # status esperado, argumentos do curl
  local veio
  veio=$(curl -s -o /dev/null -w '%{http_code}' --retry 3 --max-time 30 "${@:2}")
  echo "${*: -1} -> $veio"
  [[ "$veio" == "$1" ]]
}
espera 200 "${MCP_URL%/mcp}/.well-known/oauth-protected-resource/mcp"
espera 401 -X POST -H 'content-type: application/json' -d '{}' "$MCP_URL"
