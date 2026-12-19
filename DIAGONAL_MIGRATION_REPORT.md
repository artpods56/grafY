# grafY — raport migracji do Diagonal Architecture

**Fazy 0–6 zakończone. Opcjonalna faza 7 odłożona.** Zmiany są lokalne na
`refactor/diagonal-architecture-e2e`. Punkt startowy to `8ee07fc2d`. Po
`git fetch origin` scaliłem `origin/main` w `b630b5b0f`. Zweryfikowany
`git merge-base HEAD origin/main` to `cff90f823`. Nie było pusha, commitu
na `main`, wdrożenia ani połączenia z produkcyjną bazą danych. Względem
`origin/main` nie ma zmian w `apps/tiler` ani `apps/web`.

## Zakres

| Faza | Status | Wynik |
| --- | --- | --- |
| 0 | DONE | Dwutorowy skaner uprawnień, granice importów, charakterystyka błędów HTTP i efektów po commicie, markery pytest i szkielet testkit. |
| 1 | DONE | Lokalne rejestracje wyjątków, bootstrap, wspólne zależności, porty, adaptery i dev-only testkit. GitHub używa istniejącego portu Core. |
| 2 | DONE | Health, Admin, Catalog, Feedback, Auth, Workspaces, Credentials, Node Secrets i Node Fields. Zbiorcze odczyty, ponowna kontrola dostępu po I/O i jednorazowe logowanie OIDC przy błędzie wymiany. |
| 3 | DONE | Artifacts, Uploads i Library. Jeden właściciel zmian metadanych, `add_if_absent` w SQL i pamięci, I/O poza transakcjami w migrowanych ścieżkach, sprzątanie po commicie i cienkie CLI. |
| 4 | DONE | Projects, Collaboration, View Sessions, Reviews i Renders. Atomowy zapis Review w osobnym commicie `90452cf0e`, trwały audyt odmowy po rollbacku, wspólny budżet renderowania i zbiorcze metadane. |
| 5 | DONE | Digests w Workbench, jeden runtime na parę Workspace i Project, odczyt klucza Agenta w transakcji przyjęcia, podział huba, MCP przez REST i grafy_client. |
| 6 | DONE | Testy przy właścicielach, w głównym `tests/` tylko `architecture/` i `e2e/`. Usunięte stare ścieżki API, zadeklarowane zależności, włączone reguły AST, [ADR 0034](docs/adr/0034-diagonal-architecture.md) i [mapa właścicieli](AGENTS.md). |
| 7 | SKIPPED | Dodatkowe grupowanie modułów Core zmieniłoby importy wielu rodzin po potwierdzeniu zgodności digestów. Proponuję osobne zmiany kolejno dla spatial i raster, następnie kontraktów, nodes i artifacts. Po każdej grupie sprawdzić importy, digest każdej rodziny oraz jej testy. |

## Weryfikacja

Wyniki poniżej pochodzą z końcowych przebiegów dla wskazanych obszarów.
Zestawy częściowo się pokrywają. Nie sumuję ich ani nie traktuję jako jednego
uruchomienia całego repozytorium. Nie było pominiętych testów w tych przebiegach.

| Kontrola | Wynik |
| --- | --- |
| Wszystkie dodane i zmodyfikowane pliki Python względem `origin/main`, w tym przeniesione | 611 plików. `uv run ruff format --check` i `uv run ruff check` bez uwag, `uv run basedpyright` 0 błędów, ostrzeżeń i not. |
| `bun run --cwd apps/web --bun check:api` i porównanie pliku z bazą | Identyczne bajty JSON. 121 ścieżek, 147 operacji, 348 schematów. Typy klienta bez zmian. |
| `uv run pytest -c pytest.ini tests/architecture` | 147 zaliczonych, w tym 21 testów deklaracji uprawnień. Bazowy zestaw architektury miał 112 testów. |
| Ostatnia bramka przenosin testów | 2319 zaliczonych, w tym architektura, Core, Workbench, Storage, Shared, pluginy, skrypty, infrastruktura, E2E i przeniesione obszary API. |
| Persistence | 188 zaliczonych z włączonym PostgreSQL i SQLite. |
| Wszystkie 19 obszarów w `apps/api/tests/features` i realtime | 1348 zaliczonych w pięciu grupach po 133, 285, 382, 173 i 375. |
| Testkit, transakcje Artifacts, Feedback, atomowość Review i migracje | 100 zaliczonych. W tym 5 testów samego `GuardedStorage` i 19 przypadków atomowości Review (10 SQLite, 9 PostgreSQL). |
| MCP i `libs/client` | 165 zaliczonych. |
| Tożsamość implementacji | 70 z 70 identycznych wpisów w rejestrze przed przeniesieniem i po nim. Obejmuje 16 z Workbench, 13 z Core i 41 z pluginów. |
| Zależności i repozytorium | `uv lock --locked --offline`, walidacja prek i `git diff --check` przeszły. Drzewo produkcyjne API bez grafy-testkit. |

