#!/usr/bin/env bash
# doi fork: проверить, что запущенный doi — это установленная версия.
# macOS держит у работающего приложения старый файл, даже когда
# /Applications/doi.app уже заменён новой сборкой. Пока doi не закрыт
# полностью (Cmd+Q) и не открыт снова, работает старый код.
#
#   scripts/doi-running-check.sh   0 — работает установленная версия,
#                                  1 — doi не запущен,
#                                  2 — работает старая версия, нужен перезапуск.
set -uo pipefail

APP_BIN="${DOI_APP_BIN:-/Applications/doi.app/Contents/MacOS/doi}"
DATA="$HOME/Library/Application Support/com.doi.desktop"
BUILT=$(cat "$DATA/app-build-commit" 2>/dev/null || echo "?")

installed=$(stat -f %i "$APP_BIN" 2>/dev/null) || {
  echo "Нет $APP_BIN" >&2
  exit 1
}

# ps, не pgrep: pgrep видит не все процессы, если его запускают из песочницы агента.
pids=$(ps -axo pid=,comm= | awk -v bin="$APP_BIN" '$2 == bin { print $1 }')
if [[ -z "$pids" ]]; then
  echo "doi не запущен. Установлена сборка ${BUILT:0:8}."
  exit 1
fi

stale=0
for pid in $pids; do
  # Файл, из которого процесс запущен: его inode, а не путь, который уже
  # указывает на новую сборку.
  running=$(lsof -a -p "$pid" -d txt -Fi -Fn 2>/dev/null |
    awk -v bin="$APP_BIN" '/^i/{ino=substr($0,2)} /^n/{if (substr($0,2)==bin) {print ino; exit}}')
  started=$(ps -o lstart= -p "$pid" | sed 's/^ *//')
  [[ "$running" == "$installed" ]] && continue
  stale=1
  echo "doi (PID $pid, запущен $started) работает на СТАРОЙ версии: установлена ${BUILT:0:8}, но процесс её не загрузил."
done

if [[ "$stale" == 1 ]]; then
  echo "Нужно: закрыть doi полностью (doi → Quit или Cmd+Q) и открыть снова, затем повторить эту проверку."
  exit 2
fi
echo "doi работает на установленной сборке ${BUILT:0:8}."
