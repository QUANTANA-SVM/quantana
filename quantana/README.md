# Quantana

Quantana — локальная демонстрационная SVM-сеть на Agave 4.4.2 (upstream `1def29ed73e3b6ab84dae0a0df02658b412ae67a`). Первый запуск создаёт независимый genesis, леджер и ключи узла. Нативная монета сети — **QUANTANA**. Один QUANTANA равен 1 000 000 000 атомов. Формат JSON-RPC сохраняет поля `lamports` и методы `getBalance`, `requestAirdrop`, `sendTransaction`, `simulateTransaction` и `getTransaction`. [Релиз Agave](https://github.com/anza-xyz/agave/releases/tag/v4.4.2)

## Запуск

Выполняйте команды из корня форка. Нативной сборке нужны Rust 1.98.1, C/C++ toolchain, CMake и libclang. На macOS с Homebrew LLVM задайте пути к libclang, если сборка RocksDB не находит динамическую библиотеку.

```sh
# Только для macOS с Homebrew LLVM, если требуется
export LIBCLANG_PATH="$(brew --prefix llvm)/lib"
export DYLD_FALLBACK_LIBRARY_PATH="$LIBCLANG_PATH"

CARGO_PROFILE_DEV_DEBUG=0 cargo build --locked -p agave-validator -p quantana \
  --bin solana-test-validator --bin quantana
quantana/local/start.sh
```

RPC доступен на `http://127.0.0.1:8899`, WebSocket — на `ws://127.0.0.1:8900`. Леджер сохраняется в `quantana-state/ledger`. Переменные `QTA_LEDGER_DIR`, `QTA_RPC_PORT`, `QTA_FAUCET_PORT`, `QTA_GOSSIP_PORT` и `QTA_DYNAMIC_PORTS` позволяют запустить отдельный экземпляр.

### Три валидатора с общим genesis

```sh
CARGO_PROFILE_DEV_DEBUG=0 cargo build --locked \
  -p agave-validator -p solana-genesis -p solana-keygen -p quantana \
  --bin agave-validator --bin solana-genesis --bin solana-keygen --bin quantana
quantana/local/three-validators.sh init
```

Запустите `quantana/local/three-validators.sh run 1` в отдельном терминале. Когда узел начнёт слушать gossip на `127.0.0.1:18300`, запустите в двух других терминалах ту же команду с номерами `2` и `3`. RPC-адреса по порядку — `127.0.0.1:28899`, `127.0.0.1:28901` и `127.0.0.1:28903`.

`python3 quantana/local/check-three-validators.py` проверяет финализацию Falcon-переводов на всех узлах, штатно останавливает третий узел, отправляет перевод во время его простоя и перезапускает узел. Первые два узла держат около 75% стейка и продолжают финализацию. Проверка ждёт пропущенный блок с теми же байтами транзакции, совпадение балансов и возобновление голосования третьего узла. Снапшоты для стенда отключены.

Данные и машиночитаемый отчёт `verification.json` сохраняются в `quantana-state/three-validators`. Укажите `QTA_CLUSTER_DIR` перед всеми командами, чтобы выбрать другой каталог. Команда `quantana/local/three-validators.sh stop N` штатно останавливает конкретный узел. В genesis уже пополнены два тестовых Falcon-кошелька.

Для серверного стенда в [quantana/local/systemd](local/systemd) есть службы для трёх валидаторов, тестовой сети Solana и сайта. Они рассчитаны на checkout в `/opt/quantana`, исполняемые файлы в `/opt/quantana/bin` и существующий леджер в `quantana-state`. Запускайте их от выделенного пользователя `quantana`, которому принадлежит только состояние приложения. Службы ограничены loopback. Чтобы открыть сайт с другого компьютера, пробросьте порт сайта через SSH.

```sh
ssh -N -L 127.0.0.1:4173:127.0.0.1:4173 USER@SERVER
# Open http://127.0.0.1:4173/ in the browser.
```

Серверные валидаторы создают полные снимки каждые 512 слотов и ограничивают недавнюю историю леджера. Малый лимит шредов доступен только при привязке к loopback, разрешённых локальных адресах и включённых снимках. Сохраните исходные леджеры отдельно, если нужна полная история до переноса.

Для нагрузочного теста соберите TypeScript SDK и запустите обе серии на работающем стенде.

```sh
npm run build --prefix quantana/ts
node quantana/ts/bench-cluster.mjs 4096 3
node quantana/ts/bench-cluster.mjs 12288 1 2000
```

Аргументы указывают число переводов в прогоне, количество повторов на каждую схему и опциональную скорость подачи в TPS. Четвёртый аргумент `offline` запускает обе схемы только при отключённом третьем узле, а `offline-falcon` — только Falcon‑512 в этой конфигурации. Скрипт отправляет v1-переводы QUANTANA через RPC первого валидатора и регистрирует финализацию на втором. Он временно останавливает третий узел и возвращает его в сеть. Итоговый JSON и замеры по транзакциям сохраняются в каталогах `load-*` внутри `QTA_CLUSTER_DIR`.

RPC первого узла хранит до 16 384 транзакций в очереди повторной отправки. Этот лимит покрывает весь нагрузочный прогон из 12 288 переводов даже при задержке финализации. Для контрольного запуска со штатным лимитом Agave укажите `QTA_RPC_RETRY_POOL_SIZE=10000 quantana/local/three-validators.sh run 1`.

### Docker

```sh
docker compose -f quantana/local/compose.yaml up --build -d
docker compose -f quantana/local/compose.yaml ps
```

Compose публикует RPC и WebSocket на loopback хоста. Порты хоста можно изменить переменными `QTA_DOCKER_RPC_PORT` и `QTA_DOCKER_WS_PORT`. Именованный том хранит леджер между запусками. Нативный CLI можно использовать с контейнерным RPC или запускать через `docker compose -f quantana/local/compose.yaml exec quantana quantana`. Для файлов кошельков внутри контейнера используйте путь под `/state`.

Agave 4.4.2 под Linux требует доступ к `io_uring`. Compose применяет `seccomp=unconfined` только к демонстрационному контейнеру, поскольку профиль Docker по умолчанию блокирует вызовы `io_uring`.

### Кошельки и перевод

```sh
mkdir -p quantana-state/wallets
QTA=target/debug/quantana
ALICE=$("$QTA" new-wallet quantana-state/wallets/alice.json)
BOB=$("$QTA" new-wallet quantana-state/wallets/bob.json)
"$QTA" airdrop "$ALICE" 5000000000
"$QTA" transfer quantana-state/wallets/alice.json "$BOB" 1000000000
"$QTA" balance "$BOB"
```

Ожидаемый баланс Bob — `1000000000`. Faucet выдаёт тестовые QUANTANA на Falcon-адрес. Команда `new-wallet` создаёт файл с правами `0600` и отказывается перезаписывать его. Rust и TypeScript понимают один формат файла. Ключи хранятся в JSON без шифрования.

Команда `quantana send WALLET INSTRUCTIONS.json [--cosigner WALLET]` принимает массив инструкций. Каждая инструкция содержит `program_id` в base58, массив `accounts` с полями `address`, `signer`, `writable` и поле `data` с массивом байтов. CLI симулирует транзакцию с проверкой подписей и дожидается подтверждения.

## SDK

**Rust.** Добавьте `quantana-sdk` как path-зависимость из [quantana/sdk](sdk). `Wallet::generate` создаёт ключ. `sign_transaction` принимает обычные `solana_instruction::Instruction`, свежий blockhash, `TransactionConfig`, Falcon-кошельки и список явно указанных классических соавторов. Полученный `VersionedTransaction` отправляется стандартным `RpcClient`.

**TypeScript.** Установите Node.js 22.18+ и выполните `npm ci --prefix quantana/ts`, затем `npm run build --prefix quantana/ts`. [SDK](ts/sdk.ts) экспортирует `Wallet`, `signTransaction`, `Rpc` и `transactionId`. `signTransaction` принимает обычные `Instruction` из Solana Kit. `Rpc.send` передаёт сериализованную транзакцию как base64. Используйте `maxSupportedTransactionVersion: 1` при чтении транзакций и блоков. При создании ATA через старые SPL-утилиты передавайте `allowOwnerOffCurve=true` для Falcon-владельцев.

## Существующие SVM-программы

Соберите исходный проект его штатным `cargo build-sbf` или `anchor build`. Для неизменяемого размещения в genesis используйте новый путь леджера и исходный program ID. Для размещения с возможностью обновления используйте `--upgradeable-program PROGRAM_ID PROGRAM.so UPGRADE_AUTHORITY`. Сохранение program ID сохраняет производные от него PDA.

```sh
QTA_LEDGER_DIR=quantana-state/my-program quantana/local/start.sh \
  --bpf-program PROGRAM_ID path/to/program.so
```

Для работающего леджера подходит штатный `solana --url http://127.0.0.1:8899 --keypair deployer.json program deploy path/to/program.so`. Заранее пополните баланс deployer через локальный faucet. Этот штатный путь использует классический ключ загрузчика. Falcon-кошельки вызывают уже размещённую программу через Quantana SDK. Для Anchor сохраните IDL, program ID и конструкторы инструкций, а отправку проводите через SDK Quantana.

### Сквозной демонстрационный прогон

Нужны Node.js 22.18+, `cargo-build-sbf`, Git и доступ к репозиторию Raydium. Проверенная версия platform-tools — v1.54. Скрипт собирает Anchor-программу, загружает Raydium CP-Swap по SHA `3d69122790e97cd6aff24e8ba95940793773f58c` и собирает штатную конфигурацию `localnet` с локальным Falcon-администратором. Исходники и лицензия Apache-2.0 остаются в checkout Raydium. Сборка не копирует состояние Solana mainnet. [Raydium CP-Swap и лицензия](https://github.com/raydium-io/raydium-cp-swap/tree/3d69122790e97cd6aff24e8ba95940793773f58c)

```sh
quantana/demos/build.sh

# Терминал 1. Порты 8899 и 8900 должны быть свободны.
QTA_DEMO_ASSETS="$PWD/quantana-state/assets" \
QTA_LEDGER_DIR=quantana-state/demo-a quantana/local/start.sh

# Терминал 2. Независимый genesis и леджер для назначения моста.
QTA_DEMO_ASSETS="$PWD/quantana-state/assets" QTA_LEDGER_DIR=quantana-state/demo-b \
QTA_RPC_PORT=18999 QTA_FAUCET_PORT=19900 QTA_GOSSIP_PORT=8200 QTA_DYNAMIC_PORTS=8200-8250 \
  quantana/local/start.sh

# Терминал 3
QTA_AMM_WALLET="$PWD/quantana-state/assets/amm-admin.json" npm run demo --prefix quantana/ts
```

Сценарий проверяет перевод QUANTANA, отклонение испорченной подписи и Ed25519-подстановки через симуляцию и TPU, повторную подпись уже исполненного сообщения, выпуск и переводы SPL Token и Token‑2022, Anchor-счё­тчик, PDA/CPI, пул Raydium и обмен между двумя типами токенов. Mock bridge сжигает токены в исходной сети. Доверенный релеер читает финализированную запись и подписывает выпуск в сети назначения. PDA-квитанция предотвращает повторный выпуск для той же записи.

## Launchpad с миграцией в Raydium

[Инструкция для локального launchpad](LAUNCHPAD.md) описывает выпуск токена, торговлю по bonding curve, миграцию в Raydium CP‑Swap, свопы за wrapped QUANTANA и возврат в нативную монету. Пользовательские транзакции CLI подписываются Falcon‑512.

## Веб-интерфейс

[Quantana Coin Board](WEB.md) показывает рынки launchpad и включает браузерный Falcon-кошелёк с паролем и зашифрованной копией.

## Двусторонний тестовый мост

[Мост Solana ↔ Quantana](BRIDGE.md) блокирует тестовый SPL-токен и выплачивает нативные QUANTANA из резерва, а при возврате QUANTANA разблокирует SPL. Сторона Quantana использует Falcon‑512.

## Архитектура и совместимость

[SIMD-0385](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0385-transaction-v1.md) даёт лимит 4096 байт и позволяет сохранить существующие QUIC, фрагментацию леджера, PoH, RPC и SVM-путь. Falcon-512 padded требует 897 байт открытого ключа и 666 байт доказательства. ML‑DSA‑44 требует 1312 и 2420 байт соответственно. Поэтому Falcon помещается в одну транзакцию с двумя подписантами и оставляет место прикладным инструкциям. Anza опубликовала прототип PQ-кластера и подход к регистрации резервных ключей. Blueshift Vector проверяет Falcon и ML‑DSA в программе SVM и использует PDA для CPI. Quantana проверяет Falcon на уровне валидатора, поэтому приложение видит обычный `is_signer` исходного аккаунта. Rust использует PQClean через `pqcrypto-falcon`, TypeScript — `@noble/post-quantum`. [Прототип Anza](https://solana.com/news/solana-is-going-post-quantum), [эксперимент Falcon в Anza SDK](https://github.com/anza-xyz/solana-sdk/actions/runs/21565395301), [Vector](https://github.com/blueshift-gg/vector), [Blueshift Falcon verifier](https://github.com/blueshift-gg/solana-falcon512)

- **Адрес.** `SHA-256("quantana:falcon512:address:v1" || public_key)`. Генерация выбирает ключ, чей digest лежит вне кривой Ed25519. При проверке этот же вывод привязывает все 897 байт ключа к конкретному слоту подписанта. Строгий классический верификатор отклоняет такой адрес.
- **Формат.** Последняя инструкция v1 обращается к зарезервированной программе авторизации и не передаёт ей аккаунты. Данные начинаются с ASCII `QF01`, затем идут одна или две записи `u8 signer_index || public_key[897] || padded_signature[666]`, отсортированные по индексу. Остальные инструкции сохраняют позиции и аккаунты.
- **Подпись.** В байтах сообщения v1 обнуляются только 666 байт каждой подписи Falcon. Falcon подписывает `SHA-256("quantana:falcon512:transaction:v1" || canonical_v1_message)`. Сообщение связывает blockhash, флаги, адреса, лимиты и байты всех прикладных инструкций.
- **Идентификаторы и повторы.** Слот Falcon в 64-байтовом массиве подписей содержит `SHA-512("quantana:falcon512:proof:v1" || signing_digest || signer_record)`. Это сохраняет форму идентификатора для PoH, подписок и RPC. Для кэша исполненных транзакций применяется стандартный хеш сообщения Agave от канонических байтов. Случайная повторная подпись того же сообщения не даёт выполнить его ещё раз. При обычном blockhash намеренно повторяемая операция получает новый blockhash или изменённые данные.
- **Смешанные транзакции.** Явный Ed25519-соавтор подписывает полное сообщение с готовыми Falcon-доказательствами. Кривая остаётся допустимой только для адресов, для которых подходит обычный Ed25519-подписант. Legacy/v0 и обычные v1 транзакции сохраняют классическую проверку.
- **Исполнение.** Последняя служебная инструкция проверяет форму кадра при исполнении. Криптографию проверяют вход TPU, RPC preflight, Bank и ledger replay. Программы получают прежние `AccountInfo`, флаги доступа, CU, PDA, CPI и sBPF. Служебная инструкция видна программам через sysvar инструкций. Прикладная авторизация опирается на `is_signer`; содержимое доказательств может меняться при повторной подписи.

### Изменённые компоненты Agave

| Компонент | Изменение |
|---|---|
| `perf` | Проверяет Ed25519 и Falcon на входе TPU |
| `entry` | Проверяет подписи в записях при воспроизведении леджера |
| `runtime` | Применяет общий проверяющий код при полной проверке Bank |
| `runtime-transaction` | Вычисляет канонический хеш для банковского пути и RPC |
| `rpc` | Проверяет бинарное сообщение в `sendTransaction` и `simulateTransaction` |
| `precompiles`, `reserved-account-keys` | Регистрируют и резервируют служебную инструкцию |
| `test-validator` | Включает проверку при запуске существующего леджера |

### Границы MVP

- Falcon защищает внешнюю авторизацию Falcon-кошельков. В тестах это плательщик комиссии, владелец SPL/Token‑2022, администратор AMM и релеер моста. Консенсус, валидаторские голоса, shreds, gossip и транспорт сохраняют классическую криптографию Agave. Ключ faucet и штатный Ed25519 deployer тоже классические.
- Стенд проверяется локально в одноузловом режиме и с тремя валидаторами. Замер TPS относится к одноузловому режиму. Межверсионный rollout и нагрузка через WAN в измерения не входили.
- Максимум два Falcon-подписанта и 4096 байт. Транзакция использует v1 без ALT и требует резервировать одну инструкцию и один адрес программы. Falcon-проверка происходит до SVM и отдельно от Compute Units исполняемой программы.
- Адрес фиксирован открытым ключом. Выдача, резервное копирование и ротация ключей остаются на стороне клиента. Поддержка пользовательских кошельков пока представлена CLI и SDK.
- Mock bridge доверяет оператору и использует тестовые токены. Проверка записи другой цепи выполняется релеером, а контракт назначения проверяет авторизацию оператора и уникальность квитанции.

## Замеры и проверки

См. [протокол проверки](VERIFICATION.md).
