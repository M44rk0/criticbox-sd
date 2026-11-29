# Criticbox SD: Arquitetura Distribuída e Implantação em Nuvem

Sistema distribuído de catálogo, diário audiovisual e rede social de filmes, séries e animes desenvolvido para as disciplinas de **Sistemas Distribuídos** e **Projeto de Software**.

A aplicação segue o padrão **Monorepo** e combina um **Frontend Web SPA (React 19 + Nginx)**, um **API Gateway centralizador (FastAPI)** com autenticação **JWT**, **3 microsserviços internos em gRPC (Protocol Buffers)** e persistência isolada por serviço via **SQLAlchemy 2.0 ORM** (**Database per Service**), executando tanto localmente (**Docker Compose** ou **SQLite WAL**) quanto em nuvem no **Google Cloud Platform (Cloud Run + Cloud SQL for MySQL 8.0 + Cloud Build)**.

---

## Visão Geral da Arquitetura Distribuída

![Diagrama de Arquitetura no GCP](PROJETO/DIAGRAMAS/18_arquitetura_gcp_sd.png)

```text
+-------------------------------------------------------------------+
|                   Navegador Web (Estação do Usuário)              |
|     React 19 SPA, estado otimista, trailer YouTube e recorte      |
+---------------------------------+---------------------------------+
                                  | HTTPS / HTTP :443 / :5173
                                  v
+-------------------------------------------------------------------+
|               criticbox-frontend (Nginx 1.27 :8080)               |
|  - Entrega assets estáticos com GZip e cache imutável             |
|  - Proxy reverso (/auth, /movies, /reviews, /activity, /users)    |
+---------------------------------+---------------------------------+
                                  | HTTP / REST (JSON + JWT Bearer)
                                  v
+-------------------------------------------------------------------+
|               criticbox-gateway (FastAPI :8000)                 |
|  - Borda única REST, Pydantic (int32), JWT HS256 (24h), GZip      |
|  - Cache LRU de avatares, sanitização de dados privados e /health |
|  - RetryClientInterceptor (3x backoff+jitter) + Trace X-Request-ID|
+--------+------------------------+------------------------+--------+
         | gRPC HTTP/2 (:50053)   | gRPC HTTP/2 (:50051)   | gRPC HTTP/2 (:50052)
         v                        v                        v
+------------------+     +------------------+     +------------------+
|   USER SERVICE   |     |  MOVIE SERVICE   |     |  REVIEW SERVICE  |
|   (9 RPCs gRPC)  |     |  (8 RPCs gRPC)   |     |  (12 RPCs gRPC)  |
| - Cadastro/Login |     | - Busca TMDb     |     | - Críticas/Epis. |
| - PBKDF2 + Salt  |     | - Séries/Animes  |     | - Assistidos     |
| - Perfil e Top 4 |     | - Streaming BR   |     | - Favoritos      |
| - Seguir/Amigos  |     | - Recomendações  |     | - Médias e Batch |
| - Batch Avatares |     | - TTLCache +     |---->| - Checa Estreia  |
+--------+---------+     |   Warm-up async  |gRPC |                  |
         |               +--------+---------+     +--------+---------+
         |                        |                        |
         |                        v HTTPS :443             |
         |               +------------------+              |
         |               |  API Externa     |              |
         |               |  The Movie DB    |              |
         |               +------------------+              |
         v Unix Socket / TCP                               v Unix Socket / TCP
+------------------+                              +------------------+
| criticbox_users  |                              |criticbox_reviews |
| (users, follows) |                              |(reviews, watched,|
|  MySQL / SQLite  |                              |    favorites)    |
+------------------+                              +------------------+
```

---

## Requisitos e Capacidades Entregues

