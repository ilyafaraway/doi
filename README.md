# MonoCode (личный форк Ильи)

Это моя сборка [MonoCode](https://github.com/hardbeat920/monocode) с Mac. Приложение запускает локальные CLI агентов (Claude, Codex и другие) и не ходит на серверы автора.

Оригинал: [hardbeat920/monocode](https://github.com/hardbeat920/monocode). Текст исходного README сохранён в [docs/UPSTREAM_README.md](docs/UPSTREAM_README.md).

Что изменено в форке:

- Локальный режим: без обновлений, телеметрии и серверов автора.
- Свой аккаунт Claude или Codex на каждую папку, в том числе роутер по API. Ключи лежат в macOS Keychain.
- Доступ с телефона через Tailscale: страница в браузере, без Expo.
- Раз в неделю GitHub подтягивает публичный код автора. Подробности в [docs/FORK.md](docs/FORK.md).

Сборка на Mac (Node.js 20+, Rust, Xcode):

```bash
git clone https://github.com/ilyafaraway/monocode.git
cd monocode
npm install
npm run tauri dev
npm run tauri build
```
