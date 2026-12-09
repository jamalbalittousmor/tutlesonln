# T-063 CONTACT — пространственный шлейф

Рабочий контракт, 2026-12-09. Независимый пакет в `t063-scene-audit`; база сравнения `b348917`, текущие чужие WIP не менять. Владение: этот файл, `tools/qa/t063-contact{,.test}.mjs`, только ContactOcclusionPass/contact shader/filter в `game/js/gfx/screenLighting.js`, `evidence/contact/**`, `qa/out/**`. Без index/commit/push, других агентов и записи в оригиналы/архивы.

## Опыт до кандидата

- Временный headless localhost через `t063-gpu.ps1 --focus t063contact`, mute, mock lock/fullscreen, никакого OS input; один GPU процесс под общим mutex.
- Настоящий Viking/Thunder и G-buffer, High, summer_2042, 800×450, seed 6201. Зафиксировать материалы/свет/геометрию/камеру; убрать только изучаемый слой по одному фактору. Фары и sunlight production не менять.
- Две камеры; движение у стены и под мостом, кромка силуэта. В одной конечной мировой позиции после подхода слева/справа сравнить framebuffer и contact/GTAO: temporal persistence отдельно от пространственного пятна.
- Маска видимого пола из G-buffer: восстановить world position, normal, расстояние до текущего танка в метрах. Раздельные зоны 0–0.35, 0.35–0.8, 0.8–1.35, 1.35–2.2, >2.2 м от footprint; числа N/mean/p95/max, а не прямоугольный ROI. Проверить поверхность/разрыв глубины около силуэта.
- A/B: contact off/on при GTAO on; GTAO off/on при contact off; оба; танк только из G-buffer исключён; contact raw/filter; fallback blob как диагностический слой и штатная видимость при High. Пары исходных кадров сохранить компактно.

## Условия кандидата

Только доказанный пространственный дефект даёт право на изменение shader/filter. Радиус/сила всей сцены не подбираются на глаз. Кандидат должен уменьшать измеренный шлейф/межповерхностную утечку при сохранении локального контакта (контроль T-062 underBridge 4–10 Y′/255 при strength .65; дальняя зона ≤1). High не должен получать floating fallback blob. Сравнить A/B при одинаковых входах и запустить предметный node test. При отрицательном результате оставить production без изменений и явно указать непроверенные случаи.

## Исходные факты / handoff

- `screenLighting.js:31–56,145–168`: gather 16 taps, radius 1.35 м, gain 9, scale .5, пространственный 3×3 bilateral filter; temporal history отсутствует. Это проверка кода, не результат движения.
- `ssao.js:40–51`: GTAO и contact последовательно умножают indirect; shader допускает GTAO directDiffuse, но `renderer.js:162` устанавливает `ssaoDirect=0` в исследованном High. Существование двух вкладов ещё не доказывает дефект.
- T-062 stage-3: contact near 5.783/255, far 0, return-to-zero 0; удаление танка из G-buffer <1/255. Старые ROI не измеряли форму шлейфа или обе камеры.
- Первый raw: `qa/out/t061/t063-contact-baseline-01`, game `b348917`, GTX 760/D3D11, runtime clean. Четыре конечных кадра left/right: framebuffer и все три signal channels max=0. High blob visible=false во всех четырёх.
- Contact 0–.35 м: mean 6.104 / 4.784 / 4.697 / 4.468 Y′/255 (bridge cam1/2, wall cam1/2). Удаление танка из G-buffer оставляет .191 / .200 / .194 / .188. GTAO в той же зоне отдельно: 7.056 / 4.646 / 4.625 / 4.565.
- За 1.35 м tank-induced raw.max=0 во всех видах; filtered отдельные max до 16.467/255 маски при практически нулевом среднем. Подозрение на конечный 3×3 filter support; это ещё не доказанная причина жалобы владельца.
- QA кандидат до production: ограничить только контактный bilateral filter по `length(delta)`: полный вес до .12 м, ноль с .25 м, плавный переход. Это отдельный локальный spatial support, не изменение gain/radius gather или GTAO. Проверить raw/filtered, distant guides, ближний контакт и silhouette на тех же входах; отвергнуть, если локальный контакт теряется или distant leakage не уменьшается. Общий SSGI filter не менять.
- Текущий мир `qa/out/t061/t063-contact-current-01` тоже runtime clean, temporal max=0. Кандидат сохраняет near mean (изменение <.0005 Y′), уменьшает отдельный filtered max 16.467→9.027, но финальный дальний tank-only RGB max остаётся 1–2, в wall-cam2 растёт 1→2. **Кандидат отклонён: уменьшение числа маски не доказывает улучшение жалобы. Production contact/SSGI не менялись.**
- Пространственные taps изучены по одному с тем же gather: bridge-cam1 near raw вклад tap 0 = 50.823, tap 8 = 25.668 из суммарных ~100 уровней маски. Внешний пояс .8–1.35 м главным образом tap 13 = 1.707 из ~1.914. Это показывает дискретные направленные лопасти текущих 16 samples, но не доказывает многометровый визуальный шлейф. Смена камеры меняет распределение.
- Финальный парный прогон завершён: `t063-contact-paired-before` / `t063-contact-paired-current`, одинаковый QA SHA `9193af7c6948f0a7c26cdb52e2b78a1167e590b065c9091e836df5c97ea03f02`. Оба captureComplete/runtimeClean; errors/warnings/missing/requestFailures/harnessErrors пусты; браузер и сервер закрыты. Не трактовать QA-кандидат как production patch.

