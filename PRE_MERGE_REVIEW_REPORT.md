# grafY przed scaleniem

Przegląd dotyczy lokalnej gałęzi `refactor/decompose-god-modules`. Punkty odniesienia to `origin/main` na `cff90f823` i koniec dekompozycji na `6ad63212d`. Wszystkie próby wykonano lokalnie. Bez dostępu do produkcji, publikacji gałęzi i tworzenia PR-a.

Po naprawie jednego P1 nie pozostały potwierdzone problemy P0 ani P1. Zaliczono 31/31 scenariuszy Chromium i 5539/5539 testów Vitest. Najważniejsze otwarte ryzyko to przyrost miejsca zajmowanego przez pliki bez referencji.

## Niezależny przegląd

Claude Opus 5.5 z ustawieniem high wykonał przegląd tylko do odczytu. Różnica do punktu kontrolnego obejmowała 851 plików. Opus zgłosił jedno P1 i cztery P2. Codex sprawdził każde zgłoszenie w kodzie i uruchomił testy.

| Priorytet | Ustalenie | Wynik weryfikacji |
| --- | --- | --- |
| P1 | Zmiana tożsamości 13 węzłów funkcyjnych | Potwierdzona. Pomiar wykazał także czternastą zmianę dotyczącą Mistral OCR. Naprawa w `93dffd342` chroni zapisane wyniki i ich zależności. |
| P2 | Retencja bajtów po usunięciu z Library | Potwierdzona, celowa. Po commicie można usunąć tylko obiekt własnego zakończonego uploadu bez innych referencji. Dla kluczy współdzielonych sprawdzenie ostatniego wiersza nie wykrywa równoległego zapisu, jeżeli bajty są już w magazynie, a metadane czekają na zatwierdzenie. |
| P2 | Koszt sprawdzania referencji do uploadu | Potwierdzony brak indeksu na `lower(bucket), lower(object_key)` w tabeli artefaktów. Zapytanie może skanować wiele wierszy. Pomiar na reprezentatywnej bazie i ewentualny indeks funkcyjny wymagają odrębnej migracji. |
| P2 | Pliki po konflikcie Review | Możliwe. `DecisionWriter.prepare` wykonuje I/O przed transakcją. Konflikt wycofuje wiersze, ale obiekt może pozostać. Zalecane wspólne sprzątanie offline dla Review i Library po zatrzymaniu wszystkich zapisów, również CLI, z uwzględnieniem manifestów i części plików. Takiego mechanizmu jeszcze nie ma. |
| P2 | Raporty w katalogu głównym | Zarzut przypadkowego dodania plików roboczych odrzucony. To zamówione wyniki prac. Doprecyzowano bazę porównania w `GOD_CLASSES_DECOMPOSITION_REPORT.md`. |

### Wpływ na zapisane wyniki

Z archiwum źródeł `cff90f823` uruchomiono tamten rejestr z jego własnym `uv.lock`. Na `6ad63212d` i po naprawie zgodnych z `origin/main` było 56 z 70 surowych digestów. Końcowy pomiar po zmianie klienta potwierdził 70 zgodnych kluczy zapisu wyników. Poprzednie 70/70 było prawdziwe dla porównania z `7778ee8f2`. Zmiany dotyczyły pięciu operatorów GIS, pięciu Sequence, dwóch Value, Text input i Mistral OCR. Zmiana klucza propaguje się do zależnych kroków i może wymusić płatne przeliczenie przy następnym Run.

Adapter funkcji identyfikuje teraz moduł implementacji. Rejestr nadal pokazuje rzeczywiste digesty kodu. Na granicy obliczania klucza wyniku `features/runs/published_results.py` rozpoznaje wyłącznie 14 dokładnych digestów po przeglądzie. Dla Mistral zmieniła się obsługa błędu połączenia, kontrakt udanej odpowiedzi pozostał ten sam. Test z migawką starego rejestru potwierdza 70/70 zgodnych kluczy wyników oraz zmianę każdego z nich po zmianie epoki. Przy zmianie implementacji należy usunąć odpowiadającą parę i zaktualizować migawkę testową zgodnie z ADR 0020. Nie zmieniano danych w bazie.

