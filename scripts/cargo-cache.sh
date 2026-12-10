#!/bin/bash
# Общий Cargo-кэш для локальных проверок (check, clippy, test) во всех worktree
# этого репозитория. Вызывается только из scripts/heavy.sh:
#
#   cargo-cache.sh cargo check ...   запустить cargo с общим кэшем
#   cargo-cache.sh --prune           удалить кэш, если им давно не пользовались
#
# Кэш лежит в ~/Library/Caches/doi-cargo/<номер репо>/target. Удаляется только
# эта папка и только рядом с меткой .doi-cargo-cache. Старые target/ в worktree
# и всё остальное скрипт не трогает.
#
# Сборки (build, run, tauri, --release), GitHub Actions и явно заданный
# CARGO_TARGET_DIR работают как раньше.
set -u

SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
ROOT="${DOI_CARGO_CACHE_ROOT:-${HOME:-}/Library/Caches/doi-cargo}"
MAX_KB="${DOI_CARGO_CACHE_MAX_KB:-12582912}"          # 12 ГБ
MIN_FREE_KB="${DOI_CARGO_CACHE_MIN_FREE_KB:-8388608}" # 8 ГБ
MAX_DAYS="${DOI_CARGO_CACHE_MAX_DAYS:-14}"
MARKER=.doi-cargo-cache

say() { echo "[cargo-cache] $*" >&2; }
die() {
  say "$*"
  exit 73
}

common_dir() {
  git -C "$1" rev-parse --path-format=absolute --git-common-dir 2>/dev/null
}

cache_dir() {
  echo "$ROOT/$(printf %s "$1" | cksum | awk '{print $1}')"
}

# Наша ли это папка: с меткой и без подмены ссылками.
ours() {
  [ -f "$1/$MARKER" ] && [ ! -L "$1" ] && [ ! -L "$1/target" ]
}

wipe() {
  ours "$1" || die "не удаляю $1/target: это не мой кэш"
  rm -rf "$1/target" || die "не смог удалить $1/target"
}

size_kb() {
  [ -d "$1" ] || {
    echo 0
    return
  }
  du -sk "$1" 2>/dev/null | awk '{print $1}'
}

free_kb() { df -Pk "$1" | awk 'NR==2 {print $4}'; }

stale() {
  [ -f "$1/last-used" ] && [ -n "$(find "$1/last-used" -mtime +"$MAX_DAYS")" ]
}

# Сначала выкидываем incremental (растёт быстрее всего), потом весь кэш.
enforce_limit() {
  local dir="$1"
  [ "$(size_kb "$dir/target")" -le "$MAX_KB" ] && return
  ours "$dir" || return
  find "$dir/target" -type d -name incremental -prune -exec rm -rf {} +
  [ "$(size_kb "$dir/target")" -le "$MAX_KB" ] && return
  say "кэш больше лимита, удаляю целиком (следующая проверка будет долгой)"
  wipe "$dir"
}

