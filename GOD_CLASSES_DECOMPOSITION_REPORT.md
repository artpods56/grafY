# Dekompozycja serwisów grafY

Gałąź lokalna `refactor/decompose-god-modules` powstała na punkcie kontrolnym `refactor/diagonal-architecture-e2e` (`7778ee8f2`). Przy rozpoczęciu pracy była już aktywna na tej rewizji. Punkt kontrolny pozostał bez zmian. Nie wykonano push ani operacji na produkcji.

W `apps/api/src/grafy_api/features/` z 17 plików przekraczających 450 linii nie został żaden. W Core trzy serwisy aplikacyjne składają przypadki użycia w swoich pakietach. Względem `7778ee8f2` zachowano OpenAPI, zestaw 102 narzędzi MCP i 70 digestów. Wcześniejsze zmiany względem `origin/main` oraz późniejszą korektę identyfikacji węzłów opisuje `PRE_MERGE_REVIEW_REPORT.md`. Dwie istotne granice zakresu to retencja współdzielonych plików po usunięciu wpisu Library i zależność digestów od dokładnej treści części plików Core, Workbench i wtyczek.

## Fala 0 i skan po zmianach

Skan objął wszystkie pliki Python w `apps/api/src/`, `libs/*/src/` i `plugins/*/src/`. LOC oznacza liczbę fizycznych linii z komentarzami i pustymi wierszami. Liczba metod obejmuje bezpośrednie definicje synchroniczne i asynchroniczne w AST klasy, w tym konstruktor i właściwości. Kandydat to plik powyżej 450 LOC lub zawierający klasę z ponad 12 metodami. Ten filtr kwalifikuje też protokoły, deklaracje i fasady. Wiersze obszarów częściowo się pokrywają.

| Zakres | Pliki przed → po | Powyżej 450 LOC | Klasy z ponad 12 metodami | Kandydaci |
| --- | ---: | ---: | ---: | ---: |
| Cały skan | 671 → 767 | 74 → 47 | 38 → 34 | 89 → 69 |
| API | 304 → 369 | 22 → 2 | 11 → 8 | 28 → 10 |
| API features | 233 → 284 | 17 → 0 | 8 → 5 | 21 → 5 |
| Core | 128 → 151 | 18 → 14 | 12 → 11 | 23 → 21 |
| Core application | 6 → 24 | 3 → 0 | 3 → 2 | 3 → 2 |
| Persistence | 36 → 43 | 3 → 0 | 4 → 4 | 4 → 4 |
| Workbench | 50 → 51 | 6 → 6 | 0 → 0 | 6 → 6 |
| Plugins | 78 → 78 | 18 → 18 | 0 → 0 | 18 → 18 |

## Podziały i przenosiny

Liczby w nawiasach przy klasie oznaczają liczbę metod przed i po w klasie udostępnianej wywołującym. Przy modułach po prawej podano LOC. Nazwy bez katalogu są względne wobec katalogu pliku po lewej. Kolumny pokazują rozmiar poszczególnych odpowiedzialności. Ekstrakcja dodaje importy, jawne delegowanie i dokumentację, więc łączna liczba linii wzrosła.

### Core

Ścieżki względem `libs/core/src/grafy_core/`.

