# T-063 — аудит наведения и меток

Статус: **обратная связь воспроизведена; точный запрос углов интегрирован в Battle и прогнан**,
2026-12-09. Ветка `t063-scene-audit`, baseline `b348917`. Коммитов этим исполнителем нет.
Разрешённые production-файлы: `game/js/game/aiming.js`, `game/js/ui/hud.js`.
`battle.js`/`tank.js` заняты другим исполнителем: здесь только точные предложения интеграции.

## Контракт и единицы

- Физический тик 1/60 с, отображение 30/60/144 Гц, одинаковая длительность сцены.
- Положение — м, время — с, yaw/pitch — радианы в трассе и градусы в сводке.
- HUD — CSS px, фиксированный viewport 1280×720 CPU; GPU указывает фактический размер.
- Размах `max-min`; перемена знака — смена знака ненулевой первой разности
  (порог 1e-7 градуса / 1e-4 px). Нулевые разности пропускаются.
- Отдельно raw camera hit/owner, steering, requested yaw/pitch, физическая башня,
  render pose, фактический barrelDir, predict point/blocked/owner, HUD camera dot,
  stable vanishing point и geometry point. Hit и steering не взаимозаменяемы.
- Сначала прогрев 2 с, затем измерение 2 с. Изменение hit на настоящей кромке
  или пересечение танка не считается дрожанием само по себе.
- Нельзя фильтровать shot ray, collision point, blocked/цвет или скрывать кружок.
  Критерий исправления: исчезновение самоподдерживающегося чередования при постоянной
  цели, не ухудшая точную коллизию и реакцию на новый yaw/FOV/режим.

## Матрица

| Сцена | Цель | Движение | Что отделяем |
|---|---|---|---|
| oblique-near | неподвижная ближняя плоскость, край рядом с лучом, yaw 25° | покой | обратная связь muzzle → requested yaw |
| oblique-far | та же ориентация, дальняя поверхность | покой | отрицательный контроль глубины |
| edge-drive | неподвижная кромка / дальняя поверхность | постоянное поперечное движение | реальная смена hit vs осцилляция |
| target-drive | движущийся tank collider | покой игрока | настоящее движение цели, current hit/цвет |
| open-drive | пустота | постоянное движение игрока | fixed physics vs render interpolation, HUD |
| regressions | near/far/blocked/behind | yaw wrap, ПКМ/СКМ, keyboard/Shaft, FOV | существующие T-060 тесты + новые |

Каждая строка × 30/60/144, baseline и candidate на одинаковом входе.
CPU стенд использует реальные production-методы, заданное кинематическое шасси
и реальные Rapier cuboid faces: он не доказывает динамику шасси/ассеты/GPU.
GPU — только общий `t063-gpu.ps1`, headless localhost, mock Pointer Lock/Fullscreen,
без звука/окон/системного ввода, один прогон одновременно.

## Цепочка и точки продолжения

1. `Battle.frame`: readPlayerInput до fixed steps, затем Tank.update(alpha), camera, updateAim.
2. `Tank.physicsStep`: yaw по world input минус hull yaw, ограниченная скорость;
   gunPitch 40°/с. История позиции/quat интерполируется, turretYaw/gunPitch — нет.
3. `TankCamera.orbitPose`: focus из render root; view из oYaw/oPitch; camera offset
   зависит от FOV предыдущей проекции. Камера ray от cam.position, не focus.
4. `Battle.updateAimTarget`: настоящий cast; stable inverse depth только steering;
   pivot берётся из render scene, muzzle тоже; hullRotation — curQuat.
5. `barrelAngles`: yaw от target−muzzle. Гипотеза: вращающийся muzzle создаёт
   обратную связь на близкой цели. Проверить постоянный hit, знаки request и actual.
6. `Weapon.predict`: safeOrigin и реальный barrel ray; HUD не делает cast.
7. `Hud.updateAim`: stable w=0, geometry настоящий point, DOM округляется до 0,1 px.

Следующий шаг: CPU трассы и тесты в `tools/qa/t063-aim*.mjs`; сохранить JSON в
`docs/plans/T-063/evidence/aim/`. По числам решить необходимость минимальных hunks.

## Третья попытка: контракт различающих опытов

2026-12-09. Исходный стенд не запускался (`hullPart.bbox` отсутствовал в фикстуре,
Node 22.14.0); прежние числа им не получены. Чужие gfx WIP не менять.