| Pilar | Implementação no Criticbox SD |
| :--- | :--- |
| **Frontend e Proxy Reverso** | SPA em **React 19** (`frontend/`) com busca unificada de obras e membros, guia de temporadas e episódios, trailer incorporado, provedores de streaming BR, avaliação de 0.5 a 5.0 estrelas com ocultação de spoilers, avaliação detalhada privada, perfil unificado ("Minha Caixa" + Top 4 Filmes & Séries), rede de seguidores/amigos e recorte de avatar 300x300 via Canvas. Servida em produção por **Nginx 1.27** com proxy reverso para o Gateway. |
| **API Gateway Centralizador** | Serviço **FastAPI** (`backend/gateway/`) exposto via REST/JSON. Centraliza validação Pydantic (com limites `int32`), JWT Bearer HS256, `GZipMiddleware`, `/health`, cache LRU de avatares (`_AVATAR_CACHE`), sanitização de campos privados e tradução padronizada gRPC para HTTP (`400` a `504`). |
| **3 Microsserviços gRPC (29 RPCs)** | **UserService** (`:50053`, 9 RPCs), **MovieService** (`:50051`, 8 RPCs) e **ReviewService** (`:50052`, 12 RPCs), todos definidos em `backend/proto/*.proto` e trafegando gRPC sobre HTTP/2 (TLS automático em nuvem). |
| **Comunicação Inter-serviços** | `MovieService` consulta `ReviewService` via gRPC (`GetMovieStats`, `GetBatchMovieStats` e `GetReviewsByUser`) para agregar médias da comunidade e alimentar o motor de recomendações, com timeout curto e degradação graciosa em caso de falha. |
| **Database per Service & ORM** | Bancos relacionais isolados via **SQLAlchemy 2.0** (`criticbox_users` com `users` e `follows`; `criticbox_reviews` com `reviews`, `watched` e `favorites`). Suporta **MySQL 8.0** (Docker Compose / Cloud SQL via `DB_UNIX_SOCKET`) e **SQLite WAL** localmente. |
| **Resiliência e Observabilidade** | `RetryClientInterceptor` (até 3 tentativas com backoff exponencial e jitter em `UNAVAILABLE`/`DEADLINE_EXCEEDED`), HTTP/2 keepalive, `LazySchemaInitializer` + `try_init_service_db`, pool enxuto serverless, `TTLCache` + `warm_initial_catalog`, shutdown gracioso (`SIGTERM`) e rastreamento distribuído via `X-Request-ID` integrado ao **Cloud Logging**. |
| **Containerização e CI/CD no GCP** | 5 Dockerfiles multi-stage orquestrados localmente por `docker-compose.yml` e implantados em nuvem pelo `cloudbuild.yaml` (**Cloud Build** executando testes -> **Artifact Registry** -> 5 serviços no **Cloud Run** em `us-central1` + **Cloud SQL**). |

---

## Tecnologias Utilizadas

- **Linguagem e Runtime Backend:** Python 3.12 (compatível com Python 3.10+), Poetry 2.4
- **Frontend e Servidor Web:** React 19.2, React Router 7, Vite 8, Lucide React, Nginx 1.27 (unprivileged)
- **API Gateway:** FastAPI 0.141, Uvicorn, Pydantic v2, GZipMiddleware
- **Segurança:** PyJWT (HS256, 24h), PBKDF2-HMAC-SHA256 (100.000 iterações com salt de 16 bytes + `hmac.compare_digest`), sanitização de campos privados e erros na borda
- **RPC e Contratos:** gRPC (`grpcio`), Protocol Buffers (`proto3`) em 3 contratos (`user.proto`, `review.proto`, `movie.proto`)
- **Persistência:** MySQL 8.0 (Cloud SQL / Docker Compose), PyMySQL, SQLAlchemy 2.0 ORM e SQLite em modo WAL para desenvolvimento e CI
- **Resiliência e Observabilidade:** `backend/common/grpc_resilience.py`, `backend/common/db_utils.py`, `backend/common/telemetry.py` (`X-Request-ID`, Cloud Logging)
- **Infraestrutura e Qualidade:** Docker, Docker Compose, Google Cloud Run (`--use-http2`), Cloud SQL, Cloud Build (`cloudbuild.yaml`), Artifact Registry, Pytest (167 testes em `backend/tests/`), Ruff e Oxlint
- **Catálogo Externo:** TMDb API (`tmdbsimple` e `requests`)

