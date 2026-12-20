# Clearweb

Персональный список для AdGuard в настольном браузере. Убирает проверенные баннеры и промовставки на сайтах Рунета. Один файл для подписки, отдельная база публичных страниц для проверки. Без пользовательского JavaScript и сетевых правил.

**[Подписаться в AdGuard](https://subscribe.adblockplus.org/?location=https%3A%2F%2Fraw.githubusercontent.com%2FWeslyG%2Fclearweb%2Fmain%2Ffilter.txt&title=Clearweb)** · [Посмотреть правила](filter.txt) · [Сообщить о рекламе или поломке](https://github.com/WeslyG/clearweb/issues/new?template=advert.yml)

Если при нажатии не появилось окно AdGuard, откройте настройки расширения → Фильтры → Пользовательские (Собственные) → Добавить фильтр и вставьте адрес.

```text
https://raw.githubusercontent.com/WeslyG/clearweb/main/filter.txt
```

Оставьте режим «Доверенный» выключенным. Подтвердите добавление, проверьте, что Clearweb включён, и обновите вкладку. Удалять старые пользовательские правила для проверки не нужно. Если остались локальные копии тех же строк, они продолжат срабатывать даже после отключения подписки.

Ветка main всегда отдаёт текущую версию. Для подписки указан интервал 1 день. Точное время определяет AdGuard. Для проверки обновления сравните версию в интерфейсе и в начале filter.txt. Скопированные в пользовательские правила строки сами не обновляются. DNS-фильтрация через AdGuard Home эти правила не применяет.

## Первый выпуск

| Сайт | Что скрывается |
|---|---|
| Яндекс Маркет | Карусель, реклама внутри ленты, окно скидки, «Колесо призов». Исправлены сетка и прокрутка |
| Авто.ру | Вставка с ИИ в выдаче и баннер розыгрыша погашения кредита |
| Дром | Одиночные фреймы рекламной площадки с баннерами |
| Авито | Витрина распродажи и промоблок Автотеки |
| Пикабу | Боковое меню с промокодами |
| Ozon и М.Видео | Сезонная витрина и большая промокарусель |
| ya.ru | Ссылка на товар в ленте с маркировкой erid |

Е1 и 4PDA входят в приоритетную проверку. В первом просмотре не нашлось устойчивых целей, которые можно было бы убрать без риска для контента. [Что проверялось и что исключено](BASELINE.md).

## Добавление сайта

1. Создайте [заявку](https://github.com/WeslyG/clearweb/issues/new?template=advert.yml) с публичным адресом или передайте локальному агенту адрес и описание блока. Не прикладывайте данные аккаунта.
2. Проверьте, что блок виден с текущей защитой. Для проверки по расписанию добавьте публичную страницу, индикатор и по возможности контрольный элемент в [sites.json](sites.json).
3. Протестируйте узкое правило, добавьте регрессионный тест, измените [filter.txt](filter.txt), увеличьте версию и время. После попадания коммита в main подписчики получат изменение без смены адреса.

## Проверки

Node.js 24 или новее. Для нового окружения выполните из корня проекта.

```sh
npm ci --ignore-scripts
npx playwright install chromium --only-shell
npm run check
npm test
npm run audit -- --priority
npm run audit -- auto.ru drom.ru e1.ru pikabu.ru 4pda.to
npm run audit
```

Для установленного Chrome в PowerShell можно задать `$env:CLEARWEB_CHANNEL='chrome'` вместо установки Chromium. Аудит всегда создаёт чистые контексты без личного профиля. В [GitHub Actions → Audit](https://github.com/WeslyG/clearweb/actions/workflows/audit.yml) доступны весь каталог, приоритетные сайты и отдельный домен. Автоматический запуск по вторникам в 05:23 UTC. Отчёт виден в сводке запуска и в файлах reports/latest.md и reports/latest.json.

## ИИ по запросу

[FiltersAgent](https://github.com/AdguardTeam/FiltersAgent) подключён как GitHub Action v1.3.1 с [инструкцией Clearweb](agent.md). Владелец выбирает проверенную заявку в [Actions → FiltersAgent → Run workflow](https://github.com/WeslyG/clearweb/actions/workflows/filters-agent.yml) и указывает номер. Агент может отправить содержимое публичной страницы и снимки провайдеру, тратит токены и публикует комментарий к заявке. Запись в код запрещена правами задания. Создание заявки само по себе не вызывает модель.

Настройки провайдера находятся в Settings → Secrets and variables → Actions.

| Тип | Имя | Значение |
|---|---|---|
| Secret | FILTERS_AGENT_LLM_API_KEY | Ключ выбранного провайдера |
| Variable | LLM_BASE_URL | Адрес API, доступный из GitHub Actions |
| Variable | LLM_API | По умолчанию openai-completions, также поддерживается anthropic-messages |
| Variable | LLM_MODEL | Модель с инструментами и обработкой изображений |
| Variable | LLM_CONTEXT_WINDOW_TOKENS | Размер контекста модели в токенах |
| Variable | LLM_MAX_OUTPUT_TOKENS | Лимит токенов ответа модели |

[Руководство FiltersAgent](https://github.com/AdguardTeam/FiltersAgent/blob/93966769243c8c13e71854474196cbfd4115a0eb/docs/guides/github-action.md) · [Архитектура и ограничения](ARCHITECTURE.md) · [Синтаксис AdGuard](https://adguard.com/kb/ru/general/ad-filtering/create-own-filters/)