| Plik lub klasa | LOC przed | Moduły po podziale i LOC |
| --- | ---: | --- |
| `application/collaboration.py` · `CollaborationService` (27 → 11) | 1574 | `collaboration/__init__.py` 336, `collaboration/checkpoints.py` 260, `collaboration/commands.py` 243, `collaboration/guard.py` 243, `collaboration/outcomes.py` 77, `collaboration/receipts.py` 180, `collaboration/review.py` 220, `collaboration/rooms.py` 449 |
| `application/identity.py` · `IdentityService` (37 → 23) | 1189 | `identity/__init__.py` 319, `identity/administration.py` 155, `identity/authorization.py` 106, `identity/invitations.py` 368, `identity/memberships.py` 193, `identity/provisioning.py` 226, `identity/tokens.py` 249 |
| `application/projects.py` · `ProjectService` (20 → 16) | 504 | `projects/__init__.py` 228, `projects/_rows.py` 91, `projects/archive.py` 83, `projects/folders.py` 188, `projects/queries.py` 104, `projects/user_state.py` 75 |
| `artifacts.py` | 553 | `artifacts/__init__.py` 553 |
| `artifact_collections.py` | 431 | `artifacts/collections.py` 431 |
| `file_artifacts.py` | 84 | `artifacts/files.py` 84 |
| `canonical_conversions.py` | 314 | `artifacts/conversions.py` 314 |
| `nodes.py` | 267 | `nodes/__init__.py` 267 |
| `config_ui.py` | 620 | `config_ui.py` 329, `nodes/config_extensions.py` 171, `nodes/config_predicates.py` 156 |
| `provider_http.py` | 247 | `provider_http.py` 162, `providers/clients.py` 87 |
| `spatial_maps.py` | 242 | `spatial/maps.py` 242 |
| `spatial_metadata.py` | 48 | `spatial/metadata.py` 48 |
| `spatial_storage.py` | 65 | `spatial/storage.py` 65 |
| `spatial_styles.py` | 213 | `spatial/styles.py` 213 |

### API i MCP

Ścieżki względem `apps/api/src/grafy_api/`.

| Plik lub klasa | LOC przed | Moduły po podziale i LOC |
| --- | ---: | --- |
| `adapters/mcp/tools/canvas.py` | 1292 | `canvas/__init__.py` 48, `canvas/agents.py` 106, `canvas/cards.py` 217, `canvas/connections.py` 134, `canvas/editing.py` 220, `canvas/layout.py` 292, `canvas/nodes.py` 213, `canvas/read.py` 154 |
| `adapters/mcp/tools/views.py` | 1314 | `views/__init__.py` 31, `views/inspection.py` 265, `views/layout.py` 143, `views/models.py` 192, `views/mutations.py` 216, `views/revision.py` 271, `views/tool_calls.py` 295 |
| `features/renders/draw.py` | 1142 | `draw/__init__.py` 1, `draw/canvas.py` 388, `draw/composition.py` 161, `draw/geo.py` 221, `draw/panes.py` 318, `draw/primitives.py` 176 |
| `features/renders/resolution.py` | 977 | `resolution/__init__.py` 1, `resolution/canvas.py` 159, `resolution/common.py` 62, `resolution/content.py` 418, `resolution/geo.py` 189, `resolution/geojson.py` 104, `resolution/pane.py` 139, `resolution/service.py` 115 |
| `features/artifacts/images/service.py` · `ArtifactImageService` (14 → 9) | 1376 | `service.py` 331, `targeting.py` 162, `windows.py` 250, `masking.py` 94, `padding.py` 184, `transforms.py` 300, `rendering.py` 259 |
| `features/artifacts/source/service.py` · `ArtifactSourceViewService` (8 → 7) | 518 | `service.py` 234, `decoding.py` 219, `views.py` 150 |
| `features/artifacts/geo/service.py` · `ArtifactGeoService` (7 → 5) | 830 | `service.py` 259, `sources.py` 228, `queries.py` 225, `render_layers.py` 254 |
| `features/artifacts/geo/tiles.py` · `ArtifactGeoTileService` (7 → 7) | 611 | `tiles.py` 387, `feature_data.py` 145, `tile_rendering.py` 143 |
| `features/credentials/service.py` · `CredentialService` (39 → 17) | 758 | `service.py` 234, `records.py` 189, `field_options.py` 140, `verification.py` 145, `workflow.py` 336 |
| `features/node_secrets/service.py` · `NodeSecretService` (27 → 10) | 774 | `service.py` 307, `binding.py` 205, `selection.py` 136, `resolution.py` 298, `state.py` 61 |
| `features/feedback/service.py` · `FeedbackService` (13 → 10) | 382 | `service.py` 275, `submission.py` 177 |
| `features/runs/_engine/contract.py` · `NodeContractBinder` (15 → 7) | 1018 | `contract.py` 370, `contract_types.py` 134, `contract_validation.py` 394, `incoming_edges.py` 250 |
| `features/runs/_engine/node_execution.py` · `NodeExecutionService` (3 → 3) | 753 | `node_execution.py` 304, `map_failures.py` 178, `map_memo.py` 74, `map_progress.py` 87, `map_sequences.py` 203 |
| `features/runs/node_runner.py` · `NodeComputationRunner` (7 → 5) | 490 | `node_runner.py` 353, `_engine/service_inputs.py` 178 |
| `features/runs/router.py` | 632 | `router.py` 164, `calls.py` 210, `instances.py` 278, `http.py` 96 |
| `features/agents/_engine/turn_task.py` | 484 | `turn_task.py` 335, `stream.py` 174 |
| `features/agents/toolbox.py` | 657 | `toolbox.py` 417, `tool_definitions.py` 255 |
| `features/catalog/packs.py` | 551 | `packs.py` 221, `definitions.py` 340 |
| `features/catalog/schemas.py` | 726 | `schemas.py` 285, `artifact_schemas.py` 156, `port_schemas.py` 282 |
| `features/projects/schemas.py` | 515 | `schemas.py` 252, `check_schemas.py` 83, `document_schemas.py` 200 |
| `realtime/presence.py` · `RoomPresence` (18 → 6) | 561 | `presence.py` 265, `pat_presence.py` 333 |

