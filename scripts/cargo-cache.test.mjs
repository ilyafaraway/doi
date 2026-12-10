// node --test scripts/cargo-cache.test.mjs — настоящий cargo не запускается.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, realpathSync, rmSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const scripts = dirname(fileURLToPath(import.meta.url));
const skip = process.platform !== "darwin" && "нужен lockf из macOS";
const HASH = "0123456789abcdef";

// Заглушка: пишет, куда бы собирал, и изображает отпечатки крейтов.
const STUB = `#!/bin/bash
echo "start \${CARGO_TARGET_DIR:-default} $*" >>"$LOG"
if [ -n "\${CARGO_TARGET_DIR:-}" ]; then
  p="$CARGO_TARGET_DIR/debug/.fingerprint"
  ls "$p" 2>/dev/null | tr '\\n' ' ' >"$LOG.seen"
  mkdir -p "$p/doi-${HASH}" "$p/doi-extra-${HASH}" "$p/serde-${HASH}" "$CARGO_TARGET_DIR/debug/incremental"
  [ -z "\${FAT:-}" ] || dd if=/dev/zero of="$CARGO_TARGET_DIR/debug/incremental/x" bs=1024 count="$FAT" 2>/dev/null
fi
[ -z "\${SLOW:-}" ] || sleep "$SLOW"
echo end >>"$LOG"
exit \${CODE:-0}
`;

function fixture(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "doi-cargo-cache-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const repo = join(base, "repo");
  const bin = join(base, "bin");
  mkdirSync(join(repo, "scripts"), { recursive: true });
  mkdirSync(bin);
  for (const name of ["heavy.sh", "cargo-cache.sh"]) {
    copyFileSync(join(scripts, name), join(repo, "scripts", name));
    chmodSync(join(repo, "scripts", name), 0o755);
  }
  writeFileSync(join(bin, "cargo"), STUB, { mode: 0o755 });
  writeFileSync(
    join(repo, "Cargo.lock"),
    '[[package]]\nname = "doi"\nversion = "1"\n\n[[package]]\nname = "serde"\nversion = "1"\nsource = "registry"\n',
  );
  const git = (...args) => {
    const r = spawnSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args]);
    assert.equal(r.status, 0, String(r.stderr));
  };
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "x");
  const other = join(base, "other");
  git("worktree", "add", "-q", other);

  const log = join(base, "log");
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: base,
    LOG: log,
    DOI_CARGO_CACHE_ROOT: join(base, "cache"),
    DOI_HEAVY_LOCK_DIR: join(base, "locks"),
    DOI_CARGO_CACHE_MIN_FREE_KB: "0",
  };
  const args = (cwd, cmd) => [join(cwd, "scripts/heavy.sh"), cmd];
  const heavy = (cmd, { cwd = repo, extra = {} } = {}) => {
    const [script] = args(cwd, cmd);
    return spawnSync(script, cmd, { cwd, env: { ...env, ...extra }, encoding: "utf8", timeout: 30_000 });
  };
  const targets = () =>
    readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith("start")).map((l) => l.split(" ")[1]);
  const cache = () => {
    const [id] = readdirSync(env.DOI_CARGO_CACHE_ROOT);
    return join(env.DOI_CARGO_CACHE_ROOT, id);
  };
  const seen = () => readFileSync(`${log}.seen`, "utf8");
  return { base, repo, other, env, log, heavy, targets, cache, seen };
}

test("общий кэш на все worktree, чужие артефакты своих крейтов сбрасываются", { skip }, (t) => {
  const f = fixture(t);
  f.heavy(["cargo", "check"]);
  f.heavy(["cargo", "check"]);
  assert.match(f.seen(), /doi-0123/, "тот же worktree переиспользует всё");
  f.heavy(["cargo", "test"], { cwd: f.other });
  assert.equal(new Set(f.targets()).size, 1);
  assert.equal(f.targets()[0], join(f.cache(), "target"));
  assert.equal(f.seen().trim(), `doi-extra-${HASH} serde-${HASH}`);
});