### Pozostałe granice

- Opus porównał deklaracje uprawnień 148 tras i rejestr 102 narzędzi MCP. Nie stwierdził utraty kontroli Workspace, zakresu PAT ani ograniczeń roli. Testy klienta sprawdzają też odpowiedź 403 po odebraniu prawa do recenzji i 404 po usunięciu członka.
- Nie znaleziono commitu pożyczonej transakcji. Sprawdzono m.in. odmowy po rollbacku, zapis Review, sesje OIDC, start i anulowanie Run, Agent oraz sprzątanie zrzutów Feedback. Sprawdzenie AST nie obejmuje dowolnego dziedziczenia, wyników fabryk i wszystkich ramek WebSocket. Testy współbieżności nie wykluczają każdego możliwego konfliktu blokad SQLite.
- Zweryfikowano importy migracji, dev PAT i rejestracji istniejących plików, ścieżki Justfile, pre-commit i Dockerfile. `uv sync --locked --no-dev --dry-run` wyklucza instalację testkit. Nie budowano obrazu wydaniowego API. Nie wykryto martwych importów usuniętych modułów. Przegląd ręczny realtime, widoków, renderowania, adapterów i repozytoriów wyników był mniej szczegółowy.

## Chromium

31 zaliczonych przypadków, bez pominięć. Uruchomiono seryjnie lokalny Next przez Node z webpackiem, FastAPI na losowym porcie, migracje do osobnej bazy SQLite i logowanie deweloperskie. Pliki `*.e2e.ts` uruchamia repozytoryjny runner `e2e` z silnikiem `@e2e-dev/web`. Pliki `*.playwright.ts` uruchamiał Playwright Test. Dla tej drugiej grupy użyto dostępnego lokalnie Chromium 160 (build 1259 zamiast brakującego 1255). Dla canvas i sheets zastosowano tymczasową konfigurację Chromium z profilem dotykowym iPhone 15 oraz profilem desktopowym. Nie uruchamiano WebKit. TIFF korzystał z czterech wygenerowanych skanów, tymczasowego MinIO i lokalnego tilera w Dockerze.

| Plik w `apps/web/tests/` | Sprawdzone zachowanie | Wynik |
| --- | --- | --- |
| `answer-format.e2e.ts` | Tworzenie formatu i uruchomienie zapisanego grafu z Schema Builder | 2/2 |
| `canvas-graphs.e2e.ts` | Skład nazwanego grafu na płótnie projektu | 1/1 |
| `core-flow.e2e.ts` | Logowanie, tworzenie, edycja na żywo i Run | 1/1 |
| `core-flow-phone.e2e.ts` | Edycja, zaznaczenie, Run i Review na telefonie | 1/1 |
| `mcp-presence.e2e.ts` | Klient MCP jako osobny uczestnik pokoju | 1/1 |
| `mcp-renders.e2e.ts` | Układ renderowany bez widza | 1/1 |
| `mcp-reviews.e2e.ts` | Akceptacja, korekta, odrzucenie i przekazanie propozycji | 1/1 |
| `mcp-views.e2e.ts` | Otwarcie widoku agenta z zachowaniem płótna | 1/1 |
| `project-view-route.e2e.ts` | Wejście z projektu i bezpośrednio przez Use | 1/1 |
| `projects-lifecycle.e2e.ts` | Zmiana nazwy, folder, gwiazdka, kopia, archiwizacja, przywrócenie i usunięcie | 1/1 |
| `schema-builder.e2e.ts` | Port i przeciągnięcie połączenia | 1/1 |
| `table-pipeline.e2e.ts` | CSV, tabela, Run i pobranie wyniku | 1/1 |
| `team-members.e2e.ts` | Zaproszenie, anulowanie, nadanie roli i odebranie dostępu | 1/1 |
| `version-history.e2e.ts` | Pobranie i przywrócenie wcześniejszej wersji | 1/1 |
| `view-reconnect.e2e.ts` | Ten sam URL po wymianie producenta | 1/1 |
| `view-use.e2e.ts` | Kolejka Edit i Use, cofnięcie prawa do decyzji | 1/1 |
| `keyboard.a11y.playwright.ts` | Otwarcie projektu, dodanie kroku i Escape z klawiatury | 1/1 |
| `screens.a11y.playwright.ts` | axe dla projektów, Workbench i Stage w obu motywach | 2/2 |
| `sandbox.a11y.playwright.ts` | axe dla UI kit i Credentials w obu motywach | 4/4 |
| `canvas.playwright.ts` | Wielkość tekstu na karcie i w oknie edytora, dotyk i desktop | 2/2 |
| `sheets.playwright.ts` | Długie przytrzymanie, cele dotykowe, przesunięcie arkusza i zamknięcie podpowiedzi | 4/4 |
| `tiff.playwright.ts` | RGB, gray16, alfa i wielostronicowy TIFF, kafle, zoom, przesunięcie, druga strona i izolacja Workspace | 1/1 |

