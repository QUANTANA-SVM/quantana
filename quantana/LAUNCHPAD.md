# Launchpad Quantana

Программа выпускает SPL-токен с фиксированным объёмом 1 500 единиц и шестью десятичными знаками. Первые 1 000 единиц торгуются по bonding curve за нативные QUANTANA. При достижении лимита кривая закрывается. Любой Falcon-кошелёк может вызвать `migrate`, чтобы одной транзакцией внести оставшиеся 500 токенов и 10 QUANTANA в Raydium CP‑Swap и сжечь полученные LP-токены. Программа использует собственный PDA для пула, поэтому его нельзя создать заранее с чужой ликвидностью. QUANTANA в пуле хранятся как нативные токены Token‑2022 и обмениваются обратно на обычные QUANTANA через `unwrap`.

Механика соответствует прежнему сценарию миграции Pump.fun в Raydium. Код launchpad написан для Quantana. В документации Pump.fun есть описание старой операции `withdraw` и актуальной миграции в PumpSwap. Для торгов после миграции используется исходный Raydium CP‑Swap с локальными адресами программы и администрирования. [Документация Pump.fun](https://github.com/pump-fun/pump-public-docs/blob/main/docs/PUMP_PROGRAM_README.md) · [Raydium CP‑Swap, Apache-2.0](https://github.com/raydium-io/raydium-cp-swap/tree/3d69122790e97cd6aff24e8ba95940793773f58c)

## Развёртывание

Запустите три валидатора с общим genesis по инструкции в README. Из корня репозитория выполните:

```sh
quantana/demos/launchpad.sh deploy
quantana/demos/launchpad.sh verify
```

Скрипт собирает программы для sBPF v3, развёртывает их на `http://127.0.0.1:28899` и передаёт полномочия обновления Falcon-кошельку. Он подключается к loopback RPC и сверяет genesis с локальным кластером. Уже размещённые по этим адресам программы повторная команда `deploy` пропускает. `verify` выпускает отдельный тестовый токен, проводит сделки и записывает результат в `quantana-state/launchpad/verification.json`. При необходимости задайте `QTA_CLUSTER_DIR`, `QTA_LAUNCHPAD_DIR`, `QTA_LAUNCHPAD_RPC` и `QTA_LAUNCHPAD_PEERS`.

## Работа через CLI

```sh
STATE=quantana-state/launchpad
node quantana/ts/launchpad.mjs new-wallet "$STATE/trader.json"
ADDRESS=$(target/debug/quantana address "$STATE/trader.json")
target/debug/quantana --rpc http://127.0.0.1:28899 transfer \
  quantana-state/three-validators/payer.json "$ADDRESS" 18000000000
node quantana/ts/launchpad.mjs launch "$STATE/trader.json" 1
```

Из ответа `launch` возьмите адрес `curve` и присвойте его переменной `CURVE`. Аргументы принимают целые атомы. Один QUANTANA равен 1 000 000 000 атомов, один выпущенный токен — 1 000 000. Пример ниже покупает весь торговый объём новой кривой, выполняет миграцию и проводит своп в Raydium.

```sh
node quantana/ts/launchpad.mjs buy "$STATE/trader.json" "$CURVE" 1000000000 10000000000
node quantana/ts/launchpad.mjs migrate "$STATE/trader.json" "$CURVE"
node quantana/ts/launchpad.mjs status "$CURVE"
# Дождитесь открытия нового пула, которое Raydium назначает через секунду после создания.
node quantana/ts/launchpad.mjs swap "$STATE/trader.json" "$CURVE" buy 250000000 10000000
node quantana/ts/launchpad.mjs swap "$STATE/trader.json" "$CURVE" sell 10000000 100000000
node quantana/ts/launchpad.mjs unwrap "$STATE/trader.json"
```

До окончания кривой команда `sell WALLET CURVE BASE_ATOMS MIN_QUOTE_ATOMS` продаёт токены обратно за QUANTANA. `buy` принимает максимальную цену в QUANTANA отдельно от комиссии. `swap` принимает объём входного актива и минимальный объём выходного актива. `unwrap` закрывает связанный счёт wrapped QUANTANA и возвращает пользователю остаток вместе с резервом на хранение.

## Комиссии и авторизация

- Launchpad перечисляет **1 QUANTANA** в Falcon-казну за каждый успешный вызов `launch`, `buy`, `sell` или `migrate`. Неудачная операция откатывает это перечисление. Сетевая комиссия Agave и резерв для новых аккаунтов учитываются отдельно.
- Локальная конфигурация Raydium взимает **0,30%** за своп со входного актива. Комиссия Raydium за создание пула задана нулём. Параметр `create_pool_fee` в этом конфиге следует держать нулевым, поскольку upstream-ветка взимания платы рассчитана на классический SPL native mint, а здесь используется Token‑2022.
- Falcon‑512 подписывает v1-транзакции пользователя и защищает полномочия обновления программ. Инструкции launchpad требуют Falcon-подписанта на верхнем уровне транзакции. Стандартному Raydium доступны его обычные подписанты, а CLI Quantana подписывает свопы Falcon. Ключи можно создавать командой `new-wallet`. Файлы ключей на стенде хранятся с правами `0600`.
- Блокчейн и данные сделок публичны. Криптография консенсуса и транспорта остаётся штатной для Agave. Для первоначальной загрузки бинарников используется временный классический deployer.
- Локальный SPL mint и пул существуют только в genesis Quantana. Для связи с активом Pump.fun в Solana нужен отдельный межсетевой протокол.