- Длинный ствол: local muzzle `(0,0,-8)` м, минимальная steering-глубина 10 м;
  начальная ошибка yaw 4,58°. При постоянной цели отображать request, physical yaw,
  render quaternion, muzzle, actual barrel и обе проекции, не только DOM.
- Настоящая кромка задаётся конечной неподвижной плоскостью и дальней плоскостью;
  hit определяется пересечением луча, без искусственного чередования. Покой и
  поперечный проезд 1 м/с. Отдельные owner/depth transitions и число физических шагов.
- Отрицательные контроли: короткий ствол 3 м, дальняя плоскость 100 м, пустота,
  движущийся collider, замороженный ввод/ПКМ, прежние T-060 проверки.
- Наклон: цель в системе корпуса, yaw/pitch решать совместно с положением muzzle.
  Возвращаемый world yaw должен соответствовать потребителю Tank: `hullYaw + localYaw`.
  Проверка: расстояние цели до полученного луча <1e-8 м для достижимой цели,
  в том числе local muzzle с боковым/вертикальным смещением; старый helper — контроль.
- Mix: на одном входе сравнить переданный `curQuat` с quaternion той render-позы,
  из которой взяты pivot/muzzle. Отдельно измерить ошибку ориентации и jitter
  от неинтерполируемого turretYaw; не объявлять это исправленным через HUD.
- При постоянном hit после прогрева candidate: yaw span <1e-6°, 0 смен знака
  выше порога контракта. На движении сравнивать остаточную ошибку относительно
  геометрического решения, поскольку само движение метки ожидаемо.
- Production helper сохраняет старый трёхаргументный API. Новый точный путь требует
  pivot и local muzzle; интеграция двух вызовов в battle.js передаётся текстом,
  потому что этот файл не входит в разрешённую область изменений.

### Наблюдение до патча

`evidence/aim/cpu-real-edge-before.json` — реальные Rapier cuboid faces, включая
конечную кромку (0,03 м справа от camera ray), production `physicsStep`, камера,
weapon.predict и Hud. Шасси кинематическое; исходные файлы имеют SHA-256 в JSON.
Node 22.14.0, viewport 1280×720, 2+2 с, 60 физических тиков/с.
До появления пятиаргументного helper все режимы candidate в этом артефакте ещё
исполняют legacy helper (`exactHelper:false`); это контроль стенда, не исправление.

| Постоянная кромка, ствол 8 м | 30 Гц | 60 Гц | 144 Гц |
|---|---:|---:|---:|
| Camera hit changes / owner changes | 0 / 0 | 0 / 0 | 0 / 0 |
| Physical yaw span, ° | 3 | 1,5 | 1,5 |
| Смены знака yaw | 58 | 118 | 119 |
| Stable X span, px | 27,78823 | 13,89410 | 13,89410 |

На дальней плоскости 100 м и в пустоте: yaw span <1e-10°, 0 смен знака.
При проезде поперёк кромки на 3 м: один реальный переход near→far и 40/74/74
смены yaw за окно. Это воспроизведённая обратная связь на контролируемой геометрии,
а не подтверждение редкого эффекта в конкретной сцене карты.

Причина математически различима: при local muzzle `(0,0,-L)` и цели `(0,0,-D)`
малое отклонение θ запрашивает примерно `-L/(D-L)·θ`. При `L=8, D=10` коэффициент
−4: текущий вращающийся muzzle передаёт ошибку назад с противоположным знаком.
Скоростной ограничитель башни превращает её в наблюдаемый двухтактный цикл.

Точное решение для существующего оружия (muzzle вращается только yaw, pitch
наклоняет луч из muzzle): `d=Q⁻¹(target−pivot)`, `R=hypot(d.x,d.z)`,
`localYaw=atan2(−d.x,−d.z)+asin(localMuzzle.x/R)`,
`forward=sqrt(R²−localMuzzle.x²)+localMuzzle.z`,
`pitch=atan2(d.y−localMuzzle.y,forward)`.
Для Tank вернуть `wrap(hullYaw(Q)+localYaw)`. В достижимой области это решение
пересечения луча, без добавочного фильтра и без изменения shot/collision.

### После патча: доказанная область и остаток

Изменён только production `game/js/game/aiming.js`: optional путь с pivot и
local muzzle; трёхаргументный API оставлен совместимым. `hud.js` не требовал
изменений: независимая проверка clip-проекции и `Weapon.barrelDir()` на наклонённом
корпусе прошла. Никакой фильтрации попадания, статуса или направления метки не добавлено.

