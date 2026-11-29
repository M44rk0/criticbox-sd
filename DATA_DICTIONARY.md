# Dicionário de Dados — Criticbox SD (Database per Service)

Este documento descreve o esquema completo de bancos de dados relacionais do **Criticbox SD**, estruturado no padrão **Database per Service (Banco por Microsserviço)** via **SQLAlchemy 2.0 ORM** com suporte a **MySQL 8.0** (**Cloud SQL** em nuvem via `DB_UNIX_SOCKET` e **Docker Compose** local com `docker/mysql-init.sql`) e **SQLite em modo WAL** (desenvolvimento local e testes automatizados).

Cada microsserviço gerencia exclusivamente sua base, sem chaves estrangeiras cruzando bancos:
- **UserService (`criticbox_users` / `users.db`):** tabelas `users` e `follows`.
- **ReviewService (`criticbox_reviews` / `reviews.db`):** tabelas `reviews`, `watched` e `favorites`.
- **MovieService:** *stateless* em disco (mantém cache concorrente `TTLCache` em RAM e consulta métricas via gRPC no `ReviewService`).

![Modelo relacional isolado por serviço](PROJETO/DIAGRAMAS/17_modelo_relacional_v2.png)

---

## Banco 1: `criticbox_users` (Propriedade do `UserService`)

### 1. Tabela: `users`

Armazena as credenciais, dados básicos de conta e personalização de perfil dos usuários.

| Campo | Tipo SQLAlchemy / SQL | Restrições | Descrição |
| :--- | :--- | :--- | :--- |
| `id` | `VARCHAR(36)` | **PRIMARY KEY**, NOT NULL | Identificador único imutável do usuário em formato UUID v4. |
| `username` | `VARCHAR(50)` | **UNIQUE**, NOT NULL, INDEX | Nome de usuário único para login e exibição pública (`@username`). |
| `password_hash` | `VARCHAR(255)` | NOT NULL | Hash criptográfico da senha gerado com PBKDF2-HMAC-SHA256 (`salt_hex:kdf_hex`, 100.000 iterações e salt de 16 bytes). |
| `created_at` | `VARCHAR(30)` | NOT NULL | Data e hora do cadastro em ISO 8601 UTC. |
| `avatar_url` | `TEXT` | NULLABLE, DEFAULT `NULL` | Data URL JPEG comprimida (300x300 px) ou URL de avatar do perfil. |
| `four_pillars` | `TEXT` | NULLABLE, DEFAULT `NULL` | Lista JSON serializada com até 4 obras escolhidas para o bloco **Top 4 Filmes & Séries** do perfil. |

---

### 2. Tabela: `follows`

Armazena o grafo social direcionado de seguidores e seguidos (`Seguindo` / `Seguidores` / `Amigos` quando mútuo).

| Campo | Tipo SQLAlchemy / SQL | Restrições | Descrição |
| :--- | :--- | :--- | :--- |
| `id` | `VARCHAR(36)` | **PRIMARY KEY**, NOT NULL | Identificador único UUID v4 do vínculo. |
| `follower_id` | `VARCHAR(36)` | NOT NULL, INDEX | UUID do usuário que segue (`User.id` lógico). |
| `following_id` | `VARCHAR(36)` | NOT NULL, INDEX | UUID do usuário seguido (`User.id` lógico). |
| `created_at` | `VARCHAR(30)` | NOT NULL | Data e hora em que o vínculo foi criado (ISO 8601 UTC). |

**Restrição composta (`uq_user_follows`):** `UNIQUE (follower_id, following_id)` impede que um usuário siga o mesmo membro mais de uma vez. A aplicação também bloqueia auto-seguimento (`follower_id == following_id`).

---

## Banco 2: `criticbox_reviews` (Propriedade do `ReviewService`)

### 3. Tabela: `reviews`

Armazena as avaliações públicas da comunidade (filmes, séries, animes e episódios específicos) e campos opcionais privados da Avaliação Detalhada.