---

## Persistência: Padrão Database per Service

Cada serviço com estado gerencia exclusivamente seu próprio banco de dados, sem chaves estrangeiras entre domínios:

1. **UserService (`criticbox_users` no MySQL / `users.db` local):**
   - Implementado em `backend/services/user_service/storage/`.
   - Mantém as tabelas `users` (UUID imutável, username único, `password_hash`, `created_at`, `avatar_url` e `four_pillars` em JSON) e `follows` (relações seguidor/seguido com chave única `uq_user_follows`).
2. **ReviewService (`criticbox_reviews` no MySQL / `reviews.db` local):**
   - Implementado em `backend/services/review_service/storage/`.
   - Mantém as tabelas `reviews` (obras completas e episódios, spoiler, snapshots e campos privados `custom_rating`, `watched_with`, `viewing_venue`), `watched` (chave única `uq_user_watched_media`) e `favorites` (chave única `uq_user_favorite_media`).
   - **Desnormalização e Batch:** `movie_title`, `poster_url` e `username` são gravados em snapshot no momento da escrita para evitar consultas em cascata (N+1) ao montar feeds e perfis.
3. **MovieService (Stateless em disco com Cache em RAM):**
   - Não possui banco próprio. Usa cache thread-safe em memória (`CACHE_TTL=600s`, `MAX_CACHE_SIZE=1000`), pré-aquecimento assíncrono (`warm_initial_catalog`) e consome métricas via gRPC do `ReviewService`.
4. **Inicialização Resiliente (`LazySchemaInitializer`):**
   - `try_init_service_db` impede que os serviços caiam se o MySQL oscilar no cold start; o schema é criado sob demanda de forma thread-safe na primeira operação válida.

---

## Estrutura de Arquivos (Monorepo)

```text
criticbox-sd/
├── cloudbuild.yaml                     # Pipeline CI/CD GCP (testes -> 5 imagens -> Cloud Run)
├── docker-compose.yml                  # Orquestração local (MySQL 8.0 + 3 gRPC + Gateway + Nginx)
├── docker/
│   └── mysql-init.sql                  # Criação automática dos schemas criticbox_users e criticbox_reviews
├── backend/
│   ├── common/
│   │   ├── db_utils.py                 # Engine MySQL/Cloud SQL Unix Socket, SQLite WAL e LazySchemaInitializer
│   │   ├── grpc_resilience.py          # RetryClientInterceptor, keepalive HTTP/2, TLS automático e SIGTERM
│   │   └── telemetry.py                # X-Request-ID, TraceClientInterceptor e @traced_rpc
│   ├── gateway/
│   │   ├── Dockerfile                  # Imagem Docker do API Gateway
│   │   ├── auth.py                     # Emissão e validação de tokens JWT HS256
│   │   ├── exception_handlers.py       # Mapeamento gRPC -> HTTP e sanitização de erros
│   │   ├── grpc_clients.py             # Canais persistentes e stubs gRPC (GatewayGRPCManager)
│   │   ├── main.py                     # App FastAPI, CORS, GZip, trace_middleware e /health
│   │   ├── routers/                    # activity.py, auth.py, helpers.py, movies.py, reviews.py, social.py
│   │   └── schemas/                    # Schemas Pydantic por domínio
│   ├── services/
│   │   ├── user_service/               # Dockerfile, servicer.py (:50053) e storage/ (users, follows)
│   │   ├── review_service/             # Dockerfile, servicer.py (:50052) e storage/ (reviews, watched, favorites)
│   │   ├── movie_service/              # Dockerfile, servicer.py (:50051)
│   │   └── tmdb/                       # cache.py, catalog.py, client.py, extractors.py, recommender.py
│   ├── proto/                          # Contratos gRPC: movie.proto, review.proto, user.proto
│   ├── generated/                      # Stubs Python compilados via scripts/compile_proto.py
│   ├── tests/                          # 12 arquivos de teste automatizado (167 testes pytest)
│   ├── pyproject.toml                  # Dependências Poetry, scripts e configuração Ruff
│   └── run_all.py                      # Orquestrador local sem Docker (SQLite WAL)
├── frontend/
│   ├── Dockerfile                      # Build Node 20 -> runtime Nginx 1.27 unprivileged (:8080)
│   ├── nginx.conf.template             # Proxy reverso para o Gateway, GZip e fallback SPA
│   ├── package.json                    # React 19, React Router 7, Vite 8, Oxlint
│   └── src/                            # Páginas, contextos, clientes HTTP e componentes
├── PROJETO/
│   ├── DIAGRAMAS/                      # 18 diagramas técnicos e arquiteturais v2/GCP
│   └── DOCS/                           # Documentação acadêmica e técnica (ESPECIFICAÇÕES, RELATORIO_TECNICO_SD, etc.)
├── ARCHITECTURE.md                     # Documentação detalhada da arquitetura distribuída
├── DATA_DICTIONARY.md                  # Dicionário de dados completo (5 tabelas em 2 bancos)
├── DESIGN.md                           # Diretrizes visuais da interface
└── README.md                           # Visão geral e guia de execução
```

