#!/usr/bin/env bash
#
# install-autostart.sh — fait démarrer EmberTV (le serveur Twitch) automatiquement
# à l'ouverture de ta session, en arrière-plan, via un service utilisateur systemd.
#
# À exécuter SUR LA MACHINE CIBLE, depuis le dossier du projet :
#   ./install-autostart.sh
#
# Pour désinstaller plus tard :
#   ./install-autostart.sh --uninstall
#
set -euo pipefail

SERVICE_NAME="embertv"
UNIT_DIR="$HOME/.config/systemd/user"
UNIT_FILE="$UNIT_DIR/$SERVICE_NAME.service"

# Dossier du projet = dossier où se trouve ce script (résolu en chemin absolu).
PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ---- Désinstallation -------------------------------------------------------
if [ "${1:-}" = "--uninstall" ]; then
  systemctl --user disable --now "$SERVICE_NAME.service" 2>/dev/null || true
  rm -f "$UNIT_FILE"
  systemctl --user daemon-reload 2>/dev/null || true
  echo "✅ Service '$SERVICE_NAME' désinstallé."
  exit 0
fi

# ---- Vérifications ---------------------------------------------------------
if [ ! -f "$PROJECT_DIR/server.js" ]; then
  echo "❌ server.js introuvable dans $PROJECT_DIR — place ce script dans le dossier du projet." >&2
  exit 1
fi

# Localiser node : d'abord dans le PATH, sinon via nvm.
NODE_BIN="$(command -v node || true)"
if [ -z "$NODE_BIN" ] && [ -s "$HOME/.nvm/nvm.sh" ]; then
  # shellcheck disable=SC1091
  . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1 || true
  NODE_BIN="$(command -v node || true)"
fi
if [ -z "$NODE_BIN" ]; then
  echo "❌ 'node' introuvable. Installe Node.js (>=18) sur cette machine, puis relance." >&2
  exit 1
fi
NODE_DIR="$(dirname "$NODE_BIN")"
echo "• Projet : $PROJECT_DIR"
echo "• node   : $NODE_BIN ($("$NODE_BIN" --version))"

# Rendre les scripts exécutables (au cas où les permissions se perdent à la copie).
chmod +x "$PROJECT_DIR/start-tv.sh" "$PROJECT_DIR/make-cert.sh" 2>/dev/null || true

# ---- Écriture du service utilisateur systemd -------------------------------
mkdir -p "$UNIT_DIR"
cat > "$UNIT_FILE" <<EOF
[Unit]
Description=EmberTV — Twitch for the big screen
After=network-online.target

[Service]
Type=simple
WorkingDirectory=$PROJECT_DIR
# Le PATH du service doit contenir le dossier de node (souvent hors PATH par défaut, ex. nvm).
Environment=PATH=$NODE_DIR:/usr/local/bin:/usr/bin:/bin
ExecStart=/usr/bin/env bash $PROJECT_DIR/start-tv.sh
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
EOF

echo "• Service écrit : $UNIT_FILE"

# ---- Activation ------------------------------------------------------------
systemctl --user daemon-reload
systemctl --user enable --now "$SERVICE_NAME.service"

PORT="$(grep -oE '"port"[[:space:]]*:[[:space:]]*[0-9]+' "$PROJECT_DIR/config.json" 2>/dev/null | grep -oE '[0-9]+' || echo 8097)"

echo
echo "✅ Installé et démarré."
echo "   Le serveur se relancera tout seul à chaque ouverture de session."
echo "   Accès : https://localhost:$PORT  (ou https://<ip-de-cette-machine>:$PORT depuis la TV)"
echo
echo "Commandes utiles :"
echo "   systemctl --user status  $SERVICE_NAME     # voir l'état"
echo "   journalctl --user -u $SERVICE_NAME -f       # voir les logs en direct"
echo "   systemctl --user restart $SERVICE_NAME      # redémarrer"
echo "   ./install-autostart.sh --uninstall          # désinstaller"