test("явная папка, сборки и облако не меняются", { skip }, (t) => {
  const f = fixture(t);
  const mine = join(f.base, "mine");
  f.heavy(["cargo", "check"], { extra: { CARGO_TARGET_DIR: mine } });
  f.heavy(["cargo", "build"]);
  f.heavy(["cargo", "test", "--release"]);
  f.heavy(["cargo", "check", "--profile", "release"]);
  f.heavy(["cargo", "check"], { extra: { GITHUB_ACTIONS: "true" } });
  assert.deepEqual(f.targets(), [mine, "default", "default", "default", "default"]);
  assert.equal(existsSync(f.env.DOI_CARGO_CACHE_ROOT), false);
});

test("вложенный вызов и код ошибки", { skip }, (t) => {
  const f = fixture(t);
  const r = f.heavy(["cargo", "clippy"], { extra: { DOI_HEAVY_HELD: "1", CODE: "7" } });
  assert.equal(r.status, 7);
  assert.equal(f.targets()[0], join(f.cache(), "target"));
});

test("лимит и возраст удаляют только свой кэш", { skip }, (t) => {
  const f = fixture(t);
  const old = join(f.repo, "target", "keep");
  mkdirSync(old, { recursive: true });
  f.heavy(["cargo", "check"], { extra: { FAT: "2000", DOI_CARGO_CACHE_MAX_KB: "1000" } });
  assert.equal(existsSync(join(f.cache(), "target/debug/incremental")), false);
  assert.equal(existsSync(join(f.cache(), "target/debug/.fingerprint")), true);

  const past = new Date(Date.now() - 20 * 86_400_000);
  utimesSync(join(f.cache(), "last-used"), past, past);
  f.heavy(["true"]);
  assert.equal(existsSync(join(f.cache(), "target")), false);
  assert.equal(existsSync(old), true);
});

test("мало места: проверка не запускается", { skip }, (t) => {
  const f = fixture(t);
  const r = f.heavy(["cargo", "check"], { extra: { DOI_CARGO_CACHE_MIN_FREE_KB: "999999999999" } });
  assert.equal(r.status, 73);
  assert.equal(existsSync(f.log), false);
});

test("папку без своей метки не трогает", { skip }, (t) => {
  const f = fixture(t);
  f.heavy(["cargo", "check"]);
  rmSync(join(f.cache(), ".doi-cargo-cache"));
  const r = f.heavy(["cargo", "check"]);
  assert.equal(r.status, 73);
  assert.equal(existsSync(join(f.cache(), "target")), true);
});

test("два запуска идут по очереди даже из вложенных вызовов", { skip }, async (t) => {
  const f = fixture(t);
  const run = (cwd) =>
    new Promise((done) => {
      spawn(join(cwd, "scripts/heavy.sh"), ["cargo", "check"], {
        cwd,
        env: { ...f.env, SLOW: "1", DOI_HEAVY_HELD: "1" },
        stdio: "ignore",
      }).on("exit", done);
    });
  assert.deepEqual(await Promise.all([run(f.repo), run(f.other)]), [0, 0]);
  const order = readFileSync(f.log, "utf8").trim().split("\n").map((l) => l.split(" ")[0]);
  assert.deepEqual(order, ["start", "end", "start", "end"]);
});

// Настоящий cargo на крошечном крейте без зависимостей: секунды.
const noCargo = skip || (spawnSync("cargo", ["-V"]).status !== 0 && "нет cargo");
test("настоящий cargo не принимает чужую сборку за свежую", { skip: noCargo }, (t) => {
  const f = fixture(t);
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  const check = (cwd) => f.heavy(["cargo", "check", "--offline"], { cwd, extra: env }).status;
  for (const [dir, body] of [[f.repo, "1"], [f.other, '"broken"']]) {
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "Cargo.toml"), '[package]\nname = "doi"\nversion = "1.0.0"\n');
    writeFileSync(join(dir, "Cargo.lock"), 'version = 4\n\n[[package]]\nname = "doi"\nversion = "1.0.0"\n');
    writeFileSync(join(dir, "src/lib.rs"), `pub fn f() -> u8 { ${body} }\n`);
  }
  // Сломанный файл старше первой сборки: без сброса cargo счёл бы его свежим.
  utimesSync(join(f.other, "src/lib.rs"), new Date(2020, 0), new Date(2020, 0));
  assert.equal(check(f.repo), 0);
  assert.notEqual(check(f.other), 0);
  assert.equal(check(f.repo), 0);
});