# Cargo считает свои крейты из разных worktree одним и тем же и сравнивает только
# время файлов: без этого шага проверка может «пройти» на чужом коде. Сторонние
# библиотеки остаются общими.
forget_local_crates() {
  local dir="$1" top="$2" names prints print name
  local h='[0-9a-f][0-9a-f][0-9a-f][0-9a-f]'
  h="$h$h$h$h"
  [ -d "$dir/target" ] || return 0
  # Пакеты без строки source в Cargo.lock лежат в самом репозитории.
  names=$(git -C "$top" ls-files -z -- '*Cargo.lock' |
    (cd "$top" && xargs -0 awk '
      function flush() { if (n != "" && !s) print n; n = ""; s = 0 }
      FNR == 1 || /^\[/ { flush() }
      /^name = / { n = $3; gsub(/"/, "", n) }
      /^source = / { s = 1 }
      END { flush() }
    ') | sort -u) || die "не смог прочитать Cargo.lock"
  prints=$(find "$dir/target" -type d -name .fingerprint -prune) ||
    die "не смог прочитать кэш"
  # Незнакомое устройство кэша (новый Cargo): безопаснее начать заново.
  if [ -z "$names" ] || [ -z "$prints" ]; then
    wipe "$dir"
    return 0
  fi
  while IFS= read -r print; do
    for name in $names; do
      # $h без кавычек: это шаблон имени.
      rm -rf "$print/$name"-$h || die "не смог обновить кэш"
    done
  done <<<"$prints"
}

# Дальше всё идёт под замком кэша.
locked_run() {
  local dir="$1" top="$2" code
  shift 2
  if [ ! -f "$dir/$MARKER" ]; then
    [ ! -e "$dir/target" ] || die "$dir/target создан не мной, не трогаю"
    : >"$dir/$MARKER" || die "не могу писать в $dir"
  fi
  ours "$dir" || die "$dir подменён ссылкой, не трогаю"

  if stale "$dir"; then
    say "кэшем не пользовались больше $MAX_DAYS дней, удаляю"
    wipe "$dir"
  fi
  enforce_limit "$dir"
  if [ "$(free_kb "$dir")" -lt "$MIN_FREE_KB" ]; then
    say "мало места на диске, удаляю общий кэш"
    wipe "$dir"
    [ "$(free_kb "$dir")" -ge "$MIN_FREE_KB" ] ||
      die "на диске меньше $((MIN_FREE_KB / 1048576)) ГБ свободно, проверку не запускаю. Освободи место."
  fi

  if [ "$(cat "$dir/owner" 2>/dev/null)" != "$top" ]; then
    forget_local_crates "$dir" "$top"
    printf '%s\n' "$top" >"$dir/owner" || die "не могу писать в $dir"
  fi
  touch "$dir/last-used"

  CARGO_TARGET_DIR="$dir/target" "$@"
  code=$?
  touch "$dir/last-used"
  # Ошибка уборки не должна подменять результат проверки.
  (enforce_limit "$dir") || true
  exit "$code"
}

case "${1:-}" in
  __run)
    shift
    locked_run "$@"
    ;;
  __prune)
    if ours "$2" && stale "$2"; then wipe "$2"; fi
    exit 0
    ;;
  --prune)
    common=$(common_dir "$(dirname "$SELF")") || exit 0
    dir=$(cache_dir "$common")
    if ours "$dir" && stale "$dir"; then
      # Занят — значит им пользуются, уберём в другой раз.
      lockf -k -s -t 0 "$dir/lock" "$SELF" __prune "$dir"
    fi
    exit 0
    ;;
esac

# --- Нужен ли этой команде общий кэш ---

# Явный выбор папки и облачная сборка — как раньше.
if [ -n "${CARGO_TARGET_DIR:-}${CARGO_BUILD_TARGET_DIR:-}${GITHUB_ACTIONS:-}" ]; then
  exec "$@"
fi

sub=""
manifest=""
expect=""
first=1
for arg in "$@"; do
  if [ "$first" = 1 ]; then
    first=0
    continue
  fi
  case "$expect" in
    manifest) manifest="$arg" expect="" && continue ;;
    profile)
      case "$arg" in release | bench) exec "$@" ;; esac
      expect=""
      continue
      ;;
    skip) expect="" && continue ;;
  esac
  case "$arg" in
    --) break ;;
    --release | -r | --target-dir | --target-dir=* | --profile=release | --profile=bench) exec "$@" ;;
    --manifest-path) expect=manifest ;;
    --manifest-path=*) manifest="${arg#*=}" ;;
    --profile) expect=profile ;;
    --color | --config | -Z | -p | --package | -j | --jobs | -F | --features | --target) expect=skip ;;
    -* | +*) ;;
    *) [ -n "$sub" ] || sub="$arg" ;;
  esac
done
case "$sub" in
  check | c | clippy | test | t) ;;
  *) exec "$@" ;;
esac

where="."
[ -z "$manifest" ] || where="$(dirname "$manifest")"
top=$(git -C "$where" rev-parse --show-toplevel 2>/dev/null) || exec "$@"
common=$(common_dir "$top") || exec "$@"
# Только этот репозиторий: чужим проектам кэш не подменяем.
[ "$common" = "$(common_dir "$(dirname "$SELF")")" ] || exec "$@"

dir=$(cache_dir "$common")
mkdir -p "$dir" ||
  die "не могу создать $dir (песочница?). Задай CARGO_TARGET_DIR вручную, если так и надо."
exec lockf -k "$dir/lock" "$SELF" __run "$dir" "$top" "$@"