| Campo | Tipo SQLAlchemy / SQL | Restrições | Descrição |
| :--- | :--- | :--- | :--- |
| `id` | `VARCHAR(36)` | **PRIMARY KEY**, NOT NULL | Identificador único UUID v4 da avaliação. |
| `tmdb_id` | `INTEGER` | NOT NULL, INDEX | ID numérico da obra no TMDb (validado no Gateway como int32 entre `1` e `2.147.483.647`). |
| `user_id` | `VARCHAR(50)` | NOT NULL, INDEX | UUID do autor da avaliação. |
| `username` | `VARCHAR(50)` | NOT NULL, INDEX, DEFAULT `""` | Nome de exibição do autor no momento da publicação (snapshot desnormalizado). |
| `rating` | `FLOAT` | NOT NULL | Nota de `0.5` a `5.0` estrelas em incrementos de `0.5`. |
| `comment` | `TEXT` | NOT NULL, DEFAULT `""` | Comentário opcional da crítica (validado na borda até `1.000` caracteres). |
| `contains_spoilers` | `BOOLEAN` | NOT NULL, DEFAULT `FALSE` | Indica se o comentário contém spoilers (ocultado sob desfoque na UI). |
| `created_at` | `VARCHAR(30)` | NOT NULL, INDEX | Data e hora da publicação em ISO 8601 UTC. |
| `media_type` | `VARCHAR(20)` | NOT NULL, DEFAULT `'movie'` | Categoria da mídia avaliada: `'movie'` (filme), `'tv'` (série) ou `'anime'` (animação japonesa canônica). |
| `season_number` | `INTEGER` | NULLABLE | Número da temporada avaliada (somente para avaliações de episódio). |
| `episode_number` | `INTEGER` | NULLABLE | Número do episódio dentro da temporada (somente para avaliações de episódio). |
| `movie_title` | `VARCHAR(255)` | NOT NULL, DEFAULT `""` | Título oficial resolvido pelo `MovieService` e salvo atomicamente (snapshot). |
| `poster_url` | `VARCHAR(500)` | NOT NULL, DEFAULT `""` | URL oficial do pôster no TMDb salva atomicamente para leitura sem chamadas extras. |
| `custom_rating` | `INTEGER` | NULLABLE | Campo privado opcional de nota numérica livre (`0` a `9999`), exposto apenas em `GET /reviews/me`. |
| `watched_with` | `VARCHAR(500)` | NOT NULL, DEFAULT `""` | Campo privado opcional registrando companhia (`@usuários` ou texto livre), exposto apenas em `GET /reviews/me`. |
| `viewing_venue` | `VARCHAR(100)` | NOT NULL, DEFAULT `""` | Campo privado opcional indicando local de exibição (ex.: cinema, streaming, casa), exposto apenas em `GET /reviews/me`. |

---

### 4. Tabela: `watched`

Armazena o registro de obras marcadas como assistidas pelo usuário (gerenciado manualmente ou acoplado à criação de uma crítica).

| Campo | Tipo SQLAlchemy / SQL | Restrições | Descrição |
| :--- | :--- | :--- | :--- |
| `id` | `VARCHAR(36)` | **PRIMARY KEY**, NOT NULL | Identificador único UUID v4 do registro. |
| `user_id` | `VARCHAR(50)` | NOT NULL, INDEX | UUID do usuário. |
| `username` | `VARCHAR(50)` | NOT NULL, INDEX, DEFAULT `""` | Username do usuário (snapshot para consultas por perfil). |
| `tmdb_id` | `INTEGER` | NOT NULL, INDEX | ID da obra no catálogo TMDb. |
| `media_type` | `VARCHAR(20)` | NOT NULL, DEFAULT `'movie'` | Categoria canônica: `'movie'`, `'tv'` ou `'anime'`. |
| `movie_title` | `VARCHAR(255)` | NOT NULL, DEFAULT `""` | Título oficial da obra (snapshot). |
| `poster_url` | `VARCHAR(500)` | NOT NULL, DEFAULT `""` | URL oficial do pôster (snapshot). |
| `created_at` | `VARCHAR(30)` | NOT NULL, INDEX | Data e hora da marcação em ISO 8601 UTC. |

**Restrição composta (`uq_user_watched_media`):** `UNIQUE (user_id, tmdb_id, media_type)` evita duplicidade da mesma obra na lista de assistidos do usuário.

---

### 5. Tabela: `favorites`

Armazena as obras marcadas como favoritas pelo usuário.