SHA-256 obu plików OpenAPI wynosi
`de574e1a22957a4d495f41fe73a9e922e9b6f1d21327f8936ad3ec80991cfb28`.
Statusy, nagłówki, obsługę OIDC, zakresy PAT i publikację po commicie sprawdzały
również testy zachowania. Skaner znalazł 150 tras, w tym sondy i WebSocket.
Dla 33 tras rozpoznał 37 powiązań z Core. Kolejnych 9 tras sprawdza uprawnienia
w kodzie feature'u. Testowe osłabienie zakresów obu operacji na kluczu Agenta
oraz propozycji i zwrotu Review zostało wykryte we wszystkich czterech przypadkach.

Testy korzystały z tymczasowych plików SQLite, osobnych baz i schematów
lokalnego PostgreSQL 15 oraz lokalnego MinIO z bramą nginx. Kontenery
testowe i ich sieć usunięto. `GuardedStorage` blokuje siedem metod, gdy
licznik aktywnych UoW w danym kontekście jest niezerowy. Testy obejmują
wyjątki, zagnieżdżanie i izolację zadań. Ostrzeżenia dotyczą Authlib,
adaptera dat SQLite, danych EXIF w teście Pillow i obliczeń Shapely.

## Podział pracy i przegląd

| Model | Wkład |
| --- | --- |
| Codex / gpt-6.3-astra | Architektura, integracja i przegląd diffów zewnętrznych modeli, fazy i commity, testy regresji, bramki oraz raport. Dodatkowe zadania Astra obejmowały granice AST, Feedback, Auth, Review i Collaboration, Runs, realtime, digests i podział testów postępu. |
| Astra, niezależne przeglądy `review_boot`, `review_guards`, `feedback_tx` i `boundaries` | Kontrola integracji, transakcji i testów. Przegląd ujawnił m.in. utracone krawędzie Review, brak kontroli ról w handlerach oraz przypadki współbieżności i zamykania runtime’ów. Poprawki mają testy regresji. |
| claudeAgent / claude-opus-5-5, high | Analiza wywołań i zależności PAT, mutacje Artifact i granice transakcji, podział runtime’u Agentów i usunięcie zagnieżdżonych UoW. |
| pi / Mistral 5 Flash, high lub max | Klienci i typowanie testów, GuardedStorage, bootstrap, tiler, model Agenta, obsługa błędów, projekcje członków, credentials i powiązane feature’y, modele Artifact, Uploads, Library, Projects, Renders oraz mapa właścicieli testów. |
| pi / Mistral 5 Nano | Szkielet pakietu testkit i włączenie do narzędzi budowania i lintowania. |
| claudeAgent / claude-sonnet-5-5 | Pierwsze testy charakterystyki błędów HTTP, zlecone przed zmianą strategii. Po korekcie bez nowych zleceń dla tego modelu. |

## Punkty do przeglądu

- Transakcja Review obejmuje rekord Artifact, głowę Project i receipt. Przechowywanie plików jest oddzielne. Po nieudanym zapisie metadanych może pozostać plik adresowany digestem. Natychmiastowe usunięcie mogłoby uszkodzić inną referencję.
- Przy usuwaniu w Library pozostaje wcześniej istniejące okno między sprawdzeniem ostatniej referencji i usunięciem obiektu po commicie. Nowy zapis współdzielący ten sam klucz w tym oknie wymagałby koordynacji wszystkich zapisujących albo odroczonego odśmiecania.
- Po przekroczeniu limitu czasu zamykania Agentów rozpoczęta transakcja żądania pozostaje po stronie żądania. Zamknięty runtime nie uruchomi dla niej modelu.
- Weryfikacja przepływu obrazów obejmuje obecne budowanie z archiwum rewizji i zachowuje kontrolę publikacji po ewentualnym przywróceniu workflow usuniętego w `7322ebdb6`. Testy używają atrap. Nie zmieniałem procesu publikacji.
- Poprawiłem też nieaktualne oczekiwania testów dotyczące `image.virtual_raster` i `json.data`, jawnie zarejestrowałem typ tekstowy w izolowanych testach kontraktów oraz uniezależniłem test OCR od dawnej nazwy pakietu. Nie zmieniłem publicznego formatu Review z ADR 0033.

## Historia

Wynik `git log --oneline refactor/review-evidence-contract..HEAD` sprzed
commitu samego raportu. Obejmuje też historię przejętą z `origin/main`
przez merge `b630b5b0f`.

```text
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
cff90f823 Merge pull request #564 from artpods56/refactor/project-canvas-views
4df4bc768 Merge pull request #565 from artpods56/refactor/review-evidence-contract
fbc307794 Merge pull request #563 from artpods56/docs/architecture-refactor-audit
4798e1916 refactor(web): remove dead legacy CSS, migrate remaining classes to StyleX
240886754 Merge pull request #562 from artpods56/fix/safari-graph-zoom-crash
f110eb369 Bound graph rendering layers to prevent Safari reloads when zooming out
```
