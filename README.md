# doi

Личная сборка [MonoCode](https://github.com/hardbeat920/monocode) для Mac. Это одно окно для всех агентских CLI (Claude Code, Codex, Cursor и другие), где у каждой папки проекта свой аккаунт.

**Зачем.** Есть несколько подписок: личные Claude, ChatGPT и Cursor, плюс рабочие на двух работах. Переключаться между аккаунтами и разными интерфейсами неудобно. В doi папка `fanta` всегда работает на рабочем Claude, а личные папки на личном. Переключать ничего не нужно.

Оригинал: [hardbeat920/monocode](https://github.com/hardbeat920/monocode). Исходный README автора: [docs/UPSTREAM_README.md](docs/UPSTREAM_README.md).

## Где что лежит

| Что | Где |
| --- | --- |
| Код | `~/pro/doi` |
| Копия на GitHub | [ilyafaraway/doi](https://github.com/ilyafaraway/doi), приватный, не форк |
| Установленное приложение | `/Applications/doi.app` |
| Настройки, чаты, моносы | `~/Library/Application Support/com.doi.desktop` (до декабря 2026 было `com.monocode.desktop`, там осталась копия) |

Папка весит около 2,7 ГБ. Почти всё это `target/` (около 2 ГБ, кэш сборки Rust) и `node_modules/` (около 0,5 ГБ, библиотеки). Их можно удалить, тогда первая сборка займёт около 15 минут. На GitHub они не попадают.

## Что изменено по сравнению с оригиналом

- **Аккаунт на папку.** Своя учётка Claude или Codex на каждую папку, в том числе роутер по API. Ключи лежат в macOS Keychain. Выбор в меню группы или проекта, либо в Settings → Providers → Project accounts.
- **Только локально.** Нет автообновлений, телеметрии и обращений к серверам автора.
- **Телефон через Tailscale.** Страница в браузере телефона, без Expo: [docs/phone-remote.md](docs/phone-remote.md).
- **Своё имя и иконка:** `doi`.

Полный список с файлами: [docs/FORK.md](docs/FORK.md). Журнал правок с датами: [docs/DOI_LOG.md](docs/DOI_LOG.md).

## Собрать и поставить

Обычно собирает GitHub на своём Маке, а твой Мак не грузится. Когда агент закончил правки, он спросит «Собрать?» с кнопкой **Газ**. Нажал — минут через 5 новая версия стоит в `/Applications`, остаётся перезапустить doi. Вручную то же самое: `scripts/doi-cloud-build.sh`.

Бесплатно около 200 минут сборок в месяц, одна сборка тратит около 5 минут, то есть примерно 40 сборок. Когда минуты кончатся, сборки перестанут запускаться до следующего месяца. Денег GitHub не спишет, если лимит трат в [Settings → Billing](https://github.com/settings/billing) стоит на $0 (так по умолчанию).

Собрать на своём Маке (Node.js 20+, Rust, Xcode Command Line Tools):

```bash
cd ~/pro/doi
npm install
npx tauri build --bundles app --config '{"bundle":{"createUpdaterArtifacts":false}}'
ditto target/release/bundle/macos/doi.app /Applications/doi.app
```

Первая сборка идёт 10–15 минут, следующие 1–3 минуты.

## Обновления от автора

Само ничего не подтягивается: еженедельная синхронизация выключена, чтобы не тратить бесплатные минуты. Чтобы забрать новое у автора, попросите агента сделать это по [docs/FORK.md](docs/FORK.md).

## Для агентов

Памятка для Claude, Cursor и других агентов: [AGENTS.md](AGENTS.md). Claude Code читает её через `CLAUDE.md`.