`evidence/aim/cpu-real-edge-after.json` содержит baseline и новый helper на одном
входе, 10 сцен × 30/60/144 (плюс mixed/render контроли для tilt-drive).

| Неподвижная кромка | 30 Гц | 60 Гц | 144 Гц |
|---|---:|---:|---:|
| Candidate physical yaw span, ° | 0 | 0 | 2,49e-14 |
| Смены знака yaw | 0 | 0 | 0 |
| Candidate stable X span, px | 0 | 0 | 2,27e-13 |
| Candidate geometry Y span, px | 3,43e-6 | 4,62e-6 | 5,31e-6 |

На legacy кромка попеременно пересекается/пропускается **лучом ствола**, хотя
camera hit остаётся на near: geometry Y span 76,42/76,63/76,63 px.
Это настоящее изменение пересечения вследствие цикла орудия, не ошибка проекции.
Candidate устраняет причину этого чередования; geometry по-прежнему показывает
текущую реальную точку без задержки.

При поперечном проезде через кромку сохраняется один настоящий переход near→far.
Stable X span снижен с 27,79/15,25/17,72 до 0,798/0,798/0,361 px. **Полного
устранения дрожания при езде нет:** на 144 Гц остаётся 95 смен yaw, размах 0,039°,
и 167 кадров без физического шага из 288. Target берётся из предыдущей render
камеры, а поворот применяется к физической позе; turretYaw не интерполируется.
У geometry при истинном переходе остаётся скачок до 76,96 px — это не фильтровалось.

У tilt-drive угол между физическим и render quaternion достигает 0,667°;
candidate stable X делает 235 смен знака, max step 3,57 px на 144 Гц. Передача
render pivot вместе с curQuat (`mixed`) и передача одной render-позы (`render`)
записаны отдельно, обе не устраняют tick/render остаток. Это отрицательный
контроль против заявления «весь jitter исправлен». Расширять здесь Tank или
интерполировать физическую трассу запрещено.

Для tilt-rest candidate yaw span <1,9e-6°, stable span <1,7e-5 px. Ненулевой
`lineMiss≈0,875 м` в этой сцене объясняется действующим ограничением gunPitch:
цель выше разрешённого диапазона. Тест точности helper использует достижимые
цели/несжатые углы и проверяет промах <1e-8 м на 48 комбинациях yaw/roll/pitch,
бокового/вертикального смещения muzzle и цели сзади. Ограничения pitch не менялись.

Микрошум Rapier float зависит от состояния WASM allocator: повторяемый проход
может иметь `hitChanges>0` на пороге 1e-7 м при размахе hit <3e-6 м. Тест
не выдаёт эти изменения за физически движущуюся кромку: статический owner
не меняется, дрейф <1e-5 м, baseline/candidate hit-массивы совпадают побайтово
в одном проходе. Строгие значения исходного прохода сохранены в raw.

### Малый patch для интегратора (здесь не применён)

Нужны **два вызова**. Новый helper без этих вызовов не меняет поведение боя.
Везде физические `curPos/curQuat` и локальный `hullPart.mount`; не смешивать с
`turretPivot.getWorldPosition()`, который зависит от интерполированного root.
World target/steering остаётся прежним. Последующий приоритет ПКМ сохранить.

```diff
--- a/game/js/game/battle.js
+++ b/game/js/game/battle.js
@@ readPlayerInput(dt)
-          const angles = barrelAngles(this.aimSteering, t.worldMuzzle(0), t.curQuat);
+          const pivot = t.hullPart.mount.clone().applyQuaternion(t.curQuat).add(t.curPos);
+          const angles = barrelAngles(this.aimSteering, t.worldMuzzle(0), t.curQuat,
+            pivot, t.turretPart.muzzles[0]);
@@ updateAimTarget(dt = 0, advanceDepth = false)
-    this.aimPrefer = barrelAngles(this.aimSteering, muzzle, t.curQuat).pitch;
+    const physicalPivot = t.hullPart.mount.clone().applyQuaternion(t.curQuat).add(t.curPos);
+    this.aimPrefer = barrelAngles(this.aimSteering, muzzle, t.curQuat,
+      physicalPivot, t.turretPart.muzzles[0]).pitch;
```

