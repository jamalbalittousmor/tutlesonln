# T-056. Сетевая игра v2

Статус: подтверждён приёмкой 2026-12-07 (58/58 синтетических, 24/24 браузерных для `local`,
`trystero` и `default`; 0 ошибок консоли, 0 × 404). Только демо v9; лаборатория «Танки онлайн» не меняется.

## Границы и источники

PeerJS 1.5.5 (MIT), https://github.com/peers/peerjs/tree/v1.5.5: Peer(id), connection/open/data/close,
connect(id, {reliable:true, serialization:'json'}). Библиотека хранится локально, CDN для запуска не нужен.
Trystero: существующий vendored MIT пакет game/lib/trystero/nostr/index.mjs, адаптер написан заново.
NetplayJS README (https://github.com/rameshvarun/netplayjs): Game + tick/draw + serialize/deserialize,
rollback/lockstep wrappers. Не выбран: требуется замена игрового цикла, а не смена транспорта.

## Поведение

- Статика GitHub Pages. Trystero/Nostr основной (публичный PeerServer отдаёт 403); PeerJS альтернативный
  для своего PeerServer; local = только вкладки одного origin.
- Код включает транспорт (P-/N-/L- + 8 случайных символов), приглашение содержит тот же код.
- idle → connecting → lobby. connecting завершается после регистрации хоста или WELCOME гостя, таймаут 20 с,
  отмена закрывает всё. Ошибка подключения показывается в UI и допускает повтор без перезагрузки.
- Приглашение открывает экран сети, подключает к лобби; 3D запускает отдельное действие «Войти в бой».
- Хост начинает раунд. Гость в лобби видит карту, правила, состав, счёт; может присоединиться после старта.
- Участники имеют стабильный peerId; сущности танков — строковый netId, не индекс массива. Хост выдаёт ники.
- Все административные действия проверяются получателем: LOBBY/START/SNAPSHOT/EVENT/KICK только от hostId.
- Входные сообщения ограничены размером и частотой, числа конечны, seq возрастает. Неавторизованный ввод
  не создаёт сущности; права не берутся из клиентской карточки. Чат — текст, отправителя назначает хост.
- Хост считает бой 60 Гц; ввод 30 Гц, снапшоты 15 Гц, heartbeat 1 Гц, input timeout 500 мс,
  disconnect timeout 12 с. Устаревшие снапшоты не применяются. Медленные каналы пропускают снапшоты.
- Клиент предсказывает своё шасси тем же Tank.physicsStep + Rapier; чужие тела обновляются из снапшота,
  чужие меши интерполируются с буфером 100 мс. Собственный ввод снапшотом не затирается. Хост подтверждает seq.
- HP/смерть/спавн/счёт/CTF/ящики/мины/оружейные состояния/расходники реплицируются по стабильным ID.
- Припасы/самоуничтожение/сброс флага/смена техники — запрос хосту, кулдауны считаются в его времени.
- Смена техники применяется на респавне (живой танк самоуничтожается по обычному таймеру), без бесплатного лечения.
- Отладочные локальные настройки не дают прав в сетевом бою; noReload/oneShot/god включает только хост.
- Выход из боя возвращает в лобби и удаляет свой танк с хоста. Выход хоста закрывает комнату с причиной.
- Таймер Worker поддерживает симуляцию хоста в фоне; rAF занимается рендером. Сон ОС не обходится.

## Контракт UI (новая реализация)

net/session.js экспортирует net, NetSession и DEFAULT_LOBBY. Сессия не импортирует DOM/three/profile.
configure({maps, paints}) задаёт допустимые mapId/modes и paint IDs. Перед host/join вызывается
setIdentity({name,loadout,rank,manualAim,autoAim}).

Поля: state (idle/connecting/lobby), role (host/client/null), isHost, code, transportKind, hostId,
selfId, players Map<peerId,{peerId,name,admin,team,loadout,rank,inGame,rtt}>, lobby, match
({id,cfg,running,score:{red,blue},timeLeft}|null), error, myRtt, chatLog (до 80).

Методы: host(name,patch={}), join(code,name), leave(), setLobby(patch) (только до следующего старта),
startMatch(), enterMatch(), exitMatch(), request(kind,payload), chat(text,team=false), kick(peerId),
setTeam(team), setLoadout(lo), inviteUrl(baseURL), pingOf(peerId).
request возвращает Promise<{ok,reason}>; host/join Promise; ошибки бросаются и записываются в error.
enterMatch испускает enter с {id,cfg,players}; повторное нажатие во время загрузки игнорируется.
События: change (общий), chat ({from,peerId,text,team}), enter ({id,cfg,players}), closed(reason),
notice(text). UI НЕ подписывается на enter — это делает контроллер приложения.

DEFAULT_LOBBY: mapId, mode DM/TDM/CTF, timeLimit (мин 0..120), scoreLimit (0..1000), bots (0..31),
botLevel easy/normal/hard, botTier mine/mixed/0/1/2/3, supplies all/boxes/none, ff,
sky auto/proc/sky0..sky7, theme null/space, tod {preset,elev,az,sun,amb,fog,tint,sky},
noReload/oneShot/god (эффект для всех людей, не ботов), hullsOff/turretsOff,
tuning {hull:{id:{mod:{field:value}}},turret:...}, multipliers {hull:{field:value},turret:...}.
Числовые поля тюнинга получаются из data/stats.js: числа и массивы чисел (без id/mod/kind).
Итог = (абсолютная правка или паспортное значение) × множитель. Изменения — со следующего раунда.

## Проверка

1. Синтетика Node: lifecycle/cancel/rejoin, авторизация сообщений, загрузка/поздний вход, повтор START,
   права, malformed/spam, cooldown intents, стабильные сущности, ack, код/ссылка, ограничения и тюнинг.
2. Один комплексный браузерный сценарий после реализации: минимум графики, 2 страницы,
   PeerJS настоящий DataChannel + local; движение/стрельба/смерть/респавн/расходники/поздний вход/
   смена техники/CTF/чат/Tab/кик/повтор комнаты/одиночный бой. Скриншоты лобби и боя.
   Любой console.error/pageerror/404 = красный прогон. Без FPS-обещаний на SwiftShader.

## Ограничения

PeerServer и Nostr — внешняя сигнализация. За NAT может потребоваться TURN; в настройках подключения
можно задать свой PeerServer и ICE-серверы. Без TURN обещать любые пары сетей нельзя.
Автоматическая миграция хоста не входит в эту версию: после обрыва бой останавливается с понятным сообщением.
Незавершённые снаряды и таймеры оружия нельзя честно восстановить одной позицией танков.
Проверка на одной машине не доказывает соединение из двух разных сетей.