Pierwszy przebieg desktopowy dał 13/16. Testy zakładały dawną etykietę odnośnika i dodatkowe kliknięcie po utworzeniu zespołu. Historia i telefon muszą zatwierdzić edycję tekstu przed zapisem. Telefon czeka również na gotowość pokoju. Dla TIFF sprawdzane są cztery miniatury i kolejno cztery aktywne skany. W laboratorium gestów długie przytrzymanie zaznacza teraz kartę przed obliczeniem dostępnych poleceń, jak w Workbench. Przesunięcie w Chromium korzysta z rzeczywistych zdarzeń dotykowych. Test rozmiaru tekstu czeka na montaż płótna. Zachowano kontrole wyniku, uprawnień, dostępności oraz progów rozmiaru. Nie stwierdzono regresji protokołu HTTP ani WebSocket.

Po podziale klienta API ponownie przeszło 16/16 testów desktopowych. Test mobilny początkowo zakładał, że adres kończy się identyfikatorem projektu. Pokój zdążył już dopisać parametr `?graph=…`. Wspólna funkcja `expectDraftSaved` weryfikuje zapis i dopuszcza ten wariant adresu. Powtórka mobilna przeszła 1/1. Powtórzenie testów dostępności ujawniło analogiczny wyścig w teście klawiatury, który dostał poprawny adres z `?graph=main`. Test porównuje teraz dokładną ścieżkę projektu i Workspace przez `url.pathname`. Po poprawce test klawiatury przeszedł dwukrotnie. Sześć pozostałych testów dostępności przeszło również po podziale klienta.

Powtórka gestów wykazała, że podczas animacji Chromium zwracało wysokość wiersza 47,9999847 px. Przed pomiarem test czeka na stabilne położenie poprzez próbne dotknięcie. Próg 48 px pozostał bez zmian. Dwa przebiegi testów canvas i sheets dały 12/12. W teście TIFF zimny start Next.js przekroczył czas przewidziany na kliknięcie menu. Teraz test korzysta ze wspólnej procedury logowania, która czeka na gotowość konta. Ostatni przebieg TIFF przeszedł 1/1. Wyniki w tabeli pochodzą z kilku uruchomień, w tym powtórek po poprawkach.

## Klient API w aplikacji webowej

Podział klienta zapisano w osobnym commicie `9c96f5799`.

Mistral 5 Flash (pi, high) przygotował podział modułów w katalogu tymczasowym. Mistral 5 Nano (pi, high) przygotował migrację importów przez TypeScript Compiler API. Codex sprawdził podział, zastosował migrację w 76 plikach produkcyjnych, rozdzielił atrapy w testach, przeniósł typy, zweryfikował zgłoszenia i przeprowadził testy.

