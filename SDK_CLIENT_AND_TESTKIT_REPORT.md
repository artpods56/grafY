# Typowany klient grafY i testkit

Gałąź lokalna `refactor/typed-sdk-client-testkit` powstała w tym samym worktree z `main` i `origin/main` na `cef310ed7822f48a34e0311c5478bd793fb28e73`. Gałąź pozostała lokalna, bez wdrożenia. Testy korzystały wyłącznie z lokalnych danych.

## Decyzje

Punktem odniesienia był płytki klon [stacking-hq/ksef2](https://github.com/stacking-hq/ksef2/tree/5e7a6f4), usunięty po analizie. Z protokołu middleware, implementacji uwierzytelniania, wyjątków, obsługi cyklu życia i transportu testowego pochodzą pomysły na wstrzykiwanie transportu, kompozycję obsługi żądania, centralne parsowanie i testy z kolejką odpowiedzi. Rozdzielenie operacji HTTP od wygodnych metod zasobów odpowiada podziałowi na endpointy i klientów w ksef2. Szczegóły decyzji zawiera [ADR 0035](docs/adr/0035-typed-sdk-client-and-testkit.md).

- `GrafyClient` pozostaje asynchroniczny. Używa go MCP, a `httpx.ASGITransport` wymaga asynchronicznego HTTPX. Klient obsługuje zwykły HTTPS, aplikację ASGI oraz wstrzyknięty transport testowy. Kontekst klienta zamyka jego sesję HTTP. Aplikacją zarządza fixtura.
- `client.projects`, `client.runs` i pozostałe fasady zachowują dotychczasowe operacje złożone. `client.endpoints.<domena>` pokrywa wszystkie **147 operacji HTTP na 121 ścieżkach w 16 domenach**. `ApiResponse[T]` udostępnia zwalidowane `.data`, status, nagłówki i oryginalną odpowiedź. Typy UUID oraz daty są dostępne bez ręcznego parsowania.
- `client.raw` używa tego samego transportu, nagłówków i ciasteczek. Błędy HTTP pozostają odpowiedziami do zbadania. `error_body` waliduje wspólną kopertę. W ścieżce typowanej middleware rozróżnia błędy transportu, odpowiedzi serwera, uwierzytelnienia, uprawnień, konfliktu, braku zasobu i walidacji. Podpisany zapis do magazynu nie dziedziczy poświadczeń API. Nie ma automatycznego odświeżania PAT ani ponawiania operacji zapisu.
- `uv run python -m scripts.generate_sdk` czyta `apps/web/openapi/grafy.json` i generuje `wire.py`, metody domenowe oraz powiązania testkitu. Kontrakt obejmuje 348 schematów, w tym 308 obiektów. Testy porównują wygenerowane pliki, pola wymagane, nazwy operacji, czasowniki i szablony ścieżek. SDK nie importuje aplikacji API ani testkitu. Dla strumieni, przekierowań i odpowiedzi bez pełnego schematu generator jawnie obsługuje ograniczenia OpenAPI. Przy wysyłaniu odróżnia brak pola od jawnego `null`.
- `asgi_client(app, session=...)` oraz `asgi_client(app, token=...)` tworzą izolowanych aktorów. `builtin_sdk`, `TestSDK(browser)` i `RoomHarness.api` pozwalają pisać testy synchroniczne na pętli aplikacji i współdzielić ciasteczka z WebSocketem. Usunięto 10 plików starych wrapperów HTTP, razem 1164 wiersze.

## Migracja testów

**39 modułów HTTP, 306 bezpośrednio zmienionych funkcji testowych**. Te moduły zawierają łącznie 448 funkcji testowych. Część korzysta ze zmigrowanych helperów, część dotyczy innych zachowań. Liczba 306 wynika z porównania AST funkcji `test_*` względem `main` i nie obejmuje zmian wyłącznie w helperach. Poza tabelą zmieniły się rejestracja fixtury w `conftest.py` i pojedynczy import w `test_mcp_views.py`.

| Obszar | Moduły | Funkcje w modułach | Zmienione funkcje | Wywołania przez .raw |
| --- | ---: | ---: | ---: | ---: |
| admin | 1 | 2 | 2 | 7 |
| agents | 1 | 14 | 14 | 10 |
| artifacts | 4 | 50 | 35 | 37 |
| auth | 1 | 25 | 25 | 44 |
| catalog | 2 | 6 | 2 | 7 |
| collaboration | 3 | 44 | 10 | 6 |
| credentials | 2 | 8 | 3 | 21 |
| feedback | 1 | 5 | 5 | 15 |
| library | 4 | 53 | 53 | 45 |
| mcp | 2 | 19 | 3 | 6 |
| node_secrets | 2 | 16 | 5 | 2 |
| projects | 5 | 43 | 41 | 92 |
| renders | 1 | 38 | 6 | 15 |
| reviews | 1 | 32 | 32 | 13 |
| runs | 5 | 53 | 48 | 40 |
| uploads | 2 | 30 | 13 | 8 |
| view_sessions | 1 | 6 | 6 | 7 |
| workspaces | 1 | 4 | 3 | 6 |
| **Łącznie** | **39** | **448** | **306** | **381** |

Ostatnia kolumna liczy miejsca wywołania w kodzie, również w helperach. Obejmuje odmowy dostępu, izolację Workspace i PAT, konflikty, błędne żądania, testy nagłówków, przekierowań, ETag, przesyłania bajtów i strumieni. Dokładny kształt JSON-u można sprawdzić w oryginalnej odpowiedzi. Poza kontraktem REST pozostały komunikaty WebSocket, MCP JSON-RPC, sondy zdrowia, syntetyczne trasy do testów middleware, próby z konkretnym adresem peer oraz bezpośrednie testy dostawców i bramy storage.

Porównanie 127 plików w `apps/api/tests` i `tests/e2e` wykazało 1190 funkcji testowych przed i po migracji. Liczba instrukcji `assert` wzrosła z 5551 do 5635. Nie zniknął żaden test, w żadnym nie spadła liczba asercji. Osobne porównanie liczników jawnych kodów HTTP w asercjach każdego modułu nie wykazało ubytków. To kontrola struktury. Zachowanie sprawdzają uruchomienia pytest.

## Weryfikacja

| Bramka | Wynik |
| --- | --- |
| `uv run basedpyright` | 0 błędów, 0 ostrzeżeń w głównym workspace |
| `uv run ruff format --check`, `uv run ruff check` i `uv run ruff check --select TID252` | 1119 sformatowanych plików, 0 naruszeń |
| `uv run python -m scripts.generate_sdk --check` | brak różnic |
| `bun run --cwd apps/web --bun check:api` | zgodny klient Web, eksport OpenAPI identyczny bajt po bajcie |
| `tests/architecture` | 160 zaliczonych |
| `libs/client/tests` i `libs/testkit/tests` | 147 zaliczonych |
| Testy obszarowe API z SQLite, PostgreSQL i bramą MinIO | 1508 zaliczonych w 10 grupach, w tym 42 z katalogu adapterów. Zmodyfikowane później asercje sprawdzono ponownie |
| `uv run pytest -c pytest.ini -q` | **4079 zaliczonych, 0 pominiętych, 165 ostrzeżeń** w 754,04 s. Obejmuje testy architektury, API i MCP, biblioteki, wtyczki, E2E, skrypty i migracje |
| Tiler w osobnym środowisku Python 3.13 | 214 zaliczonych z lokalnym obrazem `grafy-tiler:local`, 0 błędów basedpyright, Ruff i TID252 |
| Paczki wheel | Obie zbudowano offline. Sprawdzono zawartość, import z wheel i wywołania fasady, metod wygenerowanych oraz raw na transporcie testowym |
| `git diff --check main..HEAD` | brak problemów |

Wyników obszarowych nie należy sumować z pełnym przebiegiem. W pełnym przebiegu pozostały ostrzeżenia bibliotek Authlib, Shapely, Pillow i adaptera dat SQLite. Pierwsze wspólne uruchomienie dało 4078 zaliczonych i jeden błąd. Wykorzystałem ponownie lokalną bazę po próbie migracji, która pozostawiła 37 tabel. Test migracji prawidłowo odmówił startu na niepustej bazie. Na kolejnej pustej bazie sprawdziłem migrację w górę, zgodność schematu, wycofanie zmian oraz ponowną migrację do rewizji `0011_review_grant`. Do ostatecznego pełnego uruchomienia utworzyłem niezależną bazę i przed startem sprawdziłem, że nie ma w niej tabel. Zabezpieczenie pozostało bez zmian.

Osobne uruchomienie Ruff wewnątrz Tilera dało początkowo 10 błędów I001. Zależnie od katalogu roboczego Ruff inaczej grupował `grafy_tiler`. Jawna deklaracja pakietu lokalnego i sortowanie importów w 10 plikach testów zapewniły jednakowy wynik w obu trybach. Żadna reguła nie została wyłączona.

Usunięto płytki klon referencyjny, tymczasowe dane i cache tej sesji oraz lokalne kontenery PostgreSQL, MinIO i bramy. Po zamknięciu stosu lista jego kontenerów, sieci i wolumenów była pusta. Nie usuwano współdzielonych obrazów ani istniejących środowisk programistycznych.

## Podział pracy

- Codex, GPT-6.3 Astra — architektura, analiza ksef2, transport, middleware, modele, testkit, integracja generatorów, MCP, współpraca, przegląd i korekty migracji, audyt oraz wszystkie końcowe bramki.
- Pi, Mistral 5 Flash — generator metod domenowych oraz równoległe porty projektów, tożsamości, dostępów, runów, recenzji, sesji widoku, agentów, feedbacku, katalogu, poświadczeń, sekretów, artefaktów, uploadów i renderowania.
- Pi, Mistral 5 Nano — inwentaryzacja testów i asercji oraz migracje Library.
- Sześć zadań zakończyło się po zapisaniu zmian błędem 402 limitu OpenRoutera. Dotyczyło to generatora i pięciu grup testów. Ich zmiany zostały przejrzane, dokończone i zweryfikowane lokalnie przez głównego wykonawcę.

## Historia lokalna

Poniżej wynik `git log --oneline --reverse main..HEAD` przed osobnym commitem zapisującym ten raport.

```text
beb0c7485 feat(client): share async transport and credentials across checked and raw requests
1287e20f1 feat(client): generate typed OpenAPI resources and bind them to ASGI test actors
8aea01395 test(client): compare encoded path parameters and verbs for every OpenAPI operation
24aed9654 test(api): exercise users, browser sessions and workspace access through the SDK
85e1fcce4 test(api): use typed requests and responses for project lifecycle and scoping
4e7aae8fd test(api): assert library items and folders through typed actors
58aae5cd8 test(api): verify uploads, artifact lineage, geo layers and renders through the SDK
a03804265 test(api): bind run and collaboration setup to the room actor
55c0446bb test(api): check review decisions and view sessions with wire models
596c5ce60 test(api): cover agent turns and feedback with typed calls
19b4745a8 test(api): validate catalog, credentials and node secrets with typed actors
b11796baf test(mcp): arrange artifact and source operations through the REST SDK
42bb4de12 refactor(testkit): retire duplicate REST wrappers and document the SDK boundary
b0f77a2b2 chore(tiler): classify local imports consistently in workspace and standalone lint
```