### Repozytoria SQL

Ścieżki względem `libs/persistence/src/grafy_persistence/adapters/repositories/`.

| Plik lub klasa | LOC przed | Moduły po podziale i LOC |
| --- | ---: | --- |
| `projects.py` · `SqlProjectRepository` (22 → 22) | 931 | `projects.py` 318, `project_browser.py` 205, `project_filing.py` 306, `collaboration.py` 228 |
| `runs.py` · `SqlResultStoreRepository` (13 → 13) | 731 | `runs.py` 215, `results.py` 273, `result_pointers.py` 340 |
| `identity.py` · `SqlIdentityRepository` (39 → 39) | 472 | `identity.py` 372, `workspace_memberships.py` 125, `security_audit.py` 54 |

### Workbench

Ścieżki względem `libs/workbench/src/grafy_workbench/`.

| Plik lub klasa | LOC przed | Moduły po podziale i LOC |
| --- | ---: | --- |
| `sequence/nodes.py` | 424 | `nodes.py` 276, `corrections.py` 166 |

## Pozostali kandydaci ze skanu początkowego

Poniższa tabela uzupełnia podziały o pozostałe pliki wskazane w fali 0. Ścieżki zaczynają się od nazwy pakietu. W kolumnie klas podano tylko te, które przekraczały próg metod. Wpis „digest” oznacza, że plik jest bezpośrednim składnikiem co najmniej jednego aktualnego digestu.

