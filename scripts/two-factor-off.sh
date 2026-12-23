#!/bin/bash
# ═══════════════════════════════════════════════════════
# Nexus — switches an account's double authentication off (phone and recovery codes both lost):
# its password alone opens it again. For any account, administrators included.
# Usage: bash scripts/two-factor-off.sh <nom ou e-mail du compte>
# ═══════════════════════════════════════════════════════
set -euo pipefail

NAME="${1:-}"
if [ -z "$NAME" ]; then
  echo "Usage : bash scripts/two-factor-off.sh <nom ou e-mail du compte>"
  exit 1
fi

# The name goes through a psql variable, never pasted into the SQL
DONE=$(sudo -u postgres psql -d "${DB_NAME:-nexus}" -v ON_ERROR_STOP=1 -v name="$NAME" -qtA <<'SQL'
UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL, totp_last_step = NULL, recovery_codes = '{}'
 WHERE username = :'name' OR email = :'name'
RETURNING username;
SQL
)

if [ -z "$DONE" ]; then echo "❌ Aucun compte « $NAME »"; exit 1; fi
echo "✅ Double authentification désactivée pour « $DONE » : le mot de passe suffit pour se connecter"
