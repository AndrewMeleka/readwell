#!/usr/bin/env bash
# Install the packaged VSIX into VS Code on each host given (default: astra monster).
# Handles both desktop VS Code (`code` CLI) and VS Code Remote-SSH servers (~/.vscode-server).
set -euo pipefail
cd "$(dirname "$0")/.."
VSIX="$(ls -t readwell-*.vsix | head -1)"
HOSTS=("$@"); [ ${#HOSTS[@]} -eq 0 ] && HOSTS=(astra monster)

remote_install='
set -e
v="$1"; done=0
for s in ~/.vscode-server/cli/servers/*/server/bin/code-server ~/.vscode-server/bin/*/bin/code-server; do
  [ -x "$s" ] || continue
  "$s" --install-extension "$v" --force 2>&1 | grep -v DEP0 || true; done=1
done
if command -v code >/dev/null && [ -d ~/.vscode/extensions ]; then
  code --install-extension "$v" --force 2>&1 | grep -v DEP0 || true; done=1
fi
rm -f "$v"
[ $done = 1 ] || { echo "no VS Code install found"; exit 1; }
'

for h in "${HOSTS[@]}"; do
  echo "== $h"
  if [ "$h" = "$(hostname)" ]; then
    cp "$VSIX" "/tmp/$VSIX"; bash -c "$remote_install" _ "/tmp/$VSIX"
  else
    scp -q "$VSIX" "$h:/tmp/$VSIX"; ssh "$h" "bash -c '$(printf %s "$remote_install" | sed "s/'/'\\\\''/g")' _ /tmp/$VSIX"
  fi
done
echo "Done. Run 'Developer: Reload Window' in VS Code."