| Plik | LOC przed → po | Klasa i metody przed | Decyzja |
| --- | ---: | --- | --- |
| `grafy_api/features/agents/_engine/runtime.py` | 261 → 262 | `TurnEngine` 13 | fasada lub koordynacja jednego cyklu życia |
| `grafy_api/features/auth/dependencies.py` | 437 → 437 | `AuthService` 31 | fasada lub koordynacja jednego cyklu życia |
| `grafy_api/features/runs/service.py` | 249 → 249 | `RunService` 14 | fasada lub koordynacja jednego cyklu życia |
| `grafy_api/realtime/hub.py` | 406 → 414 | `ProjectRoomHub` 31 | fasada lub koordynacja jednego cyklu życia |
| `grafy_api/realtime/protocol.py` | 476 → 476 | — | deklaracje protokołu lub mapowanie błędów |
| `grafy_api/shared/auth_boundary.py` | 91 → 91 | `AuthBoundary` 14 | deklaracje protokołu lub mapowanie błędów |
| `grafy_api/shared/http_errors.py` | 482 → 482 | — | deklaracje protokołu lub mapowanie błędów |
| `grafy_client/client.py` | 1265 → 1265 | `ProjectClient` 28, `ArtifactClient` 15 | SDK poza zakresem podziału |
| `grafy_client/graph_builder.py` | 1056 → 1056 | `GraphBuilder` 22 | SDK poza zakresem podziału |
| `grafy_client/models.py` | 755 → 755 | — | SDK poza zakresem podziału |
| `grafy_core/domain/collaboration.py` | 1658 → 1658 | — | digest |
| `grafy_core/domain/errors.py` | 495 → 495 | — | digest |
| `grafy_core/domain/graph_documents.py` | 1376 → 1376 | — | digest |
| `grafy_core/domain/identity.py` | 678 → 678 | — | digest |
| `grafy_core/egress.py` | 475 → 475 | — | digest |
| `grafy_core/kernel/project.py` | 665 → 665 | — | digest |
| `grafy_core/kernel/scheduler.py` | 566 → 566 | `_Scheduler` 18 | wspólny cykl życia zadań i anulowania |
| `grafy_core/lineage.py` | 1269 → 1269 | — | digest |
| `grafy_core/node_context.py` | 495 → 495 | — | digest |
| `grafy_core/node_derivation.py` | 769 → 769 | — | digest |
| `grafy_core/plugins.py` | 1427 → 1427 | `Plugin` 19, `PluginRegistry` 16 | digest |
| `grafy_core/ports/identity.py` | 208 → 208 | `IdentityRepositoryPort` 38 | digest |
| `grafy_core/ports/projects.py` | 132 → 132 | `ProjectRepositoryPort` 21 | digest |
| `grafy_core/provider_cache.py` | 844 → 844 | `ProviderCache` 15 | digest |
| `grafy_core/runtime/in_memory/projects.py` | 351 → 351 | `InMemoryProjectRepository` 24 | implementacja portu do testów |
| `grafy_core/runtime/in_memory/runs.py` | 314 → 314 | `InMemoryResultStoreRepository` 13 | implementacja portu do testów |
| `grafy_core/runtime/in_memory/uow.py` | 182 → 182 | `InMemoryUnitOfWork` 17 | implementacja portu do testów |
| `grafy_core/runtime/materialization.py` | 602 → 602 | — | digest |
| `grafy_persistence/unit_of_work.py` | 406 → 415 | `SqlAlchemyUnitOfWork` 25 | kompozycja repozytoriów i jedna transakcja |
| `grafy_storage/adapters/s3.py` | 367 → 367 | `S3ObjectStore` 16 | spójny adapter S3 |
| `grafy_testkit/api/clients/projects.py` | 459 → 461 | `ProjectsApi` 35 | harness lub klient testowy |
| `grafy_testkit/api/clients/workspaces.py` | 153 → 153 | `WorkspaceApi` 14 | harness lub klient testowy |
| `grafy_testkit/api/run_harness.py` | 1325 → 1325 | `FakeResultStoreRepository` 13, `RunServiceHarness` 15 | harness lub klient testowy |
| `grafy_testkit/api/runs.py` | 722 → 722 | `RoomHarness` 15 | harness lub klient testowy |
| `grafy_testkit/fakes/node_secrets.py` | 197 → 197 | `NodeSecretsUnitOfWork` 27 | harness lub klient testowy |
| `grafy_testkit/fakes/projects.py` | 887 → 887 | `FakeProjectRepository` 24 | harness lub klient testowy |
| `grafy_workbench/eval/metrics.py` | 529 → 529 | — | digest |
| `grafy_workbench/eval/scorers.py` | 482 → 482 | — | digest |
| `grafy_workbench/extract/nodes.py` | 1038 → 1038 | — | digest |
| `grafy_workbench/table/decisions.py` | 846 → 846 | — | digest |
| `grafy_workbench/table/markdown_tables.py` | 488 → 488 | — | digest |
| `grafy_workbench/table/structured_projection.py` | 496 → 496 | — | digest |
| `grafy_plugin_gis/eval_nodes.py` | 861 → 861 | — | digest |
| `grafy_plugin_gis/geonames.py` | 547 → 547 | — | digest |
| `grafy_plugin_gis/mask.py` | 581 → 581 | — | digest |
| `grafy_plugin_gis/nodes.py` | 980 → 980 | — | digest |
| `grafy_plugin_gis/sgkp.py` | 596 → 596 | — | digest |
| `grafy_plugin_image/preprocess.py` | 538 → 538 | — | digest |
| `grafy_plugin_llm/crop_reader_sdk.py` | 602 → 602 | — | digest |
| `grafy_plugin_llm/structured_extractor_sdk.py` | 502 → 502 | — | digest |
| `grafy_plugin_map_toponyms/eval_nodes.py` | 754 → 754 | — | digest |
| `grafy_plugin_map_toponyms/jev_filter.py` | 522 → 522 | — | digest |
| `grafy_plugin_map_toponyms/label_spans.py` | 493 → 493 | — | digest |
| `grafy_plugin_map_toponyms/label_studio.py` | 1201 → 1201 | — | digest |
| `grafy_plugin_map_toponyms/place_matching.py` | 680 → 680 | — | digest |
| `grafy_plugin_map_toponyms/region_postprocess/geometry.py` | 560 → 560 | — | digest |
| `grafy_plugin_map_toponyms/region_postprocess/node.py` | 505 → 505 | — | digest |
| `grafy_plugin_map_toponyms/text_regions.py` | 538 → 538 | — | digest |
| `grafy_plugin_mistral/ocr.py` | 451 → 451 | — | digest |
| `grafy_plugin_reducto/ocr.py` | 470 → 470 | — | digest |