## Итог и оптическое A/B

**Отрицательная проверка: production не менялся.** [Интерактивные пары](evidence/contact/index.html), [машинная сводка](evidence/contact/summary.json), [текущий отчёт](evidence/contact/current/report.json), [база](evidence/contact/before/report.json), [inventory](evidence/contact/inventory.json). Исходные PNG и source snapshots остаются в `qa/out/t061/<label>`; evidence хранит 50 lossless WebP, оба полных отчёта, ZIP точных game/QA inputs и TAP, всего **11.28 MiB**. У каждого WebP проверено совпадение decoded RGB с исходным PNG; SHA обоих записаны в inventory. JSON `shots[].file` сохраняет исходные PNG-имена: отображение на `.webp` — через inventory/галерею.

| Вид | Contact near, база | Contact near, текущий | GTAO отдельно, текущий | Оба, текущий | Tank-only max RGB за 1.35 м |
|---|---:|---:|---:|---:|---:|
| bridge-cam1 | 6.104 | 5.978 | 6.934 | 12.912 | 2 |
| bridge-cam2 | 4.784 | 4.693 | 4.551 | 9.244 | 2 |
| wall-cam1 | 4.697 | 4.593 | 4.531 | 9.124 | 1 |
| wall-cam2 | 4.468 | 4.356 | 4.444 | 8.799 | 1 |

Near — 0–.35 м от world AABB hull; значения mean display Y′/255, не энергия. Contact сравнивается при GTAO on, GTAO отдельно при contact off. Tank-only — разность двух contact on/off опытов с танком / без танка только в G-buffer. Для двух дальних поясов mean tank-only |ΔY′|≤.00118, p95=0, ни одного sampled пикселя с max RGB>2. В wall-cam2 общее contact+GTAO затемнение дальнего пола mean=1.360, но после исключения танка оно остаётся: это геометрия окружения, а не доказанный шлейф танка.

На границе видимых поверхностей contact mean=2.485 / 4.735 / 5.195 / 3.211; GTAO отдельно=3.836 / 7.292 / 6.476 / 5.753. Маска границы — соседний скачок world y>.18 м или normal.y>.25; она включает кромки пропов и танка. Вторая маска `otherSurface` включает и сам танк: её затемнение не является само по себе доказательством межповерхностной утечки. Для отдельных distant probes сохранены world guides 3×3; крупный filtered-mask выброс соседствует с верхом танка и полом на разных глубинах. Его подавление кандидатом не улучшило beauty A/B достаточно для принятия.