| Campo | Tipo SQLAlchemy / SQL | Restrições | Descrição |
| :--- | :--- | :--- | :--- |
| `id` | `VARCHAR(36)` | **PRIMARY KEY**, NOT NULL | Identificador único UUID v4 do registro. |
| `user_id` | `VARCHAR(50)` | NOT NULL, INDEX | UUID do usuário. |
| `username` | `VARCHAR(50)` | NOT NULL, INDEX, DEFAULT `""` | Username do usuário (snapshot). |
| `tmdb_id` | `INTEGER` | NOT NULL, INDEX | ID da obra no catálogo TMDb. |
| `media_type` | `VARCHAR(20)` | NOT NULL, DEFAULT `'movie'` | Categoria canônica: `'movie'`, `'tv'` ou `'anime'`. |
| `movie_title` | `VARCHAR(255)` | NOT NULL, DEFAULT `""` | Título oficial da obra (snapshot). |
| `poster_url` | `VARCHAR(500)` | NOT NULL, DEFAULT `""` | URL oficial do pôster (snapshot). |
| `created_at` | `VARCHAR(30)` | NOT NULL, INDEX | Data e hora da marcação em ISO 8601 UTC. |

**Restrição composta (`uq_user_favorite_media`):** `UNIQUE (user_id, tmdb_id, media_type)` evita duplicidade na lista de favoritos.

---

## Índices e Restrições de Unicidade

| Banco | Tabela | Índice / Constraint | Coluna(s) | Finalidade |
| :--- | :--- | :--- | :--- | :--- |
| `criticbox_users` | `users` | Primary Key | `id` | Acesso direto por UUID. |
| `criticbox_users` | `users` | Unique + Index | `username` | Autenticação rápida, busca de membros e unicidade de `@username`. |
| `criticbox_users` | `follows` | Primary Key / Indexes | `id`, `follower_id`, `following_id` | Listagem rápida de seguidores e seguidos (`GetUserFollows`). |
| `criticbox_users` | `follows` | `uq_user_follows` | `(follower_id, following_id)` | Garante vínculo único entre duas contas. |
| `criticbox_reviews` | `reviews` | Primary Key | `id` | Acesso direto e validação de exclusão por ID. |
| `criticbox_reviews` | `reviews` | Indexes | `tmdb_id`, `user_id`, `username`, `created_at` | Médias por obra (`GetMovieStats`, `GetBatchMovieStats`), histórico e ordenação do feed recente. |
| `criticbox_reviews` | `watched` | Indexes + `uq_user_watched_media` | `(user_id, tmdb_id, media_type)` | Consulta de acervo pessoal e unicidade de assistidos. |
| `criticbox_reviews` | `favorites` | Indexes + `uq_user_favorite_media` | `(user_id, tmdb_id, media_type)` | Consulta de favoritos e unicidade por usuário/obra. |

---

## Regras de Integridade, Privacidade e Inicialização

1. **Unicidade de Avaliação:** um usuário pode registrar no máximo uma avaliação por obra fechada, série ou episódio específico `(tmdb_id, user_id, media_type, season_number, episode_number)`.
2. **Acoplamento Avaliação + Assistido:** publicar uma crítica garante a inserção correspondente em `watched` na mesma transação; desmarcar de `watched` é bloqueado enquanto existir crítica vinculada; excluir uma crítica mantém a obra em `watched`.
3. **Privacidade da Avaliação Detalhada:** `custom_rating`, `watched_with` e `viewing_venue` nunca saem em rotas públicas; o Gateway sanitiza esses campos antes de responder e os entrega apenas ao autor em `GET /reviews/me`.
4. **Restrição Temporal de Estreia:** antes de persistir em `reviews`, o `ReviewService` valida a data oficial no TMDb para barrar avaliações com lançamento futuro.
5. **Enriquecimento Canônico e Desnormalização:** o Gateway resolve `movie_title`, `poster_url` e `media_type` oficiais no `MovieService` (com fallback seguro se indisponível) antes de gravar em `reviews`, `watched` e `favorites`, viabilizando leituras em consulta única (*single-query reads*) sem acoplar feeds ao TMDb.
6. **Exclusão Restrita ao Autor:** `DeleteReview` exige JWT válido e confere correspondência de autoria (`user_id` / `username`), retornando HTTP `403` em tentativas de terceiros.
7. **Inicialização Resiliente e Charset:** os bancos MySQL são provisionados em `utf8mb4_unicode_ci` via `docker/mysql-init.sql` (Docker) ou Cloud SQL (`DB_UNIX_SOCKET`), e `try_init_service_db` + `LazySchemaInitializer` (`backend/common/db_utils.py`) garantem criação thread-safe das tabelas mesmo após cold start ou oscilação inicial do banco.
