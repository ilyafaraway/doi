#!/usr/bin/env bash
# doi fork: обновить только интерфейс doi, без полной сборки приложения.
# Собирает папку src/ (React) за минуту-две и кладёт её туда, откуда
# установленный doi читает интерфейс. Потом в doi: View → Reload.
#
#   scripts/doi-ui-update.sh          собрать интерфейс текущего HEAD и поставить
#   scripts/doi-ui-update.sh --reset  убрать подменённый интерфейс (вернуть встроенный)
#
# Годится, только если ядро (src-tauri/) не менялось с последней полной сборки:
# скрипт это проверяет и иначе просит полную сборку (doi-cloud-build.sh).
set -euo pipefail

DATA="$HOME/Library/Application Support/com.doi.desktop"
DIR="$DATA/ui-override"
BUILT="$DATA/app-build-commit"

if [[ "${1:-}" == "--reset" ]]; then
  rm -rf "$DIR"
  echo "Встроенный интерфейс вернётся после View → Reload."
  exit 0
fi

cd "$(git rev-parse --show-toplevel)"
HEAD=$(git rev-parse HEAD)

if [[ -f "$BUILT" ]]; then
  APP=$(cat "$BUILT")
  if ! git cat-file -e "$APP^{commit}" 2>/dev/null; then
    git fetch -q origin || true
  fi
  if git cat-file -e "$APP^{commit}" 2>/dev/null; then
    if ! git diff --quiet "$APP" "$HEAD" -- src-tauri; then
      echo "Ядро (src-tauri/) изменилось с последней полной сборки — нужна полная: scripts/doi-cloud-build.sh" >&2
      exit 1
    fi
  else
    echo "Не нашёл коммит установленной сборки ($APP), проверяю без него." >&2
  fi
else
  echo "Не знаю, из какого коммита собран установленный doi. Если ядро менялось — нужна полная сборка." >&2
fi

if [[ ! -e node_modules && -d "$(git rev-parse --git-common-dir)/../node_modules" ]]; then
  ln -s "$(cd "$(git rev-parse --git-common-dir)/.." && pwd)/node_modules" node_modules
  LINKED=1
fi
npx vite build --logLevel warn
[[ "${LINKED:-}" == 1 ]] && rm -f node_modules

mkdir -p "$DIR"
rsync -a --delete dist/ "$DIR/"
echo "$HEAD" > "$DIR/.doi-ui-commit"
echo "Готово: интерфейс ${HEAD:0:8} лежит в ui-override. В doi нажми View → Reload."
