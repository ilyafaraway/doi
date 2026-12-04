#!/usr/bin/env bash
# Publish the branch prepared by sync-upstream.sh.
# Pushes only refs/heads/sync/upstream-* to origin. Never pushes to upstream.
# Runs in GitHub Actions (GITHUB_ACTIONS=true) with the default GITHUB_TOKEN.
set -euo pipefail

UPSTREAM_SLUG="hardbeat920/monocode"
BASE_BRANCH="${BASE_BRANCH:-main}"

die() {
  echo "error: $*" >&2
  exit 1
}

is_upstream_url() {
  local u="${1%.git}"
  u="${u%/}"
  if [[ "$u" =~ ^([a-zA-Z][a-zA-Z0-9+.-]*)://[^@/]+@(.+)$ ]]; then
    u="${BASH_REMATCH[1]}://${BASH_REMATCH[2]}"
  fi
  [[ "$u" == *"://github.com/${UPSTREAM_SLUG}" || "$u" == *"://git@github.com/${UPSTREAM_SLUG}" || "$u" == *"@github.com:${UPSTREAM_SLUG}" ]]
}

valid_sync_branch() {
  [[ "$1" =~ ^sync/upstream-[A-Za-z0-9._/-]+$ ]] || return 1
  [[ "$1" != *..* ]] || return 1
  [[ "$1" != */ ]] || return 1
  return 0
}

read_status_value() {
  local key="$1"
  local file="$2"
  local value
  value="$(awk -F= -v key="$key" '$1 == key { print substr($0, index($0, "=") + 1); exit }' "$file")"
  printf '%s' "$value"
}

cd "$(git rev-parse --show-toplevel)"

[[ "${GITHUB_ACTIONS:-}" == "true" ]] || die "sync-upstream-publish.sh only runs inside GitHub Actions. Locally, review the branch from sync-upstream.sh and push it to this fork yourself."
[[ -n "${SYNC_STATUS_FILE:-}" && -f "$SYNC_STATUS_FILE" ]] || die "SYNC_STATUS_FILE is missing. Run scripts/sync-upstream.sh first."

sync_rc="${1:-}"
[[ "$sync_rc" == "0" || "$sync_rc" == "2" ]] || die "unexpected sync exit code: ${sync_rc}"

SYNC_STATUS="$(read_status_value SYNC_STATUS "$SYNC_STATUS_FILE")"
SYNC_BRANCH="$(read_status_value SYNC_BRANCH "$SYNC_STATUS_FILE")"
SYNC_UPSTREAM_SHA="$(read_status_value SYNC_UPSTREAM_SHA "$SYNC_STATUS_FILE")"
SYNC_BASE_SHA="$(read_status_value SYNC_BASE_SHA "$SYNC_STATUS_FILE")"

case "$SYNC_STATUS" in
  up-to-date | already-synced | merged | conflict) ;;
  *) die "unknown sync status: ${SYNC_STATUS}" ;;
esac
[[ "$SYNC_UPSTREAM_SHA" =~ ^[0-9a-f]{7,40}$ ]] || die "bad upstream sha"
[[ "$SYNC_BASE_SHA" =~ ^[0-9a-f]{7,40}$ ]] || die "bad base sha"
if [[ "$SYNC_STATUS" != "up-to-date" ]]; then
  valid_sync_branch "$SYNC_BRANCH" || die "refusing to publish branch '${SYNC_BRANCH}'"
fi

