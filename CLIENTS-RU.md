# Подключение BAS Live MCP

Один сервер можно зарегистрировать сразу в нескольких локальных клиентах. Каждый клиент запускает свой процесс через **stdio**. Укажите путь к Node.js и файлу `server.mjs`. Адрес HTTP и ключ для BAS Live MCP не нужны.

[Claude Desktop](#claude-desktop) · [Claude Code](#claude-code) · [Cursor](#cursor) · [VS Code](#vs-code) · [Codex](#codex) · [Проверка](#проверка)

## Переход на 2.0

При первом переходе с 1.x переподключите конфигурацию `bas` в клиенте и обновите список инструментов. Команда и аргументы остаются прежними. Если клиент кеширует инструменты до следующей сессии, откройте новую сессию. Перезапускать BAS для загрузки сервера не требуется.

В 2.0 точка входа `server.mjs` удерживает stdio, пока сменяется рабочий процесс. Вызовите `bas_mcp_update` с `{"action":"status"}` для получения `version`, `supervised`, `generation`, `changed`, `queued`, `result` и `blockers`. Для смены рабочей части после локального обновления исходников предусмотрен `{"action":"reload"}`. Дождитесь увеличения `generation` и `result="reloaded"`. Подробности и ограничения приведены в [разделе 15](BAS-MCP-2.0.md#15-обновление-mcp).

Для автоматического переключения при локальной разработке добавьте переменную окружения `BAS_MCP_AUTO_RELOAD=1` в **конфигурацию процесса сервера**. В JSON-клиентах с полем `env` добавьте в существующий объект `"BAS_MCP_AUTO_RELOAD": "1"`. Изменения окружения начнут действовать после переподключения. Оставьте автоматическое переключение выключенным, если важно сохранить состояние редакторской отмены и отладчика.

## Подготовка Windows

1. Установите BrowserAutomationStudio, Git и Node.js 22.4 или новее. Тестовая версия BAS — 31.3.4.
2. Если у вас ещё нет копии сервера, выполните в PowerShell `git clone https://github.com/int3re/bas-live-mcp.git C:\Tools\bas-mcp`.
3. Укажите свою папку в первой строке и запустите команды в одном окне PowerShell.

```powershell
Set-Location -LiteralPath 'C:\Tools\bas-mcp'
npm.cmd ci
node.exe .\check.mjs --runtime-only
$node = (Get-Command node.exe).Source
$server = (Resolve-Path -LiteralPath '.\server.mjs').Path
Write-Output $node $server
```

Дождитесь `MCP OK`. В примерах JSON замените пути на два выведенных значения. Для путей Windows в JSON используйте прямые слеши. Если файл настроек уже существует, добавьте только объект `bas` в нужный раздел и сохраните остальные настройки.

## Claude Desktop

В настольном Claude откройте **Settings → Developer → Edit Config**. В Windows это обычно `%APPDATA%\Claude\claude_desktop_config.json`. Для новой конфигурации подойдёт такой файл.

```json
{
  "mcpServers": {
    "bas": {
      "command": "C:/Program Files/nodejs/node.exe",
      "args": ["C:/Tools/bas-mcp/server.mjs"]
    }
  }
}
```

Полностью завершите Claude, включая значок в области уведомлений, и запустите приложение снова. Откройте новый чат и проверьте доступность инструментов `bas`. Регистрация действует для локального приложения. В браузерной версии Claude этот файл не используется. [Инструкция для локальных серверов MCP](https://modelcontextprotocol.io/docs/develop/connect-local-servers).

## Claude Code

Для всех ваших проектов выполните в том же PowerShell команды ниже. Переменные `$node` и `$server` определены в разделе подготовки.

```powershell
claude mcp add --transport stdio --scope user bas -- "$node" "$server"
claude mcp get bas
claude mcp list
```

Чтобы ограничить регистрацию одним проектом, перейдите в его папку и используйте `--scope local` вместо `--scope user`. В сессии Claude Code проверьте подключение через `/mcp`. Если имя `bas` уже занято, сначала проверьте существующую запись через `claude mcp get bas`. [Руководство Claude Code](https://code.claude.com/docs/en/mcp).

## Cursor

Сохраните [JSON из раздела Claude Desktop](#claude-desktop) в `%USERPROFILE%\.cursor\mcp.json` для локального пользователя. Для отдельного проекта используйте `.cursor/mcp.json` в его корне. В настройках MCP включите `bas` и откройте новый чат агента. [Руководство Cursor](https://cursor.com/docs/context/mcp).

## VS Code

Для GitHub Copilot в рабочей папке создайте `.vscode/mcp.json`. В конфигурации VS Code верхний ключ называется `servers`.

```json
{
  "servers": {
    "bas": {
      "type": "stdio",
      "command": "C:/Program Files/nodejs/node.exe",
      "args": ["C:/Tools/bas-mcp/server.mjs"]
    }
  }
}
```

Откройте палитру команд, выполните **MCP: List Servers**, выберите **bas** и запустите сервер. Проверьте путь перед подтверждением доверия. В чате включите инструменты сервера. [Справочник VS Code](https://code.visualstudio.com/docs/agents/reference/mcp-configuration).

## Codex

Для Codex CLI выполните после подготовки пути в PowerShell следующие команды.

```powershell
codex.cmd mcp add bas -- "$node" "$server"
codex.cmd mcp get bas
```

Для ручного подключения в `%USERPROFILE%\.codex\config.toml` добавьте раздел один раз.

```toml
[mcp_servers.bas]
command = 'C:\Program Files\nodejs\node.exe'
args = ['C:\Tools\bas-mcp\server.mjs']
```

Переподключите сервер и откройте новый чат. [Документация Codex](https://developers.openai.com/codex/mcp/).

## Другие клиенты

Клиент должен уметь запускать локальные серверы stdio на том же компьютере, где работает BAS. Выберите транспорт `stdio`. В поле команды укажите полный путь к `node.exe`. В списке аргументов укажите ровно один элемент с полным путём к `server.mjs`. Для клиентов с ключом `mcpServers` есть [пример JSON](mcp.json).

Если BAS установлен отдельно, можно задать переменную окружения сервера. Например, рядом с `args` добавьте `"env": {"BAS_RUNTIME": "D:/BAS/apps/31.3.4"}`. В этом каталоге должен лежать `BrowserAutomationStudio.exe`. Сервер управляет локальными проектами и может читать данные браузера. Подключайте только доверенные клиенты и проекты.

## Проверка

Откройте [учебный XML](examples/BAS-MCP-Demo.xml) в BAS в режиме «Запись». Отправьте агенту первый запрос.

> Через сервер bas вызови bas_status. Покажи версию BAS, имя активного проекта и число действий. Вызови bas_worker_schema без аргументов и сообщи serverVersion и restartRequired. Не меняй и не запускай проект.

Для работы с автопилотом откройте в клиенте ресурс `bas://llms.txt`. Если клиент не поддерживает ресурсы MCP, приложите [llms.txt](llms.txt) к инструкциям агента. [Автопилот и ночные задания](AUTOPILOT-RU.md) доступны с версии 1.18.0. Для проверки установки достаточно найти в списке `bas_autopilot`, `bas_timeline` и `bas_runtime_check`.

Начиная с версии `1.17.0` агенты в Codex, Claude и других MCP-клиентах могут сами [ответить на предупреждение BAS о структуре базы](SETUP-RU.md#окно-перезапуска-базы-данных). Проверьте, что клиент видит `bas_dialog_action`. Если `restartRequired` равно `true`, переподключите сервер `bas` в этом клиенте. Перезапуск BAS обновляет окно редактора, а версия подключённого MCP при этом остаётся прежней.

- Если сервер не запустился, проверьте через PowerShell `Test-Path -LiteralPath $node` и `Test-Path -LiteralPath $server`. Обе команды должны вернуть `True`.
- Для управления без «Записи» проверьте наличие `bas_studio` и `bas_resources` в списке инструментов версии 1.19.0 или новее. [Примеры команд](SETUP-RU.md#управление-без-записи).
- Если проверка `--runtime-only` прошла, но редактор не подключён, убедитесь, что BAS открыт в режиме «Запись» под тем же пользователем Windows.
- Для многопоточного запуска и EXE начните с [подготовки проекта](SETUP-RU.md). Используйте отдельный `worker` для каждого потока. При конфликте ревизии запросите новую через `bas_worker_read`.
- После обновления через `git pull --ff-only` выполните `npm.cmd ci` и переподключите сервер в каждом клиенте. Для новых исполняемых форм заново подготовьте копию исходного XML и пересоберите EXE. Уже запущенный EXE сохраняет прежний набор форм.