Второй вызов — диагностический `aimPrefer`; движение управляется первым.
Реальный muzzle в пятиаргументном пути не участвует в решении и оставлен для
совместимости API. Геометрия muzzle учитывается через localMuzzle, включая X/Y.
Не подменять это простым target−pivot для pitch: тогда длинный ствол даст
систематический промах. Yaw возвращается в существующем формате Tank
`hullYaw+localYaw`, а не как азимут итогового луча наклонённого корпуса.

### Проверка и воспроизведение

```powershell
node tools/qa/t063-aim.mjs docs/plans/T-063/evidence/aim/cpu-repeat-<label>.json
node --test --test-concurrency=1 tools/qa/t063-aim.test.mjs tools/qa/aim-stability.test.mjs tools/qa/input.test.mjs tools/qa/polish.test.mjs
powershell -NoProfile -ExecutionPolicy Bypass -File tools/qa/t063-gpu.ps1 --focus t063aim --label <уникальная-метка-база> --game-revision b348917
powershell -NoProfile -ExecutionPolicy Bypass -File tools/qa/t063-gpu.ps1 --focus t063aim --label <уникальная-метка-кандидат>
```

CPU тесты: **45/45**, включая production HUD, RMB+MMB, keyboard/Shaft, yaw wrap,
дальнюю плоскость/пустоту, moving collider/цвет и blocked. Legacy/control должен
воспроизводить цикл; candidate сравнивается с ним при одном входе.

GPU raw `qa/out/t061/t063-aim-third-after` — **baseline b348917**, несмотря на
неудачное имя label. `qa/out/t061/t063-aim-third-candidate` — рабочее дерево.
Заморожены вместе с game/QA source и SHA-256 в `evidence/aim/gpu-baseline/` и
`evidence/aim/gpu-candidate/`. Hardware: GTX 760 D3D11, viewport 800×450, DPR 1,
seed 6201, реальный High. Встроенный CPU fixture имеет свой viewport 1280×720.
Оба `start/run` прошли: errors/warnings/pageerror/missing/requestFailures = 0,
`captureComplete/runtimeClean=true`, один page, браузер/сервер закрыты.

Браузерный Rapier fixture повторил нулевой candidate yaw/span на кромке;
live-map smoke **не воспроизвёл сильный редкий цикл**. В покое actual yaw span
0,000088…0,000090°, pitch span ≈0,00634°, DOM marker одна позиция; при езде yaw
span 0,312…0,329°, pitch span ≈0,121°, DOM marker три позиции. Live baseline и
candidate численно совпали, поскольку Battle callsite ещё старый. При параллельной
работе в working-tree snapshot есть чужие WIP; это smoke загрузки/исполнения,
не изолированное сравнение всей карты.

## Интеграция и приёмка

`Battle.updateAimTarget` вычисляет yaw/pitch один раз от физического pivot и геометрии muzzle; `readPlayerInput` потребляет результат. ПКМ сохраняет углы, выстрел и геометрический курсор используют реальное дуло и точное пересечение. Старый трёхаргументный запрос сохранён как отрицательный контроль; `mode=production` в финальном стенде не переписывает input. [Аппаратный прогон](evidence/aim/integrated/report.json): неподвижная кромка на 30/60/144 Гц дала 27.79/13.89/13.89 → 0/0/<1e−10 px горизонтального размаха. Большой цикл на конкретной карте владельца не зафиксирован. Наклон, отсутствие интерполяции физического yaw и небольшие фазовые колебания в движении остаются отдельным ограничением.

Опыт до интеграции: имена `cpu-*.json`, `gpu-baseline/`, `gpu-candidate/` выше — пути **внутри [архива исходных опытов](evidence/aim/pre-integration.zip)** ([SHA-256](evidence/aim/pre-integration-index.json)). Все 26 файлов без потерь, 112854495 → 19627687 байт. `cpu-current.json` — ранняя синтетическая геометрия, не эталон Rapier. Новые запуски CPU направлять в `qa/out/t063/`.

Отдельный контроль с **настоящим дулом Грома M3** (`turret_6.3ds`, local offset `.00162,.53374,-3.16070 м`, глубина 5.20545 м): на кромке старый размах метки X 26.78/13.39/13.39 px, штатный интегрированный запрос <0.000001 px на всех частотах. [Модель и численная сводка](evidence/aim/stock-muzzle.json). Это геометрия орудия из игры на контролируемом коллайдере, не заявление, что найдена именно сцена владельца.