**Temporal:** по всем 4 видам × 2 snapshot общий конечный framebuffer после подходов с x−2 и x+2 м имеет max RGB=0; contact raw/filtered/GTAO max=0. Промежуточные ±1 м кадры сохранены. Это точные кинематические rendered poses при неподвижных остальных объектах, фиксированной камере и frameNo; не физическая траектория Rapier, не проверка input/interpolation. Во время подходов материал/свет/остальной мир не обновлялись.

**Fallback:** штатная policy на High скрывает blob при каждом rendered pose и при отдельном подъёме root на 2 м. Диагностически вызванная fallback policy ставит плоскость на y=.035 м над полом, размер 7.4375×7.4375 м; принудительное включение добавляет 1.091–1.541 Y′ near и .045–.115 в поясе 1.35–2.2 м. Это действительно более широкое пятно, но в исследованном High оно не активно. Не добавлялось исправление в `tank.js` и не менялись фары.

**T-062 контроль:** штатная underBridge near 5.866→5.816, far=0, возврат strength=0 даёт 0; без танка в G-buffer near .157→.137. Критерий сохранения контакта 4–10 соблюдён. Это отдельная исходная fixture до включения фары; во всех новых факторных A/B фара включена.

## Достоверность и handoff интегратору

- Маска пола восстановлена из actual alpha-aware G-buffer 480×270, readback в 400×225; floor y±.08 м, world normal.y>.97. Всего 1325 независимых mesh-ray проб: 1324 совпали с полом и world position в пределах .10 м; один sample wall-cam1 попал на край (ошибка 2.77 м). В этой ограниченной выборке точность 99.92%; единичные edge maxima нельзя считать полностью чистыми. Все N/квантили/координаты камер находятся в отчёте.
- Contact shader, geometry helpers, filter и ContactOcclusionPass базы/текущего мира совпадают после нормализации CRLF→LF; SHA фрагментов в summary. Отличие полного file SHA вызвано концами строк. Между baseline/current также есть чужие T-063 правки солнца/материалов: эти два snapshot — контекст, **не однофакторное A/B contact**. Все выводы о факторе получены внутри одного snapshot.
- 16 taps дают направленные пространственные лопасти, их вклад зависит от камеры; тест сохраняет per-tap raw/filtered numbers. Калибровка gain 9/радиус 1.35 не менялась. QA-кандидат ограничивает только runtime contact-filter material, восстанавливает исходный shader; SSGI не менялся.
- `node --test --test-concurrency=1 tools/qa/t063-contact.test.mjs`: **2/2 PASS**; тесты проверяют метры/угловые расстояния и чувствительность локальной метрики к пятну при малом общем среднем. GPU assertions проверяют endpoint/round-trip/High blob; green runner не равен художественной приёмке.
- Не проверены: другие карты/корпуса/наклоны, физическая траектория и camera interpolation, скорость/фреймтаймы, вклад скрытой геометрии, точное соответствие жалобе владельца. Оба wall/bridge места находятся в одном окружении моста; это не выборка всех типов стен.
- Следующий шаг при сохранении жалобы — получить воспроизводимые позу/камеру исходного кадра и применить те же layer A/B. Глобально уменьшать AO/contact по этому пакету оснований нет. Код production и чужие WIP не менять по итогам этого отрицательного опыта.

Команды воспроизведения (новые уникальные labels):

```powershell
node --test --test-concurrency=1 tools/qa/t063-contact.test.mjs
powershell -NoProfile -ExecutionPolicy Bypass -File tools/qa/t063-gpu.ps1 --focus t063contact --label <before> --game-revision b348917
powershell -NoProfile -ExecutionPolicy Bypass -File tools/qa/t063-gpu.ps1 --focus t063contact --label <current>
```

Изменены только `contact.md`, `t063-contact.mjs`, `t063-contact.test.mjs`, evidence/contact и qa/out; без add/commit/push. `screenLighting.js` не изменён этим пакетом.
