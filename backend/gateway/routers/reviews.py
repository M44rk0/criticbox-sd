import logging
import time
from collections import OrderedDict

from fastapi import APIRouter, Depends, HTTPException, Path, Query, status

from gateway.auth import get_current_user
from gateway.grpc_clients import get_grpc_manager
from gateway.routers.helpers import resolve_canonical_media_metadata
from gateway.schemas.reviews import (
    ReviewCreateRequest,
    ReviewDeleteResponse,
    ReviewListItem,
    ReviewResponse,
)

logger = logging.getLogger("criticbox-gateway-reviews")

router = APIRouter(prefix="/reviews", tags=["Avaliações e Críticas"])


@router.post(
    "",
    response_model=ReviewResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Criar nova crítica (Protegido por JWT)",
)
def create_review(
    payload: ReviewCreateRequest,
    current_user: dict = Depends(get_current_user),
):
    author_user_id = current_user["user_id"]
    author_username = current_user.get("username", "")
    grpc_manager = get_grpc_manager()

    official_title, official_poster, official_media_type = resolve_canonical_media_metadata(
        tmdb_id=payload.tmdb_id,
        media_type=payload.media_type or "",
        grpc_manager=grpc_manager,
    )

    logger.info(
        "Gateway POST /reviews -> Despachando via gRPC: @%s (UUID: %s) | ID: %d (%s - '%s') | Nota: %.1f",
        author_username,
        author_user_id,
        payload.tmdb_id,
        official_media_type,
        official_title,
        payload.rating,
    )

    res = grpc_manager.create_review(
        tmdb_id=payload.tmdb_id,
        user_id=author_user_id,
        username=author_username,
        rating=payload.rating,
        comment=payload.comment or "",
        contains_spoilers=payload.contains_spoilers,
        media_type=official_media_type,
        season_number=payload.season_number,
        episode_number=payload.episode_number,
        movie_title=official_title,
        poster_url=official_poster,
        custom_rating=payload.custom_rating,
        watched_with=payload.watched_with or "",
        viewing_venue=payload.viewing_venue or "",
    )
    if not res.get("success", False):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=res.get("message", "Erro ao registrar review"),
        )
    return ReviewResponse(**res)


_MAX_AVATAR_CACHE = 2048
_AVATAR_CACHE_TTL = 120.0
_AVATAR_CACHE: OrderedDict[str, tuple[float, str]] = OrderedDict()


def _cache_get_avatar(username: str) -> str | None:
    if not username or username not in _AVATAR_CACHE:
        return None
    ts, avatar_url = _AVATAR_CACHE[username]
    if time.time() - ts < _AVATAR_CACHE_TTL:
        _AVATAR_CACHE.move_to_end(username)
        return avatar_url
    _AVATAR_CACHE.pop(username, None)
    return None


def _cache_set_avatar(username: str, avatar_url: str):
    if not username:
        return
    if username in _AVATAR_CACHE:
        _AVATAR_CACHE.move_to_end(username)
    _AVATAR_CACHE[username] = (time.time(), avatar_url or "")
    if len(_AVATAR_CACHE) > _MAX_AVATAR_CACHE:
        _AVATAR_CACHE.popitem(last=False)


def invalidate_avatar_cache(username: str, avatar_url: str):
    """Atualiza ou invalida o cache em memória do avatar do usuário."""
    _cache_set_avatar(username, avatar_url)


def _enrich_reviews_with_avatars(reviews: list[dict], grpc_manager) -> list[dict]:
    """Preenche user_avatar em cada review buscando no UserService via gRPC em lote com cache TTL."""
    cached_values: dict[str, str] = {}
    needed: list[str] = []
    seen_needed: set[str] = set()

    for r in reviews:
        uname = (r.get("username") or r.get("user_id") or "").strip()
        if not uname:
            continue
        cached = _cache_get_avatar(uname)
        if cached is not None:
            cached_values[uname] = cached
        elif uname not in seen_needed:
            seen_needed.add(uname)
            needed.append(uname)

    if needed:
        try:
            fetched = grpc_manager.get_users_avatars(needed)
            for uname in needed:
                avatar_url = fetched.get(uname, "") or ""
                _cache_set_avatar(uname, avatar_url)
                cached_values[uname] = avatar_url
        except Exception as e:
            logger.warning("Falha ao buscar avatares em lote via gRPC: %s", e)

    enriched = []
    for r in reviews:
        item = dict(r)
        uname = (r.get("username") or r.get("user_id") or "").strip()
        item["user_avatar"] = cached_values.get(uname, "") if uname else ""
        enriched.append(item)
    return enriched


