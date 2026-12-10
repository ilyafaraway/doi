#!/bin/bash
# Очередь для тяжёлых проверок (тесты, tsc, cargo), общая для всех агентов
# и всех worktree на этом Маке. Нужна, чтобы десятки агентов не запускали
# сборки одновременно и не грели Мак.
#
#   scripts/heavy.sh npx tsc --noEmit
#   scripts/heavy.sh npx vitest run src/features/foo
#   scripts/heavy.sh cargo check            (из src-tauri)
#
# Два места в очереди: одновременно идут максимум две лёгкие проверки
# (tsc + vitest на 3 потоках = ~4 ядра из 8). cargo занимает оба места сразу:
# он тяжёлый по памяти, а памяти 8 ГБ. Если агент упал или его убили,
# место освобождается само (замок держит процесс, а не файл).
#
# cargo check/clippy/test здесь же получают общий на все worktree кэш с
# автоуборкой (scripts/cargo-cache.sh). cargo должен идти первым словом.
set -u

if [ $# -eq 0 ]; then
  echo "usage: scripts/heavy.sh <command> [args...]" >&2
  exit 2
fi

# Очередь нужна только на Маке владельца: в облаке и на других системах — напрямую.
if [ -n "${GITHUB_ACTIONS:-}" ] || [ "$(uname)" != Darwin ]; then
  exec "$@"
fi

CACHE="$(cd "$(dirname "$0")" && pwd)/cargo-cache.sh"

LOCK_DIR="${DOI_HEAVY_LOCK_DIR:-/tmp/doi-heavy-locks}"
mkdir -p "$LOCK_DIR"
SLOT1="$LOCK_DIR/slot1"
SLOT2="$LOCK_DIR/slot2"

# Сколько потоков даём одной проверке: меньше всех ядер, но не 1.
export VITEST_MAX_WORKERS="${VITEST_MAX_WORKERS:-3}"
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-4}"

# npm-скрипты, внутри которых есть cargo, тоже занимают очередь целиком.
exclusive=0
if [ "$(basename "$1")" = npm ]; then
  for arg in "$@"; do
    case "$arg" in
      check|check:rust|native:test|native:check) exclusive=1 ;;
    esac
  done
fi
for arg in "$@"; do
  case "$arg" in
    cargo|*/cargo|tauri|*/tauri) exclusive=1; break ;;
  esac
done

case "$1" in
  cargo|*/cargo) set -- "$CACHE" "$@" ;;
esac

# Уже внутри очереди (например, команда зовёт другую через heavy) — не ждём сами себя.
if [ -n "${DOI_HEAVY_HELD:-}" ]; then
  exec "$@"
fi
export DOI_HEAVY_HELD=1

# Заодно убираем давно не нужный общий кэш.
"$CACHE" --prune || true

if [ "$exclusive" = 1 ]; then
  echo "[heavy] cargo: жду, пока очередь освободится целиком..." >&2
  # Порядок всегда slot1 -> slot2, поэтому взаимной блокировки нет.
  exec lockf -k "$SLOT1" lockf -k "$SLOT2" "$@"
fi

announced=0
while true; do
  for slot in "$SLOT1" "$SLOT2"; do
    lockf -k -s -t 0 "$slot" "$@"
    code=$?
    # 75 = место занято, команда не запускалась.
    if [ "$code" -ne 75 ]; then
      exit "$code"
    fi
  done
  if [ "$announced" = 0 ]; then
    echo "[heavy] очередь занята другими агентами, жду..." >&2
    announced=1
  fi
  sleep 3
done
