# Форк MonoCode

Это ваша копия программы [MonoCode](https://github.com/hardbeat920/monocode). Автор продолжает свою версию в `hardbeat920/monocode`. Вы меняете свою копию отдельными задачами для агента. Этот файл описывает, как забирать обновления автора и не терять свои.

> **Сейчас автосинхронизация выключена.** Репозиторий стал приватным (`ilyafaraway/doi`), и workflow «Обновления автора» выключен, чтобы не тратить бесплатные минуты (Actions включены только ради облачной сборки doi). Поэтому разделы «Что происходит само» и про еженедельный запрос ниже пока не работают. Обновления автора забираем вручную: отдайте агенту блок «Текст для агента» в конце файла. Подробнее в [DOI_LOG.md](DOI_LOG.md).

Когда Actions включены, всё работает так. Раз в неделю GitHub сам проверяет, появилось ли новое у автора. Если появилось и файлы не столкнулись, он открывает запрос на принятие (pull request). Вам остаётся нажать **Merge**. Если файлы столкнулись, он открывает задачу (issue) с готовым текстом для агента.

## Какие ветки

- `main` — ваша версия. Здесь живут ваши доработки и уже принятые обновления автора. Сюда никто не коммитит обновление автора напрямую.
- `sync/upstream-ГГГГ-ММ-ДД` — временная ветка с обновлением автора. Из неё открывается запрос в `main`. После принятия ветка больше не нужна.
- Репозиторий автора не ваша ветка. Туда ничего не отправляется: ни коммитов, ни запросов, ни задач.

Пока открыт один запрос на обновление, следующий запуск дописывает новые коммиты автора в ту же ветку, а не плодит второй запрос.

## Что происходит само (когда Actions включены)

Каждый понедельник утром по UTC, и в любой момент вручную:

1. Откройте вкладку **Actions** в этом репозитории.
2. Слева выберите **Обновления автора**.
3. Справа нажмите **Run workflow**, затем зелёную кнопку.

Дальше возможны три исхода.

- **Новых коммитов нет.** Запрос не появится. Делать ничего не нужно.
- **Обновление совместилось.** Появится запрос с заголовком «Обновление от автора». Откройте его и нажмите **Merge**. В `main` ляжет версия автора вместе с вашими уже принятыми доработками.
- **Одни и те же файлы изменены у вас и у автора.** Запрос с поломанными файлами не создаётся, чтобы его нельзя было случайно принять. Появится issue с заголовком `[upstream-sync] Конфликт с обновлением автора`. Внутри список файлов и текст для агента.

Проверки (CI) на автоматически открытом запросе часто не запускаются: так устроен встроенный токен GitHub. На слияние это не влияет. Если хотите увидеть проверки, закройте запрос и откройте его снова сами, либо попросите агента сделать пустой коммит в ветку `sync/upstream-…`.

## Чего не делать

- Не нажимайте на странице репозитория кнопку **Sync fork**, особенно если там есть слово **Discard**. Так можно стереть ваши доработки.
- Не пушьте в `hardbeat920/monocode` и не открывайте там запросы. Автор эти правки не ждёт.
- Не принимайте запрос, в котором GitHub пишет, что есть конфликты. Сначала отдайте его агенту.

## Доработки владельца

Скрипт синхронизации не хранит список ваших файлов. Агент находит их сам: это коммиты, которые есть в вашем `main` и которых нет у автора.

Когда агент добавляет доработку, он дописывает одну строку в таблицу.

| Доработка | Где лежит | Зачем |
| --- | --- | --- |
| Аккаунты на каждую папку | `src/features/providers/model/providerAccounts.ts`, `src-tauri/src/provider_router.rs` | Свой Claude/Codex на папку. Роутер по API, ключи в macOS Keychain. |
| Выбор модели и глубины размышления | `src/features/sessions/ui/Composer.tsx`, `src/features/sessions/ui/ModelPicker.tsx`, `src/integrations/harness/providers/codex/codexCatalog.ts` | В чате Claude/Codex отдельные кнопки модели и глубины. Fast переключается сверху в меню глубины. Список Codex загружается для аккаунта чата. |
| Только локально | `src/shared/localOnly.ts`, `src-tauri/src/local_only.rs`, `crates/doi-core/src/local_only.rs` | Приложение не ходит к серверам автора. |
| Телефон через Tailscale | `src-tauri/src/phone_remote.rs`, `docs/phone-remote.md` | Страница в браузере телефона. Без Expo и без сервера автора. |
| Mobile-пэйринг и Phone via Tailscale спрятаны и выключены (2026-12-06) | `src-tauri/src/lib.rs`, `src/features/mobile/hooks/useMobileWorkspace.ts`, `src/features/phone-remote/hooks/usePhoneRemote.ts`, `src/features/settings/ui/SettingsView.tsx`, `src/features/settings/model/settings.ts` | По просьбе владельца: обе функции про телефон не видны и не работают (код не удалён, легко включить обратно). |
| Синхронизация с автором | `.github/workflows/sync-upstream.yml`, `scripts/sync-upstream.sh` | Раз в неделю на GitHub, не на Mac. Сейчас выключена вместе с Actions. |
| Имя и иконка doi | `src-tauri/tauri.conf.json`, `src-tauri/Info.plist`, `src-tauri/icons/` | Своё название и иконка в Dock. Каталог `Assets.car` автора отключён. |
| Облачная сборка | `.github/workflows/doi-build.yml`, `scripts/doi-cloud-build.sh` | Собирает doi.app на Маке GitHub по кнопке «Газ». Остальные workflow выключены поштучно. |
| Аккаунт в строке провайдера | `src/features/settings/ui/SettingsView.tsx` (`FolderAccountSelect`) | Выбор личного или рабочего аккаунта на группу или проект в Settings → Providers → Project accounts. |
| Аккаунт на группу проектов | `src/features/providers/model/providerAccounts.ts`, `src/features/projects/ui/groupProviderMenu.ts`, `src/features/projects/ui/folderProviderMenu.ts`, `src/app/shell/useProjectMenu.tsx`, `src/features/settings/ui/SettingsView.tsx` | Группе можно назначить аккаунт (правой кнопкой по группе, или в Settings → Providers → Project accounts, где видны сразу все группы и проекты). Новый проект без своего выбора наследует его, а не глобальный дефолт. |
| MCP по пространствам (профили убраны 2026-12-10) | `src/features/spaces/model/mcpPolicy.ts`, `policyMigration.ts`, `src/features/settings/ui/McpRegistrySettings.tsx`, `src/features/settings/model/mcpAccess.ts`, `src-tauri/src/mcp_access.rs`, пометки `doi fork` в `src-tauri/src/harness.rs` (`harness_spawn`), `src/integrations/harness/core/child.ts`, `registry.ts` (`mcpAccessChanged`) | Подключения добавляются в doi один раз (конфиги в Keychain), пространство отмечает свои. Claude Code и Codex видят только их. |
| Без глобального дефолта | `src/features/providers/model/providerAccounts.ts`, `src/features/sessions/model/projectProviders.ts`, `src/features/projects/ui/groupProviderMenu.ts`, `src/features/projects/ui/folderProviderMenu.ts`, `src/app/App.tsx` (`doi fork`) | Агент и аккаунт выбираются на группу/проект, в списке только установленные агенты. Проект без выбора не запускает чат. Глобальный аккаунт остался только для `~` (моносы). |
| Свой идентификатор | `src-tauri/tauri.conf.json`, `src-tauri/src/bundle_migration.rs`, `DEV_BUNDLE_ID` в `src-tauri/src/macos.rs` | `com.doi.desktop` вместо `com.monocode.desktop`. При первом запуске копирует старые данные. |
| Данные под именем doi (2026-12-06) | `session_store.rs` (`doi.db`), `src/migrateLegacyStorage.ts` и `src/shared/lib/legacyStorageKeys.ts` (ключи `doi.`/`doi:`, импорт первым в трёх `main`), `index.html`, `provider_router.rs`, `mobile_access.rs`, `checkpoint/turn.rs`, `codex_mono_store.rs` | Старые `monocode`-данные копируются под новое имя, старые не удаляются. При слиянии с автором его новые ключи `"monocode.…"` переименовать в `"doi.…"`. |
| Без иконки моносов в меню | `src-tauri/src/mono_chat.rs`, `src/features/settings/ui/SettingsView.tsx` | Иконка в строке меню macOS всегда скрыта. |
| Телеграм на моно | `src-tauri/src/telegram.rs`, `src/features/telegram/`, `src/features/monos/ui/MonoSettingsDialog.tsx` (раздел «Telegram») | Любому моно можно дать свой бот (токен в Keychain, кладёт владелец сам в Терминале). Без вебхука: long polling. Сообщения из Telegram идут в чат моно, ответ — обратно в тот же бот. Фото и любые документы (с подписью и без, включая ZIP, неизвестные форматы и файлы без расширения) из уже привязанной лички приходят в чат обычными вложениями, без открытия и распаковки; кружки, голосовые, стикеры и GIF не принимаются. |
| Телеграм: источник и доставка ответа (2026-12-10) | `src/features/telegram/` (`telegramFormat.ts`, `telegramReply.ts`, `useTelegramBridge.ts`), `src/features/monos/model/monoMessageSource.ts`, `send_parts`/`telegram_send` в `src-tauri/src/telegram.rs`, `canSteer: false` и без таймаута хода в `src/integrations/harness/providers/hermes/`, пометки `doi fork` в `App.tsx`, `messageQueue.ts`, `sessionStore.ts`, `session.ts`, `apply.ts`, `monoFiles.ts` | Сообщение из Telegram помечено источником (видит модель, не видно в чате, переживает очередь и перезапуск). В Telegram уходит только ответ на сообщение оттуда и отчёты о готовых тредах, с форматированием Telegram и разбивкой длинного текста. Ошибки отправки видны в чате Моно. Hermes берёт следующее сообщение после текущего хода, а не посреди него. |
| Телеграм: файл от моно (2026-12-10) | `telegram_send_file` в `src-tauri/src/telegram.rs`, `telegram.sendFile` в `src-tauri/src/control_cli.rs` и `src/features/agent-app/model/agentApp.ts`, пометка `doi fork` в `App.tsx` | Моно отправляет локальный файл (с подписью или без) в уже привязанную личку своего бота командой `app telegram.sendFile`. Получателя выбрать нельзя. Папки с ключами и входами, пустые файлы и всё больше 50 МБ отклоняются. Ошибки возвращаются моно, при неизвестном исходе файл повторно не отправляется. |
| Inbox по группе проектов в Contexts (2026-12-06) | `src/features/inbox/model/inboxScopeGroup.ts`, `src/features/projects/model/projectScope.ts` (`inProjectGroupScope`), `src/features/inbox/hooks/useInboxUnseen.ts`, `src/features/inbox/ui/InboxView.tsx`, `src/app/App.tsx` | В виде Contexts у Inbox свой свитчер групп («All» по умолчанию + любая группа проектов), независимый от того, какая группа открыта в сайдбаре. В Focused и Classic Inbox работает как раньше (один проект / всё сразу). |
| Вид Contexts | `src/features/settings/model/contextsLayout.ts`, `src/app/shell/ContextsSidebar.tsx` | Focused с переключением по группам проектов. Settings → Layout → Contexts. |
| Вид Mono (пространства) | `src/features/settings/model/monoLayout.ts`, `src/features/spaces/model/spaces.ts`, `src/app/shell/MonoSpacesSidebar.tsx`, пометки `doi fork: Mono layout` в `Sidebar.tsx`, `TitleBar.tsx`, `SettingsView.tsx`, `App.tsx` | Focused с пустым сайдбаром: внизу переключатель пространств (работа или своё), у каждого свои группы проектов и свой моно, его чат открывается в основной области. Settings → Layout → Mono, по умолчанию выключено.  Сводка: `docs/MONO_SPACES.md`. |
| Провайдеры пространства (Mono) | `spaces.ts`, `spaceProviders.ts`, `SpaceSettings.tsx`, `ModelPicker.tsx`, `App.tsx` | В Providers & Accounts пространства переключателями отмечаются подключённые агенты и отдельные аккаунты Claude/Codex. Выключенное скрыто в выборе модели и не запускает чат; всё выключено — в пространстве ничего не запускается. |
| Правила пространства | `src/features/spaces/model/spaceProviders.ts` (одна проверка запуска), `spaces.ts`, `SpaceSettings.tsx`, `providerAccounts.ts` (`inheritedProviderAccountId`), пометки `doi fork` в `App.tsx`, `agentApp.ts`, `claudeText.ts`, `codexText.ts` | Агент и аккаунт по умолчанию и список разрешённого у пространства; действуют на чаты, Моно, задачи по расписанию и служебные запросы во всех видах. Кончилась подписка — тред сам переходит на другую разрешённую (`autoSwitch.ts`). |
| Hermes для Моноса по пространствам | `src/features/spaces/model/spaces.ts`, `src/features/spaces/ui/SpaceSettings.tsx` | В Settings → Spaces → пространство → Accounts можно отключить Hermes для Моноса и выбрать модель в его чате. |
| Переписка с Моно без плашки имени и аватара | `src/features/sessions/ui/AgentTranscript.tsx` | В переписке остаётся индикатор выполнения. |
| Кнопка запущенных сессий | `src/features/notifications/ui/ResourcePressureNotice.tsx` | Серая иконка внизу вместо жёлтой плашки High usage, открывает список сессий. |
| Очередь тяжёлых проверок (2026-12-10) | `scripts/heavy.sh`, `vitest.config.ts`, раздел «Лёгкие проверки» в `AGENTS.md` | Агенты запускают tsc/vitest/cargo через общую очередь: максимум две проверки разом, cargo один, тесты на 3 потоках из 8. Чтобы десятки агентов не грели Мак. |
| Общий Cargo-кэш с автоуборкой (2026-12-10) | `scripts/cargo-cache.sh` (+ `.test.mjs`), `scripts/heavy.sh`, cargo-команды в `package.json` | Проверки из всех worktree пишут в одну папку `~/Library/Caches/doi-cargo`, а не плодят `target/` по 3–4 ГБ. Лимит 12 ГБ, 14 дней без дела, не меньше 8 ГБ свободных. Сборки и облако не затронуты. |
| Интерфейс из папки (быстрые правки UI) | `src-tauri/src/ui_override.rs`, `src-tauri/src/lib.rs` (`set_assets`), `scripts/doi-ui-update.sh`, очистка в `scripts/doi-cloud-build.sh` | Если в `~/Library/Application Support/com.doi.desktop/ui-override` лежит собранный интерфейс, doi берёт его вместо встроенного. Правка только `src/` = `doi-ui-update.sh` (1–2 мин) и View → Reload, без полной сборки. |
| Своя иконка приложения | `src-tauri/src/app_icon.rs`, `AppIconRow` в `SettingsView.tsx` | Settings → General → App icon: любая PNG/JPEG как иконка в Dock, ставится при каждом запуске; Reset возвращает стандартную. |
| HTML как сайт, PDF как документ | `src-tauri/src/file_preview.rs`, `src/features/files/ui/WebFilePreview.tsx`, правки `doi fork` в `FileEditor.tsx`, `FilePane.tsx`, `filePreview.ts`, `tauri.conf.json` (`frame-src`) | В эксплорере `.html` открывается страницей (кнопка Source для кода), `.pdf` — встроенным просмотрщиком macOS. |
| Файлы из чата — своей вкладкой | `src/features/search/model/search.ts` (`topTab`, `chatFileOpener`), `AgentTranscript.tsx`, `onOpenFile` в `App.tsx`, `isFilesOnlyTab` в `workspace/model/layout.ts`, `workspace/model/chatFileHome.ts` (проект вкладки) | Ссылка на файл в любом чате (и у Моно) всегда открывает верхнюю вкладку с именем файла, повторный клик переходит в неё. Пустая сессия, которой не было на панели, рядом с файлом не всплывает (`asked`/`underneath`). |
| Таблицы Excel в эксплорере | `src-tauri/src/spreadsheet_preview.rs` (крейт `calamine`), `src/features/files/ui/SpreadsheetFileView.tsx`, оформление `.xlsx`: `src/features/files/model/xlsx.ts`, `xlsxFormat.ts`, `ui/XlsxSheetGrid.tsx`, правки `doi fork` в `FilePane.tsx`, `filePreview.ts` | `.xlsx`, `.xls`, `.ods` открываются таблицей только для чтения, листы переключаются внизу. `.xlsx` выглядит как в файле (заливки, шрифты, проценты, валюта, переносы), лист всегда белый. |
| Все подписки внизу (2026-12-08) | `src/app/shell/UsageFooter.tsx` (`allAccounts`), `src/app/shell/UsageProviderChip.tsx` (`label`, `highlighted`, `compact`), `src/app/App.tsx` | В нижней полоске лимиты всех вошедших аккаунтов Claude и Codex подряд, аккаунт текущего чата с подложкой. Клик по другой подписке переносит этот же чат на неё (`onSwitchChatAccount` в `App.tsx`), настройку папки не трогает. |
| Вкладки по тредам | `src/features/workspace/model/threadTabs.ts`, пометки `doi fork` в `src/app/App.tsx`, `SettingsView.tsx`, `settings.ts` | Сверху только открытый тред и то, что из него открыто. Settings → General → Top tabs per thread. |
| Токены Inbox в Keychain | `src-tauri/src/integration_secrets.rs`, пометки `doi fork` в `linear.rs`, `gitlab.rs`, `jira.rs`, `azure_devops.rs`, `lib.rs` | Ключи Linear, GitLab, Jira, Azure DevOps лежат в связке ключей macOS (`com.doi.desktop.integrations`), в файлах только адреса и почта. Старые файлы переносятся сами при запуске. |
| Один список агентов и аккаунтов | `src/features/settings/ui/SettingsView.tsx` (`ProviderAccountsSettings`, `ProvidersPage`, пометки `doi fork`), `src/features/settings/model/settings.ts` | Settings → Providers: одна карточка на агента (модель, показ в списке, аккаунты внутри). Неустановленные спрятаны под «Show N more». Нет «Use by default» и переключателя Global/проект. |
| Суб-треды | `src/features/sessions/model/session.ts` (`subThreadParentId`, `newSubThreadSession`), `src/features/sessions/data/sessionStore.ts`, `src-tauri/src/session_store.rs`, пометки в `src/app/shell/Sidebar.tsx` (`groupSubThreads`, `mergeStartedGroups`), `src/app/App.tsx` (`onCreateSubThread`) | Пункт меню треда «Split into sub-thread»: создаёт дочерний тред того же проекта/агента, он виден в сайдбаре с отступом под родителем и архивируется отдельно. |
| Список проектов на opt-стрелки (Contexts) | `src/features/workspace/model/tabKeys.ts`, пометки `doi fork` в `src/app/App.tsx`, `src/app/shell/Sidebar.tsx`, `src/app/shell/ContextsSidebar.tsx`, `src/app/shell/UsageFooter.tsx` | В виде Contexts: ⌥← открывает список групп и проектов (стрелки вверх/вниз выбирают, Enter открывает), ⌥→ или Escape закрывает список без выбора. Те же действия — двумя кнопками в нижней строке. |
| Постоянная подпись | `scripts/doi-cloud-build.sh` | После облачной сборки doi переподписывается локальным сертификатом Apple Development, чтобы macOS не сбрасывала разрешения (диск, Музыка и т.д.) после каждого обновления. |
| Подписки для тредов Моно | `src/features/providers/model/accountPriority.ts`, `src/features/monos/model/monoAccountRoute.ts`, `src/app/model/accountPool.ts`, `src/features/monos/ui/MonoAccountPriority.tsx`, пометки `doi fork` в `agentApp.ts`, `App.tsx`, `control_cli.rs`, `monoFiles.ts`, `harness.rs` | Settings → Monos → «Subscriptions for Mono threads»: один порядок для всех Моно (по умолчанию Claude im → Claude eg → Codex im), в пределах разрешённого пространством. Тред берёт первую с неисчерпанным лимитом и продолжает на следующей, когда лимит кончился. Моно может назвать аккаунт (`accountId` в `sessions.start`/`sessions.send`, список — `accounts.list`): тогда только он или понятный отказ. |
| Проект нового треда (Mono) | `src/features/spaces/model/spaces.ts` (`newThreadCwd`), пометки `doi fork` в `src/app/App.tsx`, `src/features/sessions/ui/SessionPane.tsx`, `src/features/workspace/ui/PaneTree.tsx` | В виде Mono пустой тред показывает выбор проекта (только проекты пространства); ⌘T начинает в последнем проекте пространства. |
| Yab на пространство | `src-tauri/src/yab_mcp.rs` (команда `doi yab-mcp <пространство>`), поле `yab_space` в `src-tauri/src/mcp_access.rs`, `yabSpace` в `src/features/spaces/model/spaces.ts` и `src/features/settings/model/mcpAccess.ts`, `SpaceYabSettings` в `src/features/spaces/ui/SpaceSettings.tsx` | Settings → Spaces → пространство → MCP → «Yab browser»: Claude Code и Codex в проектах пространства ходят в браузер Yab только в выбранном пространстве Yab. Чужие пространства, свои вкладки, почта, календарь, сообщения, история, закладки, память и настройки Yab закрыты. |
| Список Mono по статусам | `src/features/spaces/model/monoWorkList.ts`, `src/features/spaces/ui/MonoWorkBadges.tsx`, пометки `doi fork` в `src/app/shell/Sidebar.tsx`, `src/app/App.tsx`, `src/features/sessions/ui/SessionFiltersMenu.tsx` | В виде Mono сайдбар делит треды на Needs you / Working / Done / Archive (свёрнут), справа в строке — репозиторий, фильтр — по репозиториям. Прочитанный готовый тред уходит в Archive (настоящий архив не трогается), новое сообщение возвращает. При закрытом сайдбаре переключатель пространств остаётся внизу слева, а над чатом Моно слева три значка со счётчиками. |
| Сайдбар без выезда, ⌘S | `SIDEBAR_PEEK` в `src/app/shell/Sidebar.tsx`, `src/features/settings/model/appShortcuts.ts` (`isEditorSaveChord`), `nativeMenuKeybindingOverrides` в `src/features/settings/model/settings.ts`, пометки `doi fork` в `src/app/App.tsx` | Закрытый сайдбар не выезжает при наведении на край. Toggle Sidebar по умолчанию ⌘S вместо ⌘B; в редакторе файла ⌘S сохраняет. Системное меню получает ⌘S из интерфейса при запуске (в `src-tauri/src/menu.rs` пока ⌘B — поменять при следующей полной сборке). |

## Текст для агента

Скопируйте весь блок ниже и вставьте его агенту (Claude Code или Cursor). Если issue уже перечисляет файлы и коммит автора, допишите их одной строкой над блоком.

<!-- AGENT_PROMPT_START -->

```text
Ты работаешь только в репозитории ilyafaraway/doi (личная копия MonoCode, на GitHub не форк). Не пушь, не открывай PR и не создавай issue в hardbeat920/monocode. Не делай force-push в main. Не мержи PR, пока об этом прямо не попросили.

Задача: влить обновление автора (hardbeat920/monocode, ветка main) в форк и открыть pull request в main форка. Поведение доработок владельца сохрани.

Как устроены ветки:
- main форка — версия владельца.
- Обновление автора лежит в ветке sync/upstream-ГГГГ-ММ-ДД и попадает в main только через PR.
- Если такой PR уже открыт, продолжай в его ветке, не создавай вторую.

Как найти доработки владельца:
- git fetch origin main
- git remote add upstream https://github.com/hardbeat920/monocode.git  (если remote upstream ещё нет)
- git remote set-url --push upstream DISABLE
- git fetch upstream main
- git log --oneline --name-only upstream/main..origin/main
Коммиты из этой команды — доработки владельца. Их поведение нужно сохранить.

Ожидаемые темы доработок (файлов может ещё не быть, пока отдельный PR их не добавил):
1. Аккаунты на каждую папку проекта.
2. Режим «только локально»: без исходящих подключений к чужим сервисам.
3. Удалённый доступ и удалённое управление.

Правила конфликтов:
- Не забирай файл целиком ни у автора, ни у владельца, пока не прочитаешь обе стороны.
- Во время merge upstream в ветку форка «ours» — это форк, «theirs» — это автор.
- В местах доработок владельца сохрани их поведение и перенеси его на новый код автора.
- В остальных местах бери изменения автора.
- Не оставляй маркеры <<<<<<<, =======, >>>>>>>.
- Не откатывай docs/FORK.md, scripts/sync-upstream.sh, scripts/sync-upstream-publish.sh и .github/workflows/sync-upstream.yml к версии автора: это механизм синхронизации форка. Если автор не трогал эти файлы, просто оставь версию форка.
- Если добавляешь новую доработку владельца, допиши одну строку в таблицу «Доработки владельца» в docs/FORK.md.

Шаги:
1. Прочитай docs/FORK.md и список файлов из issue, если он есть.
2. Убедись, что рабочее дерево чистое и ты не в репозитории hardbeat920/monocode.
3. Если слияние уже начато (git status показывает «unmerged»), разреши конфликты в этой ветке.
   Если нет — запусти из корня репозитория: scripts/sync-upstream.sh
   Скрипт сам скачает автора, создаст ветку sync/upstream-… и либо завершит слияние, либо остановится на конфликтах. Он ничего не пушит.
4. Разреши конфликты по правилам выше. Проверь diff: доработки владельца на месте, обновление автора не выброшено.
5. Заверши слияние: git add изменённые файлы и git commit (без правки сообщения merge, если git его уже подготовил).
6. git push origin HEAD:refs/heads/<ветка sync/upstream-…>
   Не пушь в remote upstream. Не пушь main.
7. Открой PR только в ilyafaraway/doi, base = main, head = эта ветка.
   Если PR уже открыт, новый не создавай: напиши в нём, что конфликты разрешены.
8. В ответе владельцу перечисли конфликтовавшие файлы и что сделал с каждой доработкой. Не мержи PR.
```

<!-- AGENT_PROMPT_END -->
