# Arquitetura Distribuída — Criticbox SD (Entrega Final)

Este documento descreve a arquitetura final do **Criticbox SD**, detalhando os cinco contêineres da solução, a comunicação gRPC sobre HTTP/2, o padrão *Database per Service*, a estratégia de resiliência e a implantação gerenciada no **Google Cloud Platform (GCP)**.

---

## 1. Visão Geral da Arquitetura e Topologia

O Criticbox SD segue o padrão **API Gateway com Microsserviços Internos via gRPC**, empacotado em cinco contêineres principais e dois bancos relacionais isolados:

1. **Frontend (`criticbox-frontend`, React 19 + Nginx 1.27 :8080):** SPA estática servida via Nginx sem privilégios de root, com compressão GZip, cache imutável de assets e proxy reverso para o Gateway.
2. **API Gateway (`criticbox-gateway`, FastAPI + Uvicorn :8000):** borda única HTTP/REST responsável por validação Pydantic, tokens JWT, sanitização de dados privados/erros, cache LRU de avatares, `/health` e orquestração gRPC.
3. **UserService (`criticbox-user-service`, gRPC :50053):** identidades, autenticação PBKDF2-HMAC-SHA256, perfil, avatar, Top 4 (`four_pillars`) e grafo social (`follows`).
4. **MovieService (`criticbox-movie-service`, gRPC :50051):** catálogo TMDb em tempo real com cache em RAM (`TTLCache`), pré-aquecimento assíncrono, classificação canônica de animes, recomendações e agregação inter-serviço via gRPC.
5. **ReviewService (`criticbox-review-service`, gRPC :50052):** persistência transacional de críticas (obras e episódios), médias da comunidade e listas pessoais (`watched` e `favorites`).

![Arquitetura distribuída no Google Cloud Platform](arquitetura_gcp.png)

```text
+-----------------------------------------------------------------------------------+
|                                CLIENTE / NAVEGADOR                                |
|         React 19 SPA (Vite 8), estado otimista, trailer YouTube, Canvas 300x300   |
+-----------------------------------------+-----------------------------------------+
                                          | HTTPS :443 (Cloud Run) / HTTP :5173 (Compose)
                                          v
+-----------------------------------------------------------------------------------+
|                    FRONTEND + PROXY REVERSO (Nginx 1.27 :8080)                    |
|  - Serve /usr/share/nginx/html com GZip e cache longo em /assets/                 |
|  - Proxy reverso para /auth, /movies, /reviews, /activity, /users, /health, /docs |
+-----------------------------------------+-----------------------------------------+
                                          | HTTP / REST (JSON + JWT Bearer)
                                          v
+-----------------------------------------------------------------------------------+
|                        API GATEWAY (FastAPI / Porta 8000)                         |
|  - Borda REST (/auth, /movies, /reviews, /activity, /users, /health)              |
|  - Pydantic (int32), JWT HS256 (24h), GZipMiddleware, _AVATAR_CACHE LRU (2.048)   |
|  - Sanitização de campos privados (_sanitize_public_review) e erros gRPC          |
|  - RetryClientInterceptor (3x backoff+jitter) + TraceClientInterceptor            |
+------------------+------------------------------+---------------------------------+
                   | gRPC / HTTP2 (TLS no GCP)    | gRPC / HTTP2 (TLS no GCP)
        +----------+                              +---------------------+
        | (user.proto :50053)                     (movie.proto :50051)  | (review.proto :50052)
        v                                         v                     v
+--------------------+                   +--------------------+   +--------------------+
|    USER SERVICE    |                   |   MOVIE SERVICE    |   |   REVIEW SERVICE   |
|      (9 RPCs)      |                   |      (8 RPCs)      |   |     (12 RPCs)      |
| - Register / Auth  |                   | - Busca / Trending |   | - Create/Delete    |
| - PBKDF2 + Salt    |                   | - Animes / Séries  |   | - Checa Estreia    |
| - Perfil & Top 4   |                   | - Recomendações    |   | - Spoiler / Privado|
| - Follow / Amigos  |                   | - TTLCache 10 min  |-->| - Watched/Favorites|
| - GetUsersAvatars  |                   | - Warm-up async    |gRPC - Batch MovieStats |
+---------+----------+                   +---------+----------+   +---------+----------+
          |                                        |                        |
          |                                        v HTTPS :443             |
          |                              +--------------------+             |
          |                              |  API Externa TMDb  |             |
          |                              +--------------------+             |
          v DB_UNIX_SOCKET / TCP                                            v DB_UNIX_SOCKET / TCP
+--------------------+                                            +--------------------+
|  criticbox_users   |                                            | criticbox_reviews  |
|  (users, follows)  |                                            |(reviews, watched,  |
| Cloud SQL / SQLite |                                            |    favorites)      |
+--------------------+                                            +--------------------+
```