| Moduł w `apps/web/src/lib/api/` | LOC po zmianie | Odpowiedzialność |
| --- | ---: | --- |
| `projects.ts` | 287 | Cykl życia projektu, foldery, historia, wspólna edycja i odczyt powiązań sekretów. Przed zmianą 539 linii. |
| `runs.ts` | 236 | Uruchamianie, anulowanie, instancje, wyniki i wywołania narzędzi grafu |
| `reviews.ts` | 99 | Decyzje Review i oznaczenia sprawdzonych wyników |
| `view-sessions.ts` | 20 | Odczyt sesji View z możliwością przerwania żądania |
| `renders.ts` | 28 | Renderowanie warstw geograficznych |
| `artifacts.ts` | 291 | Dostęp do artefaktów, danych tabelarycznych oraz przestrzennych |
| `uploads.ts` | 49 | Przesyłanie plików |
| `node-fields.ts` | 36 | Opcje pól konfiguracji węzła |
| `project-path.ts` | 14 | Kodowanie identyfikatorów i ścieżki Workspace oraz projektu |
| `contract.ts` | 426 | Nazwane typy z OpenAPI, jedyne bezpośrednie źródło importu wygenerowanego schematu |

Usunięto 452-wierszowy `workbench.ts`. Każdy z 71 przenoszonych eksportów ma jednego właściciela. Klientów importuje się bezpośrednio, również w testach. W `projects.ts` i `index.ts` nie ma pośrednich eksportów do wydzielonych klientów. Porównanie AST 59 dotychczasowych funkcji wykazało zmianę tylko w `listNodeFieldOptions`, gdzie ścieżkę składa wspólny helper. Nowe `getViewSession` zastępuje żądanie z hooka. Dodano testy ścieżek, sygnału anulowania, decyzji Review i kolejności warstw.

Test architektury porównywał ścieżkę bez rozszerzenia z nazwą kończącą się na `.ts`. Dodano sprawdzenie, że test widzi właściwy import w `contract.ts`, i usunięto bezpośrednie importy wygenerowanych typów z pozostałych modułów. Kontrola obejmuje też `apps/web/tests/`. Pomocnik tworzenia projektu i test TIFF używają tych samych typów co klient. Dwie nazwy dla `NodeSecretStatusResponse` zastąpiono jednym typem `NodeSecretStatus`. Zaktualizowano instrukcje w `apps/web/AGENTS.md`.

### Wcześniejsze awarie Vitest

Na punkcie kontrolnym przeszło 5532/5535 testów. Trzy nieaktualne założenia poprawiono osobno w `d5f0ddcba`. Schema Builder dostał w scenariuszu udanej konwersji obsługiwane pole tekstowe. Odrzucenie `enum` zachowuje własny test. Scenariusz rozgrupowania zaczyna od zaznaczonej karty i sprawdza odebranie jej zaznaczenia. Test menu konta wyszukuje je po etykiecie dostępności po przejściu na StyleX. Wszystkie 23 testy z trzech plików przeszły po poprawkach.

## Bramki lokalne

Zakresy testów Pythona częściowo się pokrywają. Nie należy sumować liczby testów z poszczególnych przebiegów.