def _sanitize_public_review(r: dict) -> dict:
    """Oculta informações detalhadas da avaliação para exibição pública mantendo privacidade total."""
    sanitized = dict(r)
    sanitized["custom_rating"] = None
    sanitized["watched_with"] = ""
    sanitized["viewing_venue"] = ""
    return sanitized


@router.get("/me", response_model=list[ReviewListItem], summary="Listar críticas do próprio usuário logado (Protegido por JWT)")
def list_my_reviews(current_user: dict = Depends(get_current_user)):
    author_user_id = current_user["user_id"]
    author_username = current_user.get("username", "")
    logger.info("Gateway GET /reviews/me -> Buscando reviews de @%s (id=%s)", author_username, author_user_id)
    grpc_manager = get_grpc_manager()
    # No "Minha caixa", o próprio usuário tem acesso a todas as suas notas e detalhes personalizados
    reviews = grpc_manager.get_reviews_by_user(user_id=author_user_id, username=author_username)
    return _enrich_reviews_with_avatars(reviews, grpc_manager)


@router.get("", response_model=list[ReviewListItem], summary="Listar todas as críticas via gRPC")
def list_reviews(limit: int = Query(default=50, ge=1, le=100)):
    logger.info("Gateway GET /reviews -> Chamando ReviewService gRPC (limit=%d)", limit)
    grpc_manager = get_grpc_manager()
    reviews = grpc_manager.get_all_reviews(limit=limit)
    enriched = _enrich_reviews_with_avatars(reviews, grpc_manager)
    return [_sanitize_public_review(r) for r in enriched]


@router.get("/movie/{tmdb_id}", response_model=list[ReviewListItem], summary="Listar críticas de um filme via gRPC")
def list_movie_reviews(tmdb_id: int = Path(..., ge=1, le=2_147_483_647, description="ID TMDb do filme")):
    logger.info("Gateway GET /reviews/movie/%d -> Chamando ReviewService gRPC", tmdb_id)
    grpc_manager = get_grpc_manager()
    reviews = grpc_manager.get_reviews_by_movie(tmdb_id)
    enriched = _enrich_reviews_with_avatars(reviews, grpc_manager)
    return [_sanitize_public_review(r) for r in enriched]


@router.get("/user/{user_id}", response_model=list[ReviewListItem], summary="Listar críticas de um usuário via gRPC")
def list_user_reviews(user_id: str = Path(...)):
    logger.info("Gateway GET /reviews/user/%s -> Chamando ReviewService gRPC", user_id)
    grpc_manager = get_grpc_manager()
    reviews = grpc_manager.get_reviews_by_user(user_id=user_id, username=user_id)
    enriched = _enrich_reviews_with_avatars(reviews, grpc_manager)
    return [_sanitize_public_review(r) for r in enriched]



@router.delete(
    "/{review_id}",
    response_model=ReviewDeleteResponse,
    summary="Remover a própria avaliação (Protegido por JWT)",
)
def delete_review(
    review_id: str = Path(..., description="ID da avaliação a remover"),
    current_user: dict = Depends(get_current_user),
):
    author_user_id = current_user["user_id"]
    author_username = current_user.get("username", "")
    logger.info(
        "Gateway DELETE /reviews/%s -> Usuário @%s (UUID: %s)",
        review_id,
        author_username,
        author_user_id,
    )
    grpc_manager = get_grpc_manager()
    res = grpc_manager.delete_review(
        review_id=review_id,
        user_id=author_user_id,
        username=author_username,
    )
    if not res.get("success", False):
        msg = res.get("message", "Erro ao remover avaliação.")
        if "não encontrada" in msg.lower():
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=msg)
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=msg)

    return ReviewDeleteResponse(success=True, message=res.get("message", "Avaliação removida com sucesso."))