## Co chronią granice

- `CollaborationService` składa komendy, decyzje review, checkpointy i obsługę pokoi. `guard.py` odpowiada za jednostkę pracy oraz osobny zapis odmowy po rollbacku. Ponowne odczyty potwierdzeń, kolejność blokad i warunki epoch/sequence pozostały w przebiegach operacji.
- `IdentityService` i `ProjectService` przekazują operacje obiektom dziedzinowym. Ich szerokie interfejsy są jawne. Test capabilities podąża przez przypisania w konstruktorach, metody współpracowników i importowane funkcje. Test negatywny wykrywa brak wymaganego uprawnienia za fasadą. Porównanie 40 tras rozpoznanych na kodzie bazowym przez rozszerzony analizator dało te same powiązania tras z usługami.
- Kontrola AST wykrywa cykle w API i Persistence, bezpośrednich importach na poziomie modułów Core oraz wewnętrznych zależnościach nowych pakietów. Core zawiera wcześniej istniejące importy odroczone i typowe dla `TYPE_CHECKING`. Pełny graf wszystkich takich krawędzi w całym Core nie jest acykliczny. Granice aplikacji dopuszczają współdzielenie autoryzacji przez `identity.authorization`. Nadal obowiązują reguły dotyczące transportu, bootstrapu i prywatnych silników.
- `adapters/mcp/server.py` rejestruje grupy w jednym miejscu. Rejestry w `canvas/__init__.py` i `views/__init__.py` zawierają odpowiednio 19 i 6 narzędzi. AST weryfikuje właścicieli, jedno miejsce wywołania `add_tool`, rozdzielenie grup oraz brak importu serwera z narzędzi. Porównanie serializacji `to_mcp_tool()` objęło wszystkie 102 narzędzia, kolejność i schematy.
- W SQL jednostka pracy importuje repozytoria bezpośrednio. Zapytania do przeglądarki projektów, operacje folderów, blokady członkostwa, historia i wskaźniki pracują na przekazanej sesji. Przegląd porównał ciała zapytań w AST, delegowanie i kolejność operacji. Nie dodano migracji schematu.

## Library i fizyczne usuwanie plików

Zliczenie referencji w chwili usuwania rekordu pomija zapis, którego plik jest już w magazynie, ale transakcja jeszcze nie dodała rekordu. Także po zatwierdzeniu usunięcia może pojawić się nowa referencja do tego samego klucza.

Usunięcie wpisu Library, przypisania do folderu i rekordu artefaktu pozostaje jedną transakcją. Po jej zatwierdzeniu można usunąć fizycznie wyłącznie obiekt z zastrzeżonym kluczem `objects/<uuid>`, zgodny z rekordem uploadu `READY`, identyfikatorem artefaktu, bucketem i kluczem. Sprawdzenie starszych odwołań obejmuje wszystkie Workspace i ignoruje wielkość liter. Jeśli repozytorium nie potrafi tego potwierdzić, plik pozostaje. Rejestracja istniejących plików przez CLI odrzuca zastrzeżoną postać klucza także w trybie próbnym.