| Kontrola | Wynik |
| --- | --- |
| Architektura, infrastruktura, dev PAT i CLI rejestracji artefaktów | 205 zaliczonych |
| Core application, API obejmujące uwierzytelnianie, Workspace, projekty, współpracę, Review, Run, Agent, Library, artefakty, Feedback i sesje View oraz przekrojowe E2E | 1288 zaliczonych, SQLite i lokalny PostgreSQL 15 |
| Po naprawie P1, architektura, rejestracja, identyfikacja implementacji i klucze wyników | 249 zaliczonych |
| Po naprawie P1, API Run, Workbench, Mistral i jądro Core | 878 zaliczonych, SQLite i lokalny PostgreSQL 15 |
| Ruff, formatowanie i basedpyright na zmienionych plikach Pythona | Bez błędów |
| `bun run --cwd apps/web --bun check:api` | Zgodny. SHA-256 pliku `apps/web/openapi/grafy.json` bez zmian, `de574e1a22957a4d495f41fe73a9e922e9b6f1d21327f8936ad3ec80991cfb28` |
| Wygenerowane typy klienta | `apps/web/src/lib/api/generated/grafy.ts` zgodny bajtowo z `origin/main` i punktem kontrolnym |
| TypeScript | `tsc --noEmit --incremental false` bez błędów |
| StyleX | 1226 modułów skompilowanych bez błędów |
| ESLint i Prettier | Kontrole zmienionych plików przeszły |
| Vitest przez Bun | 5539/5539 w 452 plikach. jsdom zgłosił brak pełnej obsługi nawigacji, bez błędu testu. |
| Build produkcyjny Next.js 16.2.9 przez Node, webpack | Powodzenie, 8/8 stron statycznych. Projekt używa Babel, a dane Browserslist wymagają odświeżenia. |
| Chromium | 31/31 przypadków w 22 plikach |

Lokalne serwery uruchamiano z izolowanymi kluczami i katalogami roboczymi. Po testach zakończono procesy, usunięto tymczasowe kontenery PostgreSQL, MinIO i tilera oraz ich sieć. Nie wykonano wdrożenia ani migracji na istniejącej bazie.

## Opis PR do wklejenia

### Rozdzielenie odpowiedzialności w API, Core i kliencie webowym

Przenosimy obsługę żądań i transakcji do modułów właściwych funkcji API. Core rozdziela współpracę, tożsamość i projekty na mniejsze przypadki użycia. Porządkujemy repozytoria SQL, narzędzia MCP i klienta TypeScript. Publiczne OpenAPI pozostaje bez zmian.

Usuwanie z Library chroni współdzielone pliki przed wyścigiem z równoległym zapisem. Dotychczasowe klucze wyników pozostają zgodne dla 70 operatorów dzięki mapowaniu 14 sprawdzonych wersji. Testy obejmują zmianę epoki wykonania i wykrywają niezamierzoną zmianę klucza.

Weryfikacja lokalna obejmuje SQLite, PostgreSQL, testy architektury, 31 scenariuszy Chromium, 5539 testów Vitest, TypeScript, StyleX i produkcyjny build Next.js.

Po scaleniu pozostają dwa zadania operacyjne. Trzeba zaplanować bezpieczne usuwanie osieroconych plików Library i Review oraz zmierzyć koszt sprawdzania referencji do uploadu przed dodaniem indeksu.

## Historia gałęzi od `origin/main`

Poniżej ujęto wszystkie 55 commitów. Pierwsza pozycja oznacza commit tego raportu, którego identyfikator powstaje po zapisaniu pliku. Dalej znajduje się pełny wynik `git log --oneline origin/main..841ad5721`. Aktualną listę z wszystkimi identyfikatorami zwraca `git log --oneline origin/main..HEAD`.