---

## 2. Papel do Frontend (Nginx) e do API Gateway

### 2.1. Nginx como Servidor Estático e Proxy Reverso
Em `frontend/Dockerfile` e `frontend/nginx.conf.template`, a aplicação React é compilada com Node 20 e copiada para `nginxinc/nginx-unprivileged:1.27-alpine` escutando em `:8080`:
- Habilita compressão GZip para JS, CSS, JSON e SVG.
- Configura cache imutável (`max-age=31536000`) para `/assets/`.
- Atua como proxy reverso (`proxy_pass ${GATEWAY_URL}`, com `proxy_ssl_server_name on`, `proxy_connect_timeout 10s` e `proxy_read_timeout 60s`) para todas as rotas da API (`/auth`, `/movies`, `/reviews`, `/activity`, `/users`, `/docs`, `/openapi.json`, `/health`), mantendo fallback SPA em `/index.html`.

### 2.2. API Gateway Centralizador (FastAPI)
Implementado em `backend/gateway/`, é o único serviço HTTP acessado externamente pela aplicação:
- **Autenticação JWT (`gateway/auth.py`):** emite e valida tokens assinados com HS256 (validade padrão de 24 horas) via cabeçalho `Authorization: Bearer <token>`.
- **Validação de Borda (`gateway/schemas/`):** schemas Pydantic validam escala de notas (`0.5` a `5.0`), tamanho de comentários (até `1.000` chars), campos privados (`custom_rating` de `0` a `9999`) e limites `int32` (`1` a `2.147.483.647`) compatíveis com Protocol Buffers.
- **Privacidade e Sanitização:** o Gateway zera `custom_rating`, `watched_with` e `viewing_venue` em qualquer listagem pública (`_sanitize_public_review`), expondo esses campos apenas ao autor autenticado em `GET /reviews/me`.
- **Desempenho na Borda:** usa `GZipMiddleware` (respostas >= 1.000 bytes), mantém `_AVATAR_CACHE` LRU em memória (2.048 entradas, TTL de 120 segundos, preenchido via `GetUsersAvatars` em lote) e expõe `/health`.
- **Gerenciamento de Canais (`gateway/grpc_clients.py`):** `GatewayGRPCManager` mantém canais gRPC persistentes com HTTP/2 keepalive, propagação automática de `X-Request-ID` e retentativas via `RetryClientInterceptor`.

---

## 3. Contratos gRPC e Protocol Buffers (29 RPCs)

A comunicação interna entre Gateway e microsserviços (e entre `MovieService` e `ReviewService`) usa gRPC binário sobre HTTP/2. No Google Cloud Run, os três serviços backend sobem com `--use-http2`, e o Gateway detecta automaticamente hosts `https://` ou `GRPC_USE_TLS=true` em `common/grpc_resilience.py` para usar `grpc.secure_channel`:

- **`user.proto` (`UserService`, porta `50053`, 9 RPCs):** `RegisterUser`, `AuthenticateUser`, `SearchUsers`, `FollowUser`, `UnfollowUser`, `GetUserProfile`, `GetUserFollows`, `UpdateUserProfile`, `GetUsersAvatars`.
- **`review.proto` (`ReviewService`, porta `50052`, 12 RPCs):** `CreateReview`, `GetMovieStats`, `GetBatchMovieStats`, `GetAllReviews`, `GetReviewsByMovie`, `GetReviewsByUser`, `DeleteReview`, `ToggleWatched`, `ToggleFavorite`, `GetUserWatched`, `GetUserFavorites`, `GetMediaStatus`.
- **`movie.proto` (`MovieService`, porta `50051`, 8 RPCs):** `SearchMovies`, `GetTrendingMovies`, `GetTrendingTV`, `GetMovieDetails`, `GetNowPlayingMovies`, `GetRecommendations`, `GetSeasonEpisodes`, `GetAllEpisodes`.

---

## 4. Microsserviços Internos

### 4.1. UserService (`backend/services/user_service/`)
- **Credenciais:** salva senhas apenas como hash `PBKDF2-HMAC-SHA256` (100.000 iterações + salt aleatório de 16 bytes) e valida login em tempo constante com `hmac.compare_digest`.
- **Perfil e Grafo Social:** gerencia `avatar_url`, `four_pillars` (Top 4 Filmes & Séries em JSON), operações de seguir/deixar de seguir, listas de seguidores/seguindo, detecção de amizade mútua (`is_mutual`) e busca em lote de avatares (`GetUsersAvatars`).