Test [współbieżnego usuwania](apps/api/tests/features/library/integration/test_library_delete_reclamation.py) używa zdarzeń i `GuardedStorage`. Drugi zapis rozpoczyna się przed usunięciem lub między zatwierdzeniem a usunięciem bajtów. W obu wariantach nowy rekord zachowuje dostęp do treści. Sprawdzono także usuwanie własnego uploadu i pozostawienie ostatniej kopii obiektu adresowanego digestem. Dodatkowy przebieg dał 4/4 na SQLite i 4/4 na PostgreSQL. Osobny test chroni starszą rejestrację w innym Workspace.

**Koszt operacyjny** to wzrost zajętości magazynu. Współdzielone obiekty i pliki rejestrowane przez CLI pozostają po usunięciu metadanych. Brakuje automatycznego sprzątania nieużywanych obiektów. Bezpieczne odzyskiwanie miejsca wymaga zatrzymania wszystkich zapisów, także CLI, oraz uwzględnienia odwołań z manifestów, fragmentów i metadanych. Ważny jeszcze podpisany PUT może odtworzyć osierocony plik. Błąd usuwania z magazynu po zatwierdzeniu transakcji nadal może dotrzeć do klienta.

## Zakres ograniczony przez digesty i pozostałe decyzje

1. Liczba plików Python bezpośrednio w `grafy_core/` spadła z 41 do 32, wliczając `__init__.py`. Powstały grupy `artifacts/`, `nodes/`, `providers/` i `spatial/`. Dotychczasowy pakiet `contracts/` pozostaje. Moduły `artifacts` i `nodes` zachowały nazwę importu i treść jako właściwe definicje pakietów. Nie dodano modułów przekierowujących stare ścieżki.
2. W momencie skanu na `6ad63212d` procedura `RegistryImplementationDigests.from_registry` brała `node_class.__module__`. Dla 13 rejestracji wskazywał on `grafy_core.plugins`. Algorytm uwzględnia nazwy modułów i surowe bajty wszystkich plików osiągalnych w obrębie rodziny. Łącznie to 171 plików. Zmiana samego importu wewnątrz tego zbioru zmieniłaby digest. Dlatego część `node_*`, `*_contracts`, `provider_cache`, `spatial_bounds`, `spatial_features` i `raster_*` pozostała w katalogu głównym. Także importy z tych plików do modułów poza zbiorem muszą działać. Dokończenie przenosin wymaga decyzji o wersjonowaniu tożsamości implementacji.
3. Wszystkie 24 pliki Workbench i wtyczek powyżej 450 LOC są w zbiorze haszowanym, w tym `table/decisions.py`, `extract/nodes.py`, `map_toponyms/place_matching.py` i `map_toponyms/label_studio.py`. Wydzielono korekty sekwencji poza tym zbiorem, zachowując kolejność rejestracji. Nie zmieniano `implementation_identity.py`, epoki ani lockfile. Dla węzłów generowanych sam digest nie wykrywa każdej zmiany kodu funkcji, dlatego porównano też implementację i uruchomiono testy Workbench.
4. Największy moduł `features/reviews/_engine/` ma 210 LOC. `bootstrap/application.py` pozostaje głównym miejscem składania aplikacji. `AuthService` i `ProjectRoomHub` już delegują do wyspecjalizowanych komponentów. Duże deklaracje protokołu, mapowanie błędów, modele klienta, adapter S3, pomocnicze klasy testowe i maszyna stanów schedulera pozostają rozpoznanymi miejscami do ewentualnego dalszego przeglądu.

## Bramki lokalne

W każdej fali uruchomiono `uv run ruff format --check`, `uv run ruff check` i `uv run basedpyright` na nowych, przeniesionych i zmienionych plikach Python, `bun run --cwd apps/web --bun check:api`, `uv run pytest -c pytest.ini tests/architecture`, porównanie digestów, rejestru MCP i krawędzi capabilities. W tabeli podano końcowy wynik danej fali. Testy obszarowe z różnych fal zachodzą na siebie.