REPO="${REPO:-${GITHUB_REPOSITORY:-}}"
[[ "$REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || die "unexpected repository name"
[[ "$REPO" != "$UPSTREAM_SLUG" ]] || die "refusing to publish: repository is ${UPSTREAM_SLUG}"

origin_url="$(git remote get-url origin)"
if is_upstream_url "$origin_url"; then
  die "origin points at ${UPSTREAM_SLUG}. Refusing to push."
fi
push_url="$(git remote get-url --push upstream 2>/dev/null || true)"
[[ "$push_url" == "DISABLE" ]] || die "upstream push URL is '${push_url:-missing}', expected DISABLE"

# A push to upstream must fail in this process, before any network write.
if git push --dry-run upstream "$BASE_BRANCH" >/tmp/sync-upstream-push-check.txt 2>&1; then
  die "upstream accepted a push. Aborting."
fi

note() {
  echo "$*"
  if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
    echo "$*" >>"$GITHUB_STEP_SUMMARY"
  fi
}

warn() {
  echo "::warning title=Обновление автора::$*"
  note "$*"
}

extract_prompt() {
  awk '
    /<!-- AGENT_PROMPT_START -->/ { show = 1; next }
    /<!-- AGENT_PROMPT_END -->/ { show = 0 }
    show { print }
  ' docs/FORK.md
}

sha_mentioned() {
  local number="$1"
  local blob
  blob="$(gh issue view "$number" --repo "$REPO" --json body --jq .body)"
  blob+=$'\n'
  blob+="$(gh api --paginate "repos/${REPO}/issues/${number}/comments" --jq '.[].body')"
  grep -F "$SYNC_UPSTREAM_SHA" <<<"$blob" >/dev/null
}

open_sync_pr_number() {
  gh pr list --repo "$REPO" --base "$BASE_BRANCH" --head "$SYNC_BRANCH" --state open \
    --json number --jq '.[0].number // empty'
}

ensure_pr() {
  local existing title body_file count subjects
  existing="$(open_sync_pr_number || true)"
  if [[ -n "$existing" ]]; then
    note "Pull request #${existing} for ${SYNC_BRANCH} is already open."
    return 0
  fi

  title="Обновление от автора (${SYNC_BRANCH#sync/upstream-})"
  body_file="$(mktemp)"
  count="$(git rev-list --count "${SYNC_BASE_SHA}..${SYNC_UPSTREAM_SHA}")"
  subjects="$(git log --format='%h %s' "${SYNC_BASE_SHA}..${SYNC_UPSTREAM_SHA}" | head -n 20 | sed 's/#/＃/g')"
  cat >"$body_file" <<EOF
Это обновление из публичного репозитория автора [\`${UPSTREAM_SLUG}\`](https://github.com/${UPSTREAM_SLUG}). В репозиторий автора ничего не отправлялось.

- Ветка: \`${SYNC_BRANCH}\`
- Коммит автора: \`${SYNC_UPSTREAM_SHA}\`
- Ваш \`${BASE_BRANCH}\` на момент слияния: \`${SYNC_BASE_SHA}\`
- Новых коммитов автора: ${count}

Если Git смог совместить файлы сам, этот запрос можно принимать: в нём обновление автора поверх ваших доработок, которые уже лежат в \`${BASE_BRANCH}\`. Сомневаетесь — вставьте агенту текст из [docs/FORK.md](https://github.com/${REPO}/blob/${BASE_BRANCH}/docs/FORK.md).

Проверки GitHub на запрос, который открыл встроенный токен, часто не стартуют сами. Это ограничение GitHub, а не ошибка слияния. Чтобы запустить их, закройте запрос и откройте его снова вручную, либо попросите агента сделать пустой коммит в эту ветку.

Коммиты автора:

\`\`\`
${subjects}
\`\`\`
EOF
  gh pr create --repo "$REPO" --base "$BASE_BRANCH" --head "$SYNC_BRANCH" --title "$title" --body-file "$body_file"
  rm -f "$body_file"
}

push_sync_branch() {
  local current
  current="$(git rev-parse --abbrev-ref HEAD)"
  [[ "$current" == "$SYNC_BRANCH" ]] || die "HEAD is ${current}, expected ${SYNC_BRANCH}. Nothing was pushed."
  [[ "$SYNC_BRANCH" != "$BASE_BRANCH" ]] || die "refusing to push ${BASE_BRANCH}"
  git push origin "HEAD:refs/heads/${SYNC_BRANCH}"
}

report_conflicts() {
  local conflicts prompt body_file numbers number pr_number
  if [[ -n "${SYNC_CONFLICTS_FILE:-}" && -f "$SYNC_CONFLICTS_FILE" ]]; then
    conflicts="$(cat "$SYNC_CONFLICTS_FILE")"
  else
    conflicts="$(git diff --name-only --diff-filter=U || true)"
  fi
  [[ -n "$conflicts" ]] || conflicts="(список файлов пуст — запустите scripts/sync-upstream.sh локально, он покажет файлы)"
  prompt="$(extract_prompt || true)"

  if [[ -f "$(git rev-parse --git-path MERGE_HEAD)" ]]; then
    git merge --abort
  fi

  body_file="$(mktemp)"
  cat >"$body_file" <<EOF
Автоматическое слияние с автором остановилось: одни и те же файлы изменены и у вас, и у автора. В \`${BASE_BRANCH}\` ничего не попало. В репозиторий автора ничего не отправлялось.

- Коммит автора: \`${SYNC_UPSTREAM_SHA}\`
- Ваш \`${BASE_BRANCH}\`: \`${SYNC_BASE_SHA}\`
- Ветка попытки: \`${SYNC_BRANCH}\`

Файлы с конфликтом:

\`\`\`
${conflicts}
\`\`\`

Вставьте агенту в Cursor текст ниже. Он заново запустит слияние, сохранит ваши доработки и откроет запрос в \`${BASE_BRANCH}\` этого форка.

${prompt}
EOF

  pr_number="$(open_sync_pr_number || true)"
  if [[ -n "$pr_number" ]]; then
    if sha_mentioned "$pr_number"; then
      warn "Конфликт уже описан в запросе #${pr_number}. Новое обновление не слито."
      rm -f "$body_file"
      return 0
    fi
    gh pr comment "$pr_number" --repo "$REPO" --body-file "$body_file"
    warn "Конфликт с автором. Подробности в запросе #${pr_number}. Обновление не слито."
    rm -f "$body_file"
    return 1
  fi

  numbers="$(gh issue list --repo "$REPO" --state open --limit 30 --json number,title \
    --jq '.[] | select(.title | startswith("[upstream-sync]")) | .number')"
  if [[ -n "$numbers" ]]; then
    number="$(head -n 1 <<<"$numbers")"
    if sha_mentioned "$number"; then
      warn "Конфликт уже описан в issue #${number}. Новое обновление не слито."
      rm -f "$body_file"
      return 0
    fi
    gh issue comment "$number" --repo "$REPO" --body-file "$body_file"
    warn "Конфликт с автором. Подробности в issue #${number}. Обновление не слито."
    rm -f "$body_file"
    return 1
  fi

  gh issue create --repo "$REPO" --title "[upstream-sync] Конфликт с обновлением автора" --body-file "$body_file"
  rm -f "$body_file"
  warn "Конфликт с автором. Открыто issue со списком файлов и текстом для агента. Обновление не слито."
  return 1
}

case "$SYNC_STATUS" in
  up-to-date)
    [[ "$sync_rc" == "0" ]] || die "status is up-to-date but sync exited ${sync_rc}"
    note "Новых коммитов автора нет (${SYNC_UPSTREAM_SHA})."
    ;;
  already-synced)
    [[ "$sync_rc" == "0" ]] || die "status is already-synced but sync exited ${sync_rc}"
    note "Ветка ${SYNC_BRANCH} уже содержит коммит автора ${SYNC_UPSTREAM_SHA}."
    ensure_pr
    ;;
  merged)
    [[ "$sync_rc" == "0" ]] || die "status is merged but sync exited ${sync_rc}"
    push_sync_branch
    ensure_pr
    note "Открыт или обновлён запрос на принятие ветки ${SYNC_BRANCH}."
    ;;
  conflict)
    [[ "$sync_rc" == "2" ]] || die "status is conflict but sync exited ${sync_rc}"
    report_conflicts
    ;;
esac