### 4.2. MovieService (`backend/services/movie_service/` e `backend/services/tmdb/`)
- **Catálogo e Classificação Canônica:** consome a API do TMDb (`tmdbsimple`), classifica obras japonesas de animação (gênero `16` + idioma `ja` ou país `JP`) como `anime`, extrai provedores de exibição BR, trailer do YouTube e guia de episódios.
- **Concorrência e Cache:** utiliza `ThreadPoolExecutor(max_workers=8)` na montagem de detalhes e `TTLCache` thread-safe em RAM (1.000 entradas, TTL de 600s, expurgo de expirados e dos 20% mais antigos), com pré-aquecimento assíncrono no startup (`warm_initial_catalog`).
- **Recomendações e Integração Inter-Serviço:** consulta avaliações do usuário (`>= 3.0` estrelas, até 8 sementes) e médias da comunidade no `ReviewService` com `timeout=1.5s` e `max_attempts=2`, assumindo fallback (`0.0`, `0`) se o `ReviewService` estiver indisponível.

### 4.3. ReviewService (`backend/services/review_service/`)
- **Avaliações e Regras Críticas:** valida unicidade por usuário/obra/episódio, escala `0.5` a `5.0`, limite de 1.000 caracteres e data de estreia oficial no TMDb (bloqueia lançamentos futuros).
- **Consistência Transacional:** criar uma crítica marca automaticamente a obra na lista `watched` na mesma transação; remover da lista `watched` é bloqueado enquanto houver crítica vinculada; excluir uma crítica valida autoria estrita e preserva o registro em `watched`.
- **Listas e Métricas Agregadas:** gerencia alternância e listagem de `watched` e `favorites`, além de `GetMovieStats` e `GetBatchMovieStats`.

---

## 5. Fluxos de Funcionamento

### Fluxo A: Cadastro, Login e Sessão
1. O cliente envia `POST /auth/login` ou `POST /auth/register` ao Gateway.
2. O Gateway valida o payload Pydantic e chama `UserService.AuthenticateUser` ou `RegisterUser` via gRPC.
3. Validada a senha com PBKDF2, o Gateway assina o token JWT HS256 (24h) e retorna ao navegador; em recarregamentos, `GET /auth/me` valida o token ativo.

### Fluxo B: Detalhes da Obra e Agregação Distribuída
1. `GET /movies/{tmdb_id}` dispara `MovieService.GetMovieDetails`.
2. O `MovieService` lê o `TTLCache` (ou consulta o TMDb), extrai elenco, provedores BR, trailer e recomendações, e solicita a média da comunidade em `ReviewService.GetMovieStats` via gRPC.
3. Em paralelo, o frontend consulta críticas em `GET /reviews/movie/{tmdb_id}` (sanitizadas e enriquecidas com avatares em lote no Gateway) e status pessoal em `GET /activity/status/{tmdb_id}`.

### Fluxo C: Publicação e Exclusão de Avaliações
1. `POST /reviews` valida JWT e schema Pydantic na borda.
2. O Gateway consulta `MovieService.GetMovieDetails` (`resolve_canonical_media_metadata`) para gravar título, pôster e `media_type` oficiais, usando fallback seguro se o serviço estiver offline.
3. O `ReviewService` checa estreia no TMDb, valida unicidade e persiste `reviews` + `watched` na mesma transação.
4. Na exclusão (`DELETE /reviews/{review_id}`), o `ReviewService` confirma que o `user_id` do JWT corresponde ao autor (caso contrário retorna `PERMISSION_DENIED` -> HTTP `403`).

### Fluxo D: Rede Social e Perfil Unificado ("Minha Caixa")
1. Seguir/deixar de seguir (`POST`/`DELETE /users/{target_id}/follow`) grava ou remove linhas em `follows` no `criticbox_users`.
2. A edição de perfil (`PUT /users/profile`) atualiza avatar comprimido e `four_pillars` no `UserService` e invalida o cache de avatar no Gateway.

---

## 6. Persistência: Database per Service, Cloud SQL e SQLite WAL

O projeto isola totalmente os dados de identidade dos dados de atividade/críticas em `backend/common/db_utils.py`:

- **`criticbox_users` (`UserService`):** tabelas `users` (`id`, `username`, `password_hash`, `created_at`, `avatar_url`, `four_pillars`) e `follows` (`id`, `follower_id`, `following_id`, `created_at`, `uq_user_follows`).
- **`criticbox_reviews` (`ReviewService`):** tabelas `reviews`, `watched` (`uq_user_watched_media`) e `favorites` (`uq_user_favorite_media`).
- **Cloud SQL (MySQL 8.0):** na nuvem, os dois serviços conectam via `DB_UNIX_SOCKET` (`/cloudsql/...`), driver `pymysql`, charset `utf8mb4` e pool enxuto serverless (`pool_size=3`, `max_overflow=2`, `pool_pre_ping=True`, `pool_recycle=1800`, `connect_timeout=3`). No Docker Compose local, o script `docker/mysql-init.sql` cria os dois schemas automaticamente.
- **SQLite WAL (Desenvolvimento e CI):** sem `DB_HOST`/`DB_UNIX_SOCKET`, o `db_utils.py` usa `data/users.db` e `data/reviews.db` com `PRAGMA journal_mode = WAL`, `PRAGMA synchronous = NORMAL` e `busy_timeout = 5000`.
- **Inicialização Preguiçosa:** `try_init_service_db` evita queda no boot caso o banco oscile no cold start; `LazySchemaInitializer` (com `RLock`) cria as tabelas sob demanda na primeira operação real.

