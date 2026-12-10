#!/usr/bin/env bash
# doi fork: собрать doi.app на Маке GitHub и поставить в /Applications.
# Собирается то, что лежит в main на GitHub. Перед запуском закоммить и запушь свои правки.
#
#   scripts/doi-cloud-build.sh              собрать и поставить
#   scripts/doi-cloud-build.sh --no-install собрать и только скачать (для проверки)
set -euo pipefail

REPO="ilyafaraway/doi"
WORKFLOW="doi-build.yml"
INSTALL=1
[[ "${1:-}" == "--no-install" ]] && INSTALL=0

cd "$(git rev-parse --show-toplevel)"

git fetch -q origin main
LOCAL=$(git rev-parse main)
REMOTE=$(git rev-parse origin/main)
# Агенты из worktree пушат прямо в origin/main, и локальный main просто
# отстаёт: это не мешает, собирается origin/main. Стоп только если на Маке
# есть коммиты main, которых нет на GitHub.
if [[ "$LOCAL" != "$REMOTE" ]] && ! git merge-base --is-ancestor "$LOCAL" "$REMOTE"; then
  echo "В main на Маке есть коммиты, которых нет на GitHub. Сначала запушь их: git push origin main" >&2
  exit 1
fi

echo "Запускаю сборку $REMOTE на GitHub…"
STARTED=$(date -u +%Y-%m-%dT%H:%M:%SZ)
gh workflow run "$WORKFLOW" -R "$REPO" --ref main

RUN_ID=""
for _ in $(seq 1 30); do
  sleep 5
  RUN_ID=$(gh run list -R "$REPO" --workflow "$WORKFLOW" --limit 5 \
    --json databaseId,headSha,createdAt \
    --jq "[.[] | select(.headSha == \"$REMOTE\" and .createdAt >= \"$STARTED\")][0].databaseId // empty")
  [[ -n "$RUN_ID" ]] && break
done
if [[ -z "$RUN_ID" ]]; then
  echo "GitHub не показал запуск сборки за 2,5 минуты." >&2
  exit 1
fi
echo "Сборка: https://github.com/$REPO/actions/runs/$RUN_ID"

# Ждём тихо, раз в 30 секунд, чтобы не засорять вывод.
while :; do
  STATUS=$(gh run view "$RUN_ID" -R "$REPO" --json status,conclusion --jq '.status + " " + .conclusion')
  case "$STATUS" in
    completed\ success) break ;;
    completed\ *)
      echo "Сборка не удалась ($STATUS). Лог ошибки:" >&2
      gh run view "$RUN_ID" -R "$REPO" --log-failed 2>/dev/null | tail -40 >&2 || true
      exit 1 ;;
  esac
  sleep 30
done

TMP=$(mktemp -d -t doi-cloud-build)
gh run download "$RUN_ID" -R "$REPO" -n doi-app -D "$TMP"
tar -xzf "$TMP/doi.app.tar.gz" -C "$TMP"
xattr -dr com.apple.quarantine "$TMP/doi.app" 2>/dev/null || true
codesign -v "$TMP/doi.app"

# The cloud build is ad-hoc signed, so macOS knows it only by this exact build's hash
# and forgets every permission (Full Disk Access, Music, Desktop…) after each update.
# Re-sign with a local Apple Development certificate: permissions then stick to the
# certificate and survive rebuilds. Override with DOI_SIGN_IDENTITY if needed.
SIGN_ID="${DOI_SIGN_IDENTITY:-$(security find-identity -v -p codesigning \
  | sed -n 's/.*"\(Apple Development:[^"]*\)".*/\1/p' | sort | head -1)}"
if [[ -n "$SIGN_ID" ]]; then
  codesign --force --options runtime --preserve-metadata=entitlements,identifier \
    --timestamp=none -s "$SIGN_ID" "$TMP/doi.app"
  codesign -v --strict "$TMP/doi.app"
  echo "Подписал сертификатом: $SIGN_ID"
else
  echo "Нет сертификата Apple Development: macOS снова спросит доступы после обновления." >&2
fi

MINUTES=$(gh api "repos/$REPO/actions/runs/$RUN_ID/timing" --jq '((.run_duration_ms // 0) / 60000 | ceil)' 2>/dev/null || echo "?")
echo "Собрано за ~$MINUTES мин."

if [[ "$INSTALL" == 1 ]]; then
  ditto "$TMP/doi.app" /Applications/doi.app
  # ditto only adds files; drop executables the new build no longer has
  # (the binary was called "monocode" before the rename) so the signature stays valid.
  for old in /Applications/doi.app/Contents/MacOS/*; do
    [[ -e "$TMP/doi.app/Contents/MacOS/$(basename "$old")" ]] || rm -f "$old"
  done
  rm -rf "$TMP"
  # Новая сборка несёт свой интерфейс: старый подменённый (doi-ui-update.sh) убираем,
  # и запоминаем коммит, чтобы doi-ui-update.sh знал, менялось ли ядро.
  DATA="$HOME/Library/Application Support/com.doi.desktop"
  rm -rf "$DATA/ui-override"
  mkdir -p "$DATA" && echo "$REMOTE" > "$DATA/app-build-commit"
  echo "Готово: /Applications/doi.app обновлён."
  # Работающий doi не подхватывает новый файл сам: без полного перезапуска
  # остаётся старый код (так 2026-12-10 бот отвечал из прошлой сборки).
  RUNNING=0
  "$(dirname "$0")/doi-running-check.sh" >/dev/null 2>&1 || RUNNING=$?
  if [[ "$RUNNING" == 0 ]]; then
    echo "doi уже работает на новой сборке."
  elif [[ "$RUNNING" == 2 ]]; then
    echo "ВАЖНО: открытый doi всё ещё работает на старой версии. Закрой doi полностью (Cmd+Q) и открой снова, потом проверь: scripts/doi-running-check.sh"
  else
    echo "doi не запущен: открой его, будет новая версия."
  fi
else
  echo "Готово, не ставил: $TMP/doi.app"
fi
