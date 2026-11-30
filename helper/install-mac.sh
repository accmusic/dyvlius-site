#!/bin/bash
# Помічник «Дивлюсь» для Mac: телевізори Samsung, LG, Chromecast / Google TV, Roku, DLNA і свої відео з цього Mac.
# Встановлення: відкрий «Термінал» і встав рядок з інструкції (curl … | bash) або запусти: bash install.sh
# Нічого не потребує прав адміністратора: усе ставиться в ~/Library/Application Support/Dyvlius Helper
set -euo pipefail
BASE="${DYV_BASE:-https://accmusic.github.io/dyvlius-site/helper}"
NODE_VER=v22.23.5
SHA_ARM=e7131995759b61a0170b646010d2ad35a5d37b4cb0d471f3e8317eac6f742f3d
SHA_X64=c53383238206b9ae4db23c5d8a63645e2e753bec8ab51a49cc81939aa64e9422
DIR="$HOME/Library/Application Support/Dyvlius Helper"
LABEL=ua.dyvlius.helper
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || echo .)"

echo "▶ Встановлюю Помічника «Дивлюсь»…"
mkdir -p "$DIR" "$HOME/Library/LaunchAgents"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT

# 1) Node.js (офіційний, з nodejs.org, з перевіркою контрольної суми)
if [ "$(uname -m)" = arm64 ]; then NA=darwin-arm64; SHA=$SHA_ARM; else NA=darwin-x64; SHA=$SHA_X64; fi
if [ ! -x "$DIR/node/bin/node" ] || [ "$("$DIR/node/bin/node" -v 2>/dev/null)" != "$NODE_VER" ]; then
  echo "  завантажую Node.js $NODE_VER ($NA)…"
  curl -fsSL "https://nodejs.org/dist/$NODE_VER/node-$NODE_VER-$NA.tar.gz" -o "$T/node.tgz"
  GOT=$(shasum -a 256 "$T/node.tgz" | cut -d' ' -f1)
  if [ "$GOT" != "$SHA" ]; then echo "❌ Контрольна сума Node.js не збігається. Нічого не встановлено."; exit 1; fi
  rm -rf "$DIR/node"; mkdir -p "$DIR/node"
  tar -xzf "$T/node.tgz" -C "$DIR/node" --strip-components 1
fi

# 2) файли Помічника: поруч зі скриптом (з архіву) або з сайту
for f in dyvlius-tv.js dyvlius-devices.js; do
  if [ -f "$HERE/$f" ]; then cp "$HERE/$f" "$T/$f"
  else curl -fsSL "$BASE/$f" -o "$T/$f"; fi
  "$DIR/node/bin/node" --check "$T/$f"
done
cp "$T/dyvlius-tv.js" "$T/dyvlius-devices.js" "$DIR/"

# 3) автозапуск (LaunchAgent): стартує при вході в систему, перезапускається, якщо впаде
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$DIR/node/bin/node</string><string>$DIR/dyvlius-tv.js</string></array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$DIR/dyvlius-tv.log</string>
  <key>StandardErrorPath</key><string>$DIR/dyvlius-tv.log</string>
</dict></plist>
PL
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
sleep 1
launchctl bootstrap "gui/$(id -u)" "$PLIST"

cat > "$DIR/uninstall.sh" <<UN
#!/bin/bash
launchctl bootout "gui/\$(id -u)/$LABEL" 2>/dev/null || true
rm -f "$PLIST"
rm -rf "$DIR"
echo "Помічника «Дивлюсь» видалено."
UN
chmod +x "$DIR/uninstall.sh"

# 4) перевірка
for i in 1 2 3 4 5 6 7 8 9 10; do
  if curl -fs http://127.0.0.1:47800/dyvlius/ping >/dev/null 2>&1; then
    echo "✅ Помічник працює. Повернись у «Дивлюсь» → ⚙ → Телевізор → «Знайти телевізори»."
    echo "   Якщо Mac спитає «Дозволити пошук пристроїв у локальній мережі» — натисни «Дозволити»."
    echo "   Видалити: bash \"$DIR/uninstall.sh\""
    exit 0
  fi
  sleep 1
done
echo "⚠️ Помічник встановлено, але він ще не відповідає. Журнал: $DIR/dyvlius-tv.log"
exit 1