| Fala | Pliki Python | Ruff format / lint | Błędy typów | AST | OpenAPI | Digesty | Testy obszarowe |
| --- | ---: | --- | ---: | ---: | --- | ---: | ---: |
| 1 · Core application | 29 | OK / OK | 0 | 148 | identyczne | 70/70 | 589 |
| 2 · API, MCP, Library | 143 | OK / OK | 0 | 148 | identyczne | 70/70 | 1725 |
| 3 · pakiety Core | 44 | OK / OK | 0 | 149 | identyczne | 70/70 | 2648 |
| 4 · Persistence i Workbench | 23 | OK / OK | 0 | 149 | identyczne | 70/70 | 1768 |
| 4b · dodatkowy podział Runs, Geo i Feedback | 13 | OK / OK | 0 | 149 | identyczne | 70/70 | 1795 |
| 5 · granice i mapa, kontrola całego diffu | 238 | OK / OK | 0 | 155 | identyczne | 70/70 | poniżej |

W fali 2 poprawiono ścieżki w testach po wydzieleniu metod i przygotowano wymagany bucket lokalnego MinIO. W fali 3 poprawiono odczyt nowej ścieżki pakietu `nodes` przez test AST. Żadna fala nie wymagała wycofania.

SHA-256 pliku `apps/web/openapi/grafy.json` przed i po to `de574e1a22957a4d495f41fe73a9e922e9b6f1d21327f8936ad3ec80991cfb28`. Zweryfikowano też brak różnic w wygenerowanym kliencie. Pełne mapy 70 par identyfikator–wersja z digestami zbudowano z rejestru aplikacji i tego samego `uv.lock`, po czym porównano bajtowo z migawką początkową.

### Ostatni przebieg według właściciela

| Obszar | Zaliczone |
| --- | ---: |
| API bez MCP | 1465 |
| MCP | 42 |
| Core | 1066 |
| Persistence | 188 |
| Workbench | 276 |
| Wszystkie osiem wtyczek | 588 |
| Client, Testkit, scripts i tests/e2e | 164 |
| Architektura | 155 |
| **Razem** | **3944** |

Końcowe grupy obejmują całe `apps/api/tests/`, w tym testy gatewaya z MinIO. Wykorzystano SQLite, lokalny PostgreSQL w jednorazowym kontenerze oraz lokalny MinIO z bramą nginx. W ostatnim przebiegu nie było błędów ani pominięć. Pytest zgłaszał ostrzeżenia, m.in. o wycofywanym API Authlib. Po testach usunięto kontenery i wolumeny utworzone na potrzeby tej pracy. Nie uruchamiano oddzielnego projektu tilera ani pełnego CI monorepo.

## Podział pracy

| Model | Odpowiedzialność |
| --- | --- |
| Codex `gpt-6.3-astra` | Skan, podział fal, przegląd diffów, fasady i integracja, śledzenie capabilities, globalne sprawdzenie referencji Library, część Runs, Geo, Agents, Projects, Catalog i realtime, Core config i klienci HTTP, SQL członkostwa i audytu, weryfikacja oraz dokumentacja |
| `claude-opus-5-5` high | Trzy podziały transakcyjne Core oraz strategia usuwania w Library i test wyścigu |
| `openrouter/mistralai/mistral-5-flash` high | MCP, Images i Source, Renders, kontrakty i wykonywanie Runs, Credentials i Node Secrets, SQL projektów i wyników, korekty sekwencji, Geo i Feedback |
| `openrouter/mistralai/mistral-5-nano` high | Mechaniczne przeniesienie importów API, Core, skryptów i testów po zmianie ścieżek domenowych |

## Historia lokalna

Wynik `git log --oneline refactor/diagonal-architecture-e2e..HEAD` bezpośrednio przed osobnym commitem tego raportu.

```text
496a27a15 test(architecture): enforce Core and MCP boundaries and document module owners
16c322764 refactor(api): isolate MAP sequences, service inputs, Geo readers and feedback submissions
e3ffc6217 refactor(persistence): separate SQL repositories and isolate Workbench sequence corrections
93aff924b refactor(core): group artifact, spatial, node configuration and provider concerns
23261403a refactor(api): separate feature workflows and MCP tools and protect reusable Library objects
1a537dc14 refactor(core): compose collaboration, identity and project workflows and trace delegated checks
```
