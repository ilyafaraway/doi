#!/usr/bin/env bash
# Prepare a local sync/upstream-* branch with commits from the public upstream
# repository. This script never pushes and never opens a pull request.
# The GitHub Actions workflow publishes the result, and only to this fork.
set -euo pipefail

UPSTREAM_SLUG="hardbeat920/monocode"
UPSTREAM_URL="https://github.com/${UPSTREAM_SLUG}.git"
UPSTREAM_BRANCH="${UPSTREAM_BRANCH:-main}"
BASE_BRANCH="${BASE_BRANCH:-main}"
REMOTE_NAME="${UPSTREAM_REMOTE:-upstream}"

AUTH_STRIPPED=0
SAVED_GITHUB_AUTH=()

die() {
  echo "error: $*" >&2
  exit 1
}

normalize_url() {
  local u="${1%.git}"
  u="${u%/}"
  if [[ "$u" =~ ^([a-zA-Z][a-zA-Z0-9+.-]*)://[^@/]+@(.+)$ ]]; then
    u="${BASH_REMATCH[1]}://${BASH_REMATCH[2]}"
  fi
  printf '%s' "$u"
}

redact_url() {
  local u="$1"
  if [[ "$u" =~ ^([a-zA-Z][a-zA-Z0-9+.-]*)://[^@/]+@(.+)$ ]]; then
    printf '%s://***@%s' "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}"
    return 0
  fi
  printf '%s' "$u"
}

is_upstream_url() {
  local u expected
  u="$(normalize_url "$1")"
  expected="$(normalize_url "$UPSTREAM_URL")"
  if [[ "$u" == "$expected" ]]; then
    return 0
  fi
  [[ "$u" == *"://github.com/${UPSTREAM_SLUG}" || "$u" == *"://git@github.com/${UPSTREAM_SLUG}" || "$u" == *"@github.com:${UPSTREAM_SLUG}" ]]
}

restore_github_auth() {
  local key="http.https://github.com/.extraheader"
  local header
  [[ "$AUTH_STRIPPED" == "1" ]] || return 0
  git config --local --unset-all "$key" || true
  for header in "${SAVED_GITHUB_AUTH[@]}"; do
    git config --local --add "$key" "$header"
  done
  AUTH_STRIPPED=0
}

strip_github_auth() {
  local key="http.https://github.com/.extraheader"
  local line
  SAVED_GITHUB_AUTH=()
  while IFS= read -r line; do
    [[ -n "$line" ]] && SAVED_GITHUB_AUTH+=("$line")
  done < <(git config --local --get-all "$key" || true)
  if ((${#SAVED_GITHUB_AUTH[@]} > 0)); then
    git config --local --unset-all "$key"
    AUTH_STRIPPED=1
  fi
}

trap restore_github_auth EXIT

write_status() {
  local status="$1"
  [[ -n "${SYNC_STATUS_FILE:-}" ]] || return 0
  umask 077
  cat >"$SYNC_STATUS_FILE" <<EOF
SYNC_STATUS=${status}
SYNC_BRANCH=${branch:-}
SYNC_UPSTREAM_SHA=${upstream_sha}
SYNC_BASE_SHA=${base_sha}
EOF
}

valid_sync_branch() {
  [[ "$1" =~ ^sync/upstream-[A-Za-z0-9._/-]+$ ]] || return 1
  [[ "$1" != *..* ]] || return 1
  [[ "$1" != */ ]] || return 1
  return 0
}

cd "$(git rev-parse --show-toplevel)"

export GIT_EDITOR=true
export GIT_MERGE_AUTOEDIT=no
export GIT_TERMINAL_PROMPT=0

origin_url="$(git remote get-url origin 2>/dev/null)" || die "remote origin is not configured"
if is_upstream_url "$origin_url"; then
  die "origin points at ${UPSTREAM_SLUG}. Run this in the fork, not in the author's repository."
fi
if [[ "${GITHUB_REPOSITORY:-}" == "$UPSTREAM_SLUG" ]]; then
  die "This checkout is ${UPSTREAM_SLUG}. Refusing to continue."
fi

if [[ -f "$(git rev-parse --git-path MERGE_HEAD)" || -d "$(git rev-parse --git-path rebase-merge)" ]]; then
  die "A merge or rebase is already in progress. Finish it, or run 'git merge --abort', then retry."
fi
if [[ -n "$(git status --porcelain)" ]]; then
  die "Working tree is dirty. Commit or stash local work first. Nothing was fetched or merged."
fi

if git remote get-url "$REMOTE_NAME" >/dev/null 2>&1; then
  current_upstream="$(git remote get-url "$REMOTE_NAME")"
  if ! is_upstream_url "$current_upstream"; then
    die "remote '${REMOTE_NAME}' points at $(redact_url "$current_upstream"), not ${UPSTREAM_SLUG}. Rename that remote and rerun."
  fi
else
  git remote add "$REMOTE_NAME" "$UPSTREAM_URL"
fi

# Fetch the public repository over HTTPS and make a push to it fail locally.
git remote set-url "$REMOTE_NAME" "$UPSTREAM_URL"
git config --local --unset-all "remote.${REMOTE_NAME}.pushurl" || true
git remote set-url --push "$REMOTE_NAME" DISABLE
push_url="$(git remote get-url --push "$REMOTE_NAME")"
[[ "$push_url" == "DISABLE" ]] || die "failed to disable pushes to ${REMOTE_NAME} (got ${push_url})"

if ! git config user.email >/dev/null || ! git config user.name >/dev/null; then
  if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then
    git config user.name "github-actions[bot]"
    git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
  else
    die "git user.name and user.email are not set. Configure them and rerun. Nothing was merged."
  fi
fi

echo "Fetching ${UPSTREAM_URL} (${UPSTREAM_BRANCH}) without credentials..."
strip_github_auth
set +e
# Ignore global URL rewrites and credential helpers so this fetch stays anonymous.
# Origin is fetched afterwards with the fork's normal credentials.
GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 \
  git -c credential.helper= fetch --no-tags "$REMOTE_NAME" "$UPSTREAM_BRANCH"
fetch_rc=$?
set -e
restore_github_auth
[[ "$fetch_rc" -eq 0 ]] || die "Could not fetch ${UPSTREAM_URL}. Nothing was merged and nothing was pushed."

if [[ -n "${GITHUB_ACTIONS:-}" ]]; then
  git fetch --no-tags origin "$BASE_BRANCH"
else
  git fetch --no-tags origin "$BASE_BRANCH" || echo "warning: could not refresh origin/${BASE_BRANCH}; using the local branch" >&2
fi

if git show-ref --verify --quiet "refs/remotes/origin/${BASE_BRANCH}"; then
  base_ref="origin/${BASE_BRANCH}"
else
  base_ref="$BASE_BRANCH"
fi
git rev-parse --verify "$base_ref" >/dev/null || die "Cannot find base branch ${BASE_BRANCH}"

base_sha="$(git rev-parse "$base_ref")"
upstream_sha="$(git rev-parse "${REMOTE_NAME}/${UPSTREAM_BRANCH}")"
branch=""

if git merge-base --is-ancestor "$upstream_sha" "$base_sha"; then
  write_status "up-to-date"
  echo "Already up to date. ${base_ref} contains ${UPSTREAM_SLUG}@${upstream_sha}."
  exit 0
fi

if [[ -n "${SYNC_BRANCH:-}" ]]; then
  branch="$SYNC_BRANCH"
  valid_sync_branch "$branch" || die "SYNC_BRANCH must look like sync/upstream-YYYY-MM-DD"
  git fetch --no-tags origin "refs/heads/${branch}:refs/remotes/origin/${branch}" || die "Could not fetch origin/${branch}"
  if git merge-base --is-ancestor "$upstream_sha" "origin/${branch}"; then
    write_status "already-synced"
    echo "Branch ${branch} already contains ${UPSTREAM_SLUG}@${upstream_sha}."
    exit 0
  fi
  git checkout -B "$branch" "origin/${branch}"
else
  date_utc="$(date -u +%Y-%m-%d)"
  short="$(git rev-parse --short=7 "$upstream_sha")"
  candidate="sync/upstream-${date_utc}"
  branch="$candidate"
  n=0
  while git show-ref --verify --quiet "refs/heads/${branch}" || git ls-remote --exit-code origin "refs/heads/${branch}" >/dev/null 2>&1; do
    n=$((n + 1))
    if ((n > 5)); then
      die "Could not find a free branch name starting with ${candidate}"
    fi
    branch="${candidate}-${n}-${short}"
  done
  valid_sync_branch "$branch" || die "internal error: invalid branch name ${branch}"
  git checkout -b "$branch" "$base_ref"
fi

if git merge --no-edit --no-ff "${REMOTE_NAME}/${UPSTREAM_BRANCH}"; then
  write_status "merged"
  cat <<EOF
Merged ${UPSTREAM_SLUG}@${upstream_sha} into ${branch}.
Nothing was pushed. Open a pull request into ${BASE_BRANCH} on this fork, or let GitHub Actions do that.
Do not push to ${UPSTREAM_SLUG}.
EOF
  exit 0
fi

mapfile -t conflict_files < <(git diff --name-only --diff-filter=U | LC_ALL=C sort)
if ((${#conflict_files[@]} == 0)); then
  die "The merge failed before any conflicting files were recorded. Nothing was pushed."
fi

if [[ -n "${SYNC_CONFLICTS_FILE:-}" ]]; then
  printf '%s\n' "${conflict_files[@]}" >"$SYNC_CONFLICTS_FILE"
fi
write_status "conflict"

{
  echo "Merge stopped with conflicts on ${branch}. Nothing was pushed."
  echo "Conflicting files:"
  printf '  %s\n' "${conflict_files[@]}"
  cat <<EOF

The repository is in the middle of the merge. Keep the fork's customizations
(per-folder accounts, local-only mode, remote access) and take the author's
changes everywhere else. During this merge, "ours" is the fork and "theirs"
is ${UPSTREAM_SLUG}.

  git add <resolved-files>
  git commit
  git push origin ${branch}

Then open a pull request into ${BASE_BRANCH} on this fork only.

To abandon this attempt:

  git merge --abort
  git checkout ${BASE_BRANCH}
  git branch -D ${branch}
EOF
} >&2

exit 2