```text
HEAD      docs: record pre-merge review and Chromium verification
841ad5721 test(web): wait for stable browser state and enforce API types in Chromium fixtures
9c96f5799 refactor(web): split API clients by feature and enforce the OpenAPI type boundary
0dbbf5868 test(web): accept the saved graph query when the phone opens the live room
afe9c1b6e test(web): wait for the canvas and inspect each live TIFF scan
3ce6b488a test(web): exercise live room saves, project navigation and touch selection in Chromium
93dffd342 fix(runs): fingerprint function implementations and retain reviewed result keys across deployment
d5f0ddcba test(web): cover supported schema conversion, selected cards and the account menu
6ad63212d docs: report decomposition, local verification and digest constraints
496a27a15 test(architecture): enforce Core and MCP boundaries and document module owners
16c322764 refactor(api): isolate MAP sequences, service inputs, Geo readers and feedback submissions
e3ffc6217 refactor(persistence): separate SQL repositories and isolate Workbench sequence corrections
93aff924b refactor(core): group artifact, spatial, node configuration and provider concerns
23261403a refactor(api): separate feature workflows and MCP tools and protect reusable Library objects
1a537dc14 refactor(core): compose collaboration, identity and project workflows and trace delegated checks
7778ee8f2 docs: report diagonal migration results and remaining tradeoffs
b9c77d731 docs: record diagonal ownership, promotion rules and transaction boundaries
78278cf97 test: colocate Python suites with their owners and split cross-package fixtures
a5c95c619 test(auth): follow constructed handlers and pin feature authorization checks
fc700c39d test(architecture): enforce diagonal boundaries and declare all workspace edges
79887750f refactor(realtime): separate room membership, presence, progress and backpressure
5427b09a2 refactor(agents): scope turn ownership, key reads and shutdown to the active runtime
2e3c3a2e8 refactor(runs): centralize demand ownership and serialize admission with cancellation
27fd1c58d refactor(mcp): isolate the REST adapter and move construction to bootstrap
0bad62829 refactor(workbench): own implementation identity and resolve parent family imports
0aeb50c68 perf(renders): reuse workspace metadata for thumbnails and source views
1e54e9b29 refactor(renders): batch card reads and share the drawing budget across three handlers
90452cf0e fix(reviews): commit the decision artifact, project head and receipt atomically
b2932c6f8 refactor(reviews): colocate four decision workflows and isolate the evidence engine
a65904ade refactor(collaboration): share committed command fanout and separate room handlers
89416d5dc refactor(projects): split ordered project routes and share the head contract with rooms
e0f04f5b2 refactor(view-sessions): separate candidate state from live revision and presence checks
d9b6e5b9a refactor(library): delegate artifact removal and isolate instance provenance
e7100d916 refactor(uploads): isolate lifecycle handlers and reload concurrent completion after rollback
d130ab3f7 refactor(artifacts): colocate typed contracts, services and routers by artifact family
b46384620 refactor(artifacts): stage writes in caller transactions and isolate storage I/O
a39e730fb refactor(api): colocate credentials, node secrets and field options behind leaf contracts
1702715fa test(testkit): share typed credential and node binding fakes
57fe38238 refactor(auth): commit login consumption before exchange and split session workflows
d7ac328b9 refactor(catalog): colocate pack and snapshot views and give artifacts authoring policy
15487884b refactor(workspaces): batch membership and workspace projections and colocate HTTP routes
8b7ea7e1b refactor(api): colocate probes, admin and feedback with commit-safe screenshot handling
bdeeaa230 refactor(api): expose request dependencies separately from lifespan resources
e901058aa refactor(api): share authentication dependencies, project tenancy and member presentation
7553895d1 refactor(api): register feature errors locally and share the HTTP failure envelope
383d3e32d refactor(api): inject OIDC and agent model adapters and pin SDK HTTP transports
224bc687c refactor(api): separate tiler, WMS and GitHub adapters from artifact services
fc149978b refactor(api): extract bootstrap wiring, lifespan, router registration and shared configuration
73b78fe36 test(auth): distinguish PAT dependencies from metadata and trace local handlers
991901ba7 refactor(testkit): isolate API fixtures and align client tests with the installed HTTP stack
caccca817 test(testkit): guard storage during transactions and migrate network fixtures
b630b5b0f Merge remote-tracking branch 'origin/main' into refactor/diagonal-architecture-e2e
018c73a18 test(auth): follow router dependencies and handler calls when checking PAT scopes
398861ec8 refactor(testkit): share isolated SQL fixtures and transactional project fakes
3efd1e800 test(architecture): enforce diagonal import boundaries and pin HTTP and replay behavior
```
