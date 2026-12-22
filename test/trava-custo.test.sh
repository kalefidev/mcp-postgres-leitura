#!/usr/bin/env bash
# Testa a trava com um `aws` falso no PATH. Nenhuma chamada sai da máquina.
set -uo pipefail
raiz=$(cd "$(dirname "$0")/.." && pwd)
falso=$(mktemp -d)
trap 'rm -rf "$falso"' EXIT
printf '#!/usr/bin/env bash\nprintf "$RESPOSTA"\nexit "${CODIGO:-0}"\n' >"$falso/aws"
chmod +x "$falso/aws"

falhas=0
caso() { # nome, esperado (aplica|bloqueia), resposta, código do aws
  local saida obtido=bloqueia
  saida=$(PATH="$falso:$PATH" RESPOSTA="$3" CODIGO="$4" bash "$raiz/scripts/trava-custo.sh" echo APLICOU 2>/dev/null) &&
    [[ "$saida" == *APLICOU* ]] && obtido=aplica
  if [[ "$obtido" == "$2" ]]; then echo "ok    $1"; else echo "FALHA $1 (veio $obtido)"; falhas=1; fi
}

caso "FREE e ACTIVE aplica" aplica 'FREE\tACTIVE\n' 0
caso "FREE e ACTIVE com CRLF aplica" aplica 'FREE\tACTIVE\r\n' 0
caso "plano pago bloqueia" bloqueia 'PAID\tACTIVE\n' 0
caso "plano expirado bloqueia" bloqueia 'FREE\tEXPIRED\n' 0
caso "resposta vazia bloqueia" bloqueia '' 0
caso "resposta com sobra bloqueia" bloqueia 'FREE\tACTIVE\tX\n' 0
caso "erro do aws bloqueia" bloqueia 'FREE\tACTIVE\n' 255
exit "$falhas"