---

## 7. Resiliência, Observabilidade e CI/CD

### 7.1. Tolerância a Falhas e Mapeamento gRPC para HTTP
- **Retentativas gRPC (`common/grpc_resilience.py`):** `RetryClientInterceptor` reexecuta chamadas unárias quando recebe `UNAVAILABLE` ou `DEADLINE_EXCEEDED`, com até 3 tentativas (`GRPC_RETRY_MAX_ATTEMPTS`), backoff exponencial (`0,2s` inicial até `1,5s`) e jitter aleatório.
- **Canais Seguros e Keepalive:** `create_grpc_channel` configura keepalive HTTP/2 (`30s` intervalo, `10s` timeout, payload `16 MB`) e `grpc.secure_channel` automático quando em HTTPS/Cloud Run.
- **Desligamento Gracioso:** `serve_grpc` captura `SIGTERM` e `SIGINT` chamando `server.stop(grace=5)`.
- **Sanitização na Borda (`gateway/exception_handlers.py`):** traduz exceções gRPC (`NOT_FOUND` -> `404`, `INVALID_ARGUMENT` -> `400`, `ALREADY_EXISTS` -> `409`, `UNAUTHENTICATED` -> `401`, `PERMISSION_DENIED` -> `403`, `UNAVAILABLE` -> `503`, `DEADLINE_EXCEEDED` -> `504`) e bloqueia vazamento de stack traces ou erros de banco/socket em `_sanitize_grpc_detail`.

### 7.2. Telemetria Distribuída e Cloud Logging
Em `backend/common/telemetry.py`, o `trace_middleware` gera ou propaga `X-Request-ID` (8 caracteres hexadecimais) via `ContextVar`, o `TraceClientInterceptor` injeta esse ID nos metadados gRPC e o decorator `@traced_rpc` registra início, conclusão, falhas e latência em milissegundos em cada microsserviço, permitindo correlacionar toda a cadeia de chamadas diretamente no **Cloud Logging**.

### 7.3. Pipeline CI/CD (`cloudbuild.yaml`)
1. **Testes e Qualidade:** executa `pytest` no backend e `npm ci`, `npm run lint` (`oxlint`) e `npm run build` no frontend em paralelo.
2. **Build de Imagens:** constrói as 5 imagens `linux/amd64` usando os 5 Dockerfiles dedicados.
3. **Artifact Registry:** envia as imagens versionadas (`$SHORT_SHA` e `latest`) para `us-central1-docker.pkg.dev/<PROJECT_ID>/criticbox`.
4. **Cloud Run Deploy:** publica os 5 serviços na região `us-central1` (ativando `--use-http2` nos três serviços gRPC).

---

## 8. Estrutura de Diretórios (Monorepo)

```text
criticbox-sd/
├── cloudbuild.yaml                     # CI/CD no Google Cloud Build -> Artifact Registry -> Cloud Run
├── docker-compose.yml                  # Stack local completa (MySQL 8.0, 3 gRPC, Gateway, Frontend Nginx)
├── docker/mysql-init.sql               # Criação dos schemas criticbox_users e criticbox_reviews
├── backend/
│   ├── common/                         # db_utils.py, grpc_resilience.py, telemetry.py
│   ├── gateway/                        # Dockerfile, auth.py, exception_handlers.py, grpc_clients.py, main.py, routers/, schemas/
│   ├── services/                       # user_service/, review_service/, movie_service/ (Dockerfiles + storage/) e tmdb/
│   ├── proto/                          # movie.proto, review.proto, user.proto
│   ├── generated/                      # Stubs Python compilados
│   ├── tests/                          # 12 módulos com 167 testes pytest
│   └── pyproject.toml
├── frontend/
│   ├── Dockerfile                      # Multi-stage Node 20 -> Nginx 1.27 unprivileged
│   ├── nginx.conf.template             # Proxy reverso + GZip + SPA fallback
│   ├── package.json
│   └── src/                            # api/, components/, context/, pages/, styles/, utils/
├── arquitetura_gcp.png                 # Diagrama de arquitetura distribuída no GCP
├── ARCHITECTURE.md
├── DATA_DICTIONARY.md
├── DESIGN.md
└── README.md
```