---

## Como Executar

### Opção A: Docker Compose (Recomendado — ambiente completo com MySQL 8.0 + Nginx)

Sobe todos os 6 contêineres (MySQL 8.0 com `docker/mysql-init.sql`, `user-service`, `review-service`, `movie-service`, `gateway` e `frontend` Nginx):

```bash
docker compose up --build
```

- **Frontend (Nginx):** `http://localhost:5173`
- **API Gateway / Swagger:** `http://localhost:8000/docs`
- **Healthcheck:** `http://localhost:5173/health` (via proxy) ou `http://localhost:8000/health`

*(Configure `TMDB_API_KEY` no ambiente ou em um `.env` na raiz antes de subir se desejar usar sua própria chave TMDb).*

---

### Opção B: Execução Local Leve (SQLite WAL sem Docker)

**Pré-requisitos:** Python 3.10+, Poetry (`pip install poetry`) e Node.js 20+.

1. Instale as dependências:
```bash
cd backend && poetry install && cd ..
cd frontend && npm ci && cd ..
```

2. Copie `backend/.env.example` para `backend/.env` e configure `TMDB_API_KEY` (opcionalmente usando SQLite WAL automático ao omitir `DB_HOST`).

3. Inicie os 3 microsserviços gRPC e o Gateway juntos:
```bash
cd backend
poetry run start
```

4. Em outro terminal, inicie o frontend React:
```bash
cd frontend
npm run dev
```

Acesse `http://localhost:5173` (ou a API em `http://localhost:8000/docs`).

---

### Opção C: Execução em Terminais Separados

A partir de `backend/` e `frontend/`:

1. `cd backend && poetry run user-service` (gRPC `:50053`)
2. `cd backend && poetry run review-service` (gRPC `:50052`)
3. `cd backend && poetry run movie-service` (gRPC `:50051`)
4. `cd backend && poetry run api` (FastAPI `:8000`)
5. `cd frontend && npm run dev` (Vite `:5173`)

---

### Implantação em Nuvem (Google Cloud Platform)

O arquivo [cloudbuild.yaml](cloudbuild.yaml) automatiza a entrega na região `us-central1`:
1. Roda `pytest` no backend e `oxlint` + `npm run build` no frontend em paralelo.
2. Constrói e envia as 5 imagens Docker (`linux/amd64`) para o **Artifact Registry** (`criticbox`).
3. Implanta os 5 serviços no **Cloud Run**, habilitando `--use-http2` em `criticbox-user-service`, `criticbox-review-service` e `criticbox-movie-service`, conectados ao **Cloud SQL (MySQL 8.0)** via `DB_UNIX_SOCKET` e monitorados no **Cloud Logging**.

---

## Testes Automatizados

