#!/usr/bin/env bash
# Trava de custo: só segue se a conta AWS estiver no plano Free e ativa.
# No plano Free o uso desconta do crédito e não gera cobrança.
# Uso: trava-custo.sh [comando...]   ex.: trava-custo.sh terraform apply plano.tfplan
set -euo pipefail

if ! resposta=$(aws freetier get-account-plan-state --region us-east-1 \
  --query '[accountPlanType,accountPlanStatus]' --output text); then
  echo "trava de custo: não foi possível ler o plano da conta; nada foi aplicado" >&2
  exit 1
fi

read -r tipo status resto <<<"$(tr -s '[:space:]' ' ' <<<"$resposta")"
if [[ "$tipo" != "FREE" || "$status" != "ACTIVE" || -n "$resto" ]]; then
  echo "trava de custo: esperado FREE/ACTIVE, veio '${tipo}/${status}'; nada foi aplicado" >&2
  exit 1
fi

echo "trava de custo: conta FREE e ACTIVE"
if (($#)); then exec "$@"; fi