O repositório possui **167 testes automatizados** distribuídos em 12 arquivos em `backend/tests/` (`test_api.py`, `test_auth.py`, `test_reviews.py`, `test_activity.py`, `test_social.py`, `test_grpc_services.py`, `test_grpc_resilience.py`, `test_telemetry.py`, `test_tmdb.py`, `test_user_storage.py`, `test_review_storage.py`, `test_runner_and_scripts.py`), além de lint/build contínuo do frontend no CI (`oxlint` e `vite build`).

Para executar os testes localmente:

```bash
cd backend
poetry run pytest -q
```

Para rodar com cobertura:

```bash
cd backend
poetry run pytest --cov=gateway --cov=services
```

---

## Endpoints do API Gateway

### Infraestrutura e Status
- `GET /` — Status do Gateway e mapa de portas dos serviços gRPC.
- `GET /health` — Healthcheck leve (`{"status": "ok"}`) para Docker e Cloud Run.
- `GET /docs` — Documentação interativa Swagger / OpenAPI.

### Autenticação (`/auth`)
- `POST /auth/register` — Cadastra usuário via `UserService` e emite JWT (`201 Created`).
- `POST /auth/login` — Autentica credenciais e emite JWT HS256 (`200 OK`).
- `GET /auth/me` — Valida sessão ativa pelo cabeçalho `Authorization: Bearer <token>` (`200 OK`).

### Catálogo e Mídia (`/movies`)
- `GET /movies?query={termo}&page={n}` — Busca obras paginada no catálogo TMDb via gRPC.
- `GET /movies/trending` — Filmes em alta na semana enriquecidos com médias Criticbox.
- `GET /movies/trending-tv` — Séries em alta na semana enriquecidas com médias Criticbox.
- `GET /movies/now-playing` — Filmes em cartaz nos cinemas.
- `GET /movies/recommendations?user_id={id}&page={n}` — Recomendações por afinidade ou populares.
- `GET /movies/{tmdb_id}` — Detalhes completos, elenco, trailer, streaming BR e média da comunidade.
- `GET /movies/{tmdb_id}/season/{season_number}` — Episódios de uma temporada específica.
- `GET /movies/{tmdb_id}/episodes` — Guia completo de episódios de todas as temporadas.

### Avaliações (`/reviews`)
- `POST /reviews` — Publica avaliação de obra ou episódio (JWT obrigatório, `201 Created`).
- `GET /reviews/me` — Lista avaliações do próprio usuário autenticado incluindo campos privados (`custom_rating`, `watched_with`, `viewing_venue`).
- `GET /reviews?limit={n}` — Feed público recente (campos privados sanitizados, enriquecido com avatares).
- `GET /reviews/movie/{tmdb_id}` — Avaliações públicas de uma obra.
- `GET /reviews/user/{user_id}` — Avaliações públicas de um usuário.
- `DELETE /reviews/{review_id}` — Exclui avaliação do próprio autor autenticado (`200 OK`).

### Atividade Pessoal (`/activity`)
- `POST /activity/watched/toggle` — Marca ou desmarca obra como assistida (JWT obrigatório).
- `POST /activity/favorites/toggle` — Marca ou desmarca obra como favorita (JWT obrigatório).
- `GET /activity/status/{tmdb_id}` — Consulta status (`is_watched`, `is_favorite`, `has_review`, `user_rating`).
- `GET /activity/watched` e `GET /activity/favorites` — Listas pessoais do usuário autenticado (JWT).
- `GET /activity/user/{username}/watched` e `GET /activity/user/{username}/favorites` — Listas públicas de um membro.

### Rede Social e Perfil (`/users`)
- `PUT /users/profile` — Atualiza avatar e Top 4 Filmes & Séries (`four_pillars`) do usuário logado (JWT).
- `GET /users/search?q={termo}&limit={n}` — Busca membros por username.
- `GET /users/{username}/profile` — Perfil completo, contadores sociais, `is_mutual` e Top 4.
- `POST /users/{target_id}/follow` e `DELETE /users/{target_id}/follow` — Seguir e deixar de seguir membro (JWT).
- `GET /users/{username}/followers` e `GET /users/{username}/following` — Lista seguidores e seguidos.
