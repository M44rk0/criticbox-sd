import React, { useState, useEffect, useRef } from 'react';
import { useParams, useSearchParams, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  Star,
  Clock,
  Check,
  Plus,
  PlayCircle,
  ExternalLink,
  MessageSquare,
  ArrowRight,
  Tv,
  Film,
  Globe,
  Sparkles,
  Eye,
  Heart,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useReviewModal } from '../context/ReviewModalContext';
import { useActivity } from '../context/ActivityContext';
import { getMovieDetails, getSeasonEpisodes, getSeriesEpisodes } from '../api/movies';
import { getMovieReviews } from '../api/reviews';
import ReviewCard from '../components/ReviewCard';
import SeriesEpisodeGuide from '../components/detail/SeriesEpisodeGuide';
import ProductionDossier from '../components/detail/ProductionDossier';
import RecommendationsCarousel from '../components/detail/RecommendationsCarousel';
import MovieDetailSkeleton from '../components/detail/MovieDetailSkeleton';
import NotFoundPage from './NotFoundPage';
import { formatReleaseDate, isUnreleased } from '../utils/date';
import { SERIES_EPISODES_CACHE } from '../utils/constants';
import { isAnime, isEpisodic, getMediaTypeLabel, saveCachedMediaMeta } from '../utils/media';
import './MovieDetailPage.css';

const INITIAL_CAST_COUNT = 6;

export default function MovieDetailPage() {
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const mediaType = searchParams.get('type') || '';
  const navigate = useNavigate();

  const { username } = useAuth();
  const { openReviewModal } = useReviewModal();
  const { getCachedStatus, fetchStatus, toggleWatched, toggleFavorite } = useActivity();

  const [movie, setMovie] = useState(null);
  const [reviews, setReviews] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [activeInfoTab, setActiveInfoTab] = useState('cast');
  const [showAllCast, setShowAllCast] = useState(false);

  const [selectedSeason, setSelectedSeason] = useState(1);
  const [seasonEpisodesMap, setSeasonEpisodesMap] = useState({});
  const [loadingSeason, setLoadingSeason] = useState(false);

  const recsCarouselRef = useRef(null);

  const isValidMovieId = Boolean(id && /^\d+$/.test(String(id).trim()) && Number(id) > 0);

  const loadData = async () => {
    if (!isValidMovieId) {
      setMovie(null);
      setReviews([]);
      setError('Título não encontrado.');
      setLoading(false);
      return;
    }

    setLoading(true);
    setError('');
    try {
      const [movieData, reviewsData] = await Promise.all([
        getMovieDetails(id, mediaType),
        getMovieReviews(id).catch(() => []),
      ]);

      setMovie(movieData);
      setReviews(reviewsData || []);

      if (movieData?.tmdb_id) {
        saveCachedMediaMeta(movieData.tmdb_id, {
          isAnime: isAnime(movieData),
          media_type: movieData.media_type || mediaType,
        });
        fetchStatus(movieData.tmdb_id, movieData.media_type || mediaType || 'movie', true);
      }

      const isSeriesOrAnime = isEpisodic(movieData);

      if (isSeriesOrAnime) {
        const mid = movieData.tmdb_id || id;
        if (SERIES_EPISODES_CACHE[mid]) {
          setSeasonEpisodesMap((prev) => ({ ...prev, ...SERIES_EPISODES_CACHE[mid] }));
        } else {
          getSeriesEpisodes(mid)
            .then((allEps) => {
              if (allEps && typeof allEps === 'object' && Object.keys(allEps).length > 0) {
                SERIES_EPISODES_CACHE[mid] = allEps;
                setSeasonEpisodesMap((prev) => ({ ...prev, ...allEps }));
              }
            })
            .catch((e) => console.warn('Falha ao carregar todos os episódios:', e));
        }

        if (movieData.seasons && movieData.seasons.length > 0) {
          // Seleciona por padrão a última temporada lançada
          let targetSeasonNum = movieData.seasons[movieData.seasons.length - 1].season_number || 1;
          if (
            movieData.last_episode_to_air?.season_number &&
            movieData.seasons.some((s) => s.season_number === movieData.last_episode_to_air.season_number)
          ) {
            targetSeasonNum = movieData.last_episode_to_air.season_number;
          }
          setSelectedSeason(targetSeasonNum);
          loadSeasonEpisodes(targetSeasonNum);
        }
      }
    } catch (err) {
      setError(err.message || 'Erro ao carregar detalhes do título.');
    } finally {
      setLoading(false);
    }
  };

  const loadSeasonEpisodes = async (seasonNum) => {
    if (seasonEpisodesMap[seasonNum]) return;
    setLoadingSeason(true);
    try {
      const res = await getSeasonEpisodes(id, seasonNum);
      if (res?.episodes) {
        setSeasonEpisodesMap((prev) => ({
          ...prev,
          [seasonNum]: res.episodes,
        }));
      }
    } catch (err) {
      console.warn('Erro ao carregar episódios da temporada:', err);
    } finally {
      setLoadingSeason(false);
    }
  };

  const handleSelectSeason = (seasonNum) => {
    setSelectedSeason(seasonNum);
    loadSeasonEpisodes(seasonNum);
  };

  useEffect(() => {
    if ((movie?.media_type === 'tv' || movie?.media_type === 'anime') && reviews.length > 0) {
      const reviewedSeasons = [...new Set(reviews.map((r) => r.season_number).filter(Boolean))];
      reviewedSeasons.forEach((sNum) => {
        if (!seasonEpisodesMap[sNum] && !seasonEpisodesMap[String(sNum)]) {
          loadSeasonEpisodes(sNum);
        }
      });
    }
  }, [movie?.media_type, reviews, seasonEpisodesMap]);

  const getEpisodeDetails = (seasonNum, epNum) => {
    if (!seasonNum || !epNum) return null;
    const sEps = seasonEpisodesMap[seasonNum] || seasonEpisodesMap[String(seasonNum)];
    if (!sEps || !Array.isArray(sEps)) return null;
    return sEps.find((ep) => Number(ep.episode_number) === Number(epNum)) || null;
  };

  useEffect(() => {
    loadData();
    setShowAllCast(false);
    setActiveInfoTab('cast');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [id, mediaType]);

  if (loading) {
    return <MovieDetailSkeleton />;
  }

  if (error || !movie || !movie.tmdb_id) {
    return <NotFoundPage />;
  }

  const unreleased = isUnreleased(movie.release_date);
  const userReviews = username
    ? reviews.filter(
        (r) =>
          (r.username && r.username.toLowerCase() === username.toLowerCase()) ||
          (r.user_id && r.user_id.toLowerCase() === username.toLowerCase())
      )
    : [];
  const otherReviews = username
    ? reviews.filter(
        (r) =>
          (!r.username || r.username.toLowerCase() !== username.toLowerCase()) &&
          (!r.user_id || r.user_id.toLowerCase() !== username.toLowerCase())
      )
    : reviews;

  const isSeriesOrAnime = Boolean(
    movie.media_type === 'tv' ||
    (movie.media_type === 'anime' && (movie.number_of_seasons > 0 || (movie.seasons && movie.seasons.length > 0)))
  );

  const userAlreadyReviewed = Boolean(
    username &&
      (isSeriesOrAnime
        ? userReviews.some((r) => (!r.season_number || r.season_number === 0) && (!r.episode_number || r.episode_number === 0))
        : userReviews.length > 0)
  );

  const mediaKeyType = movie?.media_type || mediaType || 'movie';
  const currentStatus = getCachedStatus(id, mediaKeyType);
  const isWatched = Boolean(currentStatus.is_watched || userAlreadyReviewed);
  const isFavorite = Boolean(currentStatus.is_favorite);
  const hasReview = Boolean(currentStatus.has_review || userAlreadyReviewed);

  const runtimeHours = movie.runtime ? Math.floor(movie.runtime / 60) : 0;
  const runtimeMins = movie.runtime ? movie.runtime % 60 : 0;
  const runtimeStr = movie.runtime ? `${runtimeHours > 0 ? `${runtimeHours}H ` : ''}${runtimeMins}MIN` : '';

  const getYouTubeKey = (url) => {
    if (!url) return null;
    const match = url.match(/(?:watch\?v=|embed\/|youtu\.be\/)([a-zA-Z0-9_-]+)/);
    return match ? match[1] : null;
  };
  const trailerKey = getYouTubeKey(movie.trailer_url);

  const getClassIndBadge = (cert) => {
    if (!cert) return null;
    const c = String(cert).toUpperCase().trim();
    if (c === 'L' || c === 'LIVRE') return <span className="classind-badge classind-l">L</span>;
    if (c === '10') return <span className="classind-badge classind-10">10</span>;
    if (c === '12') return <span className="classind-badge classind-12">12</span>;
    if (c === '14') return <span className="classind-badge classind-14">14</span>;
    if (c === '16') return <span className="classind-badge classind-16">16</span>;
    if (c === '18') return <span className="classind-badge classind-18">18</span>;
    return <span className="movie-genre-badge">{c}</span>;
  };

  const translateStatus = (s) => {
    if (!s) return '';
    const map = {
      Released: 'Lançado',
      'Post Production': 'Pós-Produção',
      'In Production': 'Em Produção',
      Planned: 'Planejado',
      Canceled: 'Cancelado',
      'Returning Series': 'Em Exibição',
      Ended: 'Finalizada',
    };
    return map[s] || s;
  };

  const wp = movie.watch_providers || {};
  const flatrateList = wp.flatrate || [];
  const rentList = wp.rent || [];
  const buyList = wp.buy || [];
  const hasAnyProviders = flatrateList.length > 0 || rentList.length > 0 || buyList.length > 0;

  const allProviders = (() => {
    const map = new Map();
    const addToMap = (list, type) => {
      list.forEach((p) => {
        if (!map.has(p.provider_name)) {
          map.set(p.provider_name, { ...p, types: [type] });
        } else {
          map.get(p.provider_name).types.push(type);
        }
      });
    };
    addToMap(flatrateList, 'Assinatura');
    addToMap(rentList, 'Aluguel');
    addToMap(buyList, 'Compra');
    return Array.from(map.values());
  })();

  const scrollRecs = (dir) => {
    if (recsCarouselRef.current) {
      const scrollAmt = dir === 'left' ? -520 : 520;
      recsCarouselRef.current.scrollBy({ left: scrollAmt, behavior: 'smooth' });
    }
  };

  const castList = movie.cast || [];
  const visibleCast = showAllCast ? castList : castList.slice(0, INITIAL_CAST_COUNT);
  const hasMoreCast = castList.length > INITIAL_CAST_COUNT;

  return (
    <div>
      {/* HERO BANNER DO TÍTULO */}
      <section className="movie-detail-hero">
        <div className="movie-detail-bg">
          <img
            src={
              movie.backdrop_url ||
              movie.poster_url ||
              'https://image.tmdb.org/t/p/w1280/qeQJx07rK2xm8SD2sJxFKhE7gs0.jpg'
            }
            alt={movie.title}
          />
        </div>

        <div className="movie-detail-content">
          {/* COLUNA ESQUERDA: PÔSTER + AVALIAR + PREVIEW STREAMING */}
          <div className="movie-detail-poster-col">
            <div className="movie-detail-poster">
              <img
                src={
                  movie.poster_url ||
                  'https://images.unsplash.com/photo-1518676590629-3dcbd9c5a5c9?auto=format&fit=crop&w=400&q=80'
                }
                alt={movie.title}
              />
            </div>

            {/* BARRA DE ATIVIDADE: ASSISTIDO & FAVORITO */}
            <div className="movie-detail-activity-bar">
              <button
                type="button"
                className={`movie-detail-act-btn ${isWatched ? 'active-watched' : ''}`}
                onClick={() =>
                  toggleWatched({
                    tmdbId: id,
                    mediaType: mediaKeyType,
                    title: movie.title,
                    posterUrl: movie.poster_url,
                  })
                }
                title={isWatched ? 'Assistido — Clique para alternar' : 'Marcar como assistido'}
              >
                <Eye size={15} strokeWidth={isWatched ? 2.5 : 2} />
                <span>ASSISTIDO</span>
              </button>

              <button
                type="button"
                className={`movie-detail-act-btn ${isFavorite ? 'active-favorite' : ''}`}
                onClick={() =>
                  toggleFavorite({
                    tmdbId: id,
                    mediaType: mediaKeyType,
                    title: movie.title,
                    posterUrl: movie.poster_url,
                  })
                }
                title={isFavorite ? 'Favorito — Clique para remover' : 'Adicionar aos favoritos'}
              >
                <Heart size={15} fill={isFavorite ? 'currentColor' : 'none'} strokeWidth={isFavorite ? 2.5 : 2} />
                <span>{isFavorite ? 'FAVORITO' : 'FAVORITAR'}</span>
              </button>
            </div>

            {unreleased ? (
              <div className="movie-unreleased-badge" title="Este título ainda não foi lançado">
                <Clock size={16} style={{ flexShrink: 0 }} />
                <span>NÃO DISPONÍVEL (ESTREIA EM {formatReleaseDate(movie.release_date).toUpperCase()})</span>
              </div>
            ) : userAlreadyReviewed ? (
              <div className="movie-already-reviewed-badge">
                <Check size={16} />
                {isAnime(movie) ? 'VOCÊ JÁ AVALIOU O ANIME' : movie.media_type === 'tv' ? 'VOCÊ JÁ AVALIOU A SÉRIE' : 'VOCÊ JÁ AVALIOU'}
              </div>
            ) : (
              <button
                className="movie-detail-eval-btn"
                onClick={() => openReviewModal(movie, loadData)}
              >
                <Star size={15} fill="currentColor" />
                AVALIAR {isAnime(movie) ? (isSeriesOrAnime ? 'ANIME COMPLETO' : 'ESTE ANIME') : isSeriesOrAnime ? 'SÉRIE COMPLETA' : 'ESTE FILME'}
              </button>
            )}

            {/* PREVIEW COMPACTO DE STREAMING NO BRASIL */}
            {hasAnyProviders && (
              <div className="hero-streaming-preview">
                <div className="hero-streaming-title">
                  <span>DISPONÍVEL NO BRASIL</span>
                </div>
                <div className="hero-streaming-logos">
                  {allProviders.slice(0, 6).map((p, idx) => (
                    <img
                      key={idx}
                      src={p.logo_url}
                      alt={p.provider_name}
                      title={`${p.provider_name} — ${p.types.join(', ')}`}
                      className="hero-streaming-logo-img"
                    />
                  ))}
                  {allProviders.length > 6 && (
                    <span className="hero-streaming-overflow">+{allProviders.length - 6}</span>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* COLUNA DIREITA: INFORMAÇÕES DETALHADAS */}
          <div className="movie-detail-info-col">
            <button className="movie-detail-back-btn" onClick={() => navigate(-1)}>
              <ArrowLeft size={14} style={{ marginRight: '6px' }} />
              VOLTAR
            </button>

            {/* KICKER DE CABEÇALHO REFINADO */}
            <div className="movie-detail-kicker">
              <span className="movie-kicker-type">
                {isAnime(movie) ? 'ANIME' : movie.media_type === 'tv' ? 'SÉRIE' : 'FILME'}
              </span>
              {movie.certification && getClassIndBadge(movie.certification)}
              {movie.genres && movie.genres.length > 0 && (
                <span className="movie-kicker-genres">{movie.genres.slice(0, 3).join(' · ')}</span>
              )}
              {movie.status && (
                <span className="movie-kicker-status">• {translateStatus(movie.status)}</span>
              )}
            </div>

            {/* TÍTULO */}
            <h1 className="movie-detail-title">{movie.title}</h1>

            {/* TÍTULO ORIGINAL (QUANDO DIFERENTE) */}
            {movie.original_title && movie.original_title.toLowerCase() !== movie.title.toLowerCase() && (
              <div className="movie-original-title">
                <span>{movie.original_title}</span>
                {movie.original_language && (
                  <span className="movie-genre-badge" style={{ padding: '1px 6px', fontSize: '0.62rem' }}>
                    {movie.original_language.toUpperCase()}
                  </span>
                )}
              </div>
            )}

            {/* TAGLINE EDITORIAL SUAVE */}
            {movie.tagline && <p className="movie-detail-tagline">"{movie.tagline}"</p>}

            {/* METADADOS ESSENCIAIS: ANO • TEMPO/TEMPORADAS • IDIOMAS */}
            <div className="movie-detail-meta">
              <span>{movie.release_date ? movie.release_date.substring(0, 4) : '2026'}</span>
              {isEpisodic(movie) && movie.number_of_seasons ? (
                <span>
                  • {movie.number_of_seasons} Temporada{movie.number_of_seasons > 1 ? 's' : ''} (
                  {movie.number_of_episodes || 0} eps)
                </span>
              ) : (
                runtimeStr && <span>• {runtimeStr}</span>
              )}
              {movie.spoken_languages && movie.spoken_languages.length > 0 && (
                <span>• {movie.spoken_languages.slice(0, 2).join(', ')}</span>
              )}
            </div>

            {/* CRIAÇÃO & DIREÇÃO (INLINE TIPOGRÁFICO ELEGANTE, SEM BLOCOS PESADOS) */}
            {movie.directors && movie.directors.length > 0 && (
              <div className="movie-detail-directors-inline">
                <span className="director-inline-label">
                  {isEpisodic(movie) ? 'Criação / Direção:' : 'Direção:'}
                </span>
                <span className="director-inline-names">
                  {movie.directors.slice(0, 3).join(', ')}
                  {movie.directors.length > 3 && (
                    <span className="director-inline-more"> (+{movie.directors.length - 3})</span>
                  )}
                </span>
              </div>
            )}

            {/* SINOPSE */}
            <p className="movie-detail-synopsis">
              {movie.overview || 'Sinopse não disponível para este título.'}
            </p>

            {/* LINKS EXTERNOS SUTIS (IMDB & SITE OFICIAL) */}
            {(movie.imdb_id || movie.homepage) && (
              <div className="movie-external-links">
                {movie.imdb_id && (
                  <a
                    href={`https://www.imdb.com/title/${movie.imdb_id}`}
                    target="_blank"
                    rel="noreferrer"
                    className="movie-ext-badge imdb"
                  >
                    IMDb
                    <ExternalLink size={10} />
                  </a>
                )}
                {movie.homepage && (
                  <a
                    href={movie.homepage}
                    target="_blank"
                    rel="noreferrer"
                    className="movie-ext-badge"
                  >
                    <Globe size={10} />
                    Site Oficial
                    <ExternalLink size={10} />
                  </a>
                )}
              </div>
            )}

            {/* LEDGER DE AVALIAÇÃO DESTILADO (APENAS TMDB E CRITICBOX) */}
            <div className="movie-detail-ledger">
              <div className="detail-ledger-item">
                <span className="detail-ledger-score">
                  <span className="detail-ledger-star" aria-hidden="true">★</span>
                  {movie.tmdb_vote_average ? movie.tmdb_vote_average.toFixed(1) : '-'}
                </span>
                <div className="detail-ledger-meta">
                  <span className="detail-ledger-label">ÍNDICE TMDB</span>
                  <span className="detail-ledger-sub">
                    {movie.vote_count ? `${movie.vote_count.toLocaleString('pt-BR')} VOTOS` : 'BASE GLOBAL'}
                  </span>
                </div>
              </div>
              <div className="detail-ledger-divider" />
              <div className="detail-ledger-item">
                <span className={`detail-ledger-score ${movie.criticbox_rating > 0 ? 'accent' : 'unrated'}`}>
                  {movie.criticbox_rating > 0 ? (
                    <>
                      <span className="cb-square-icon" aria-hidden="true">■</span>
                      {movie.criticbox_rating.toFixed(1)}
                    </>
                  ) : (
                    <>
                      <span className="cb-square-icon" aria-hidden="true">■</span>
                      —
                    </>
                  )}
                </span>
                <div className="detail-ledger-meta">
                  <span className="detail-ledger-label">NOTA CRITICBOX</span>
                  <span className="detail-ledger-sub">
                    {movie.criticbox_review_count > 0
                      ? `${movie.criticbox_review_count} ${movie.criticbox_review_count === 1 ? 'CRÍTICA' : 'CRÍTICAS'}`
                      : 'SEM AVALIAÇÕES'}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* SEÇÃO GUIA DE TEMPORADAS E EPISÓDIOS (PARA SÉRIES) */}
      <SeriesEpisodeGuide
        movie={movie}
        selectedSeason={selectedSeason}
        handleSelectSeason={handleSelectSeason}
        loadingSeason={loadingSeason}
        seasonEpisodesMap={seasonEpisodesMap}
        userReviews={userReviews}
        loadData={loadData}
      />

      {/* SEÇÃO DO TRAILER OFICIAL */}
      {trailerKey && (
        <section className="section" style={{ paddingTop: '30px', paddingBottom: '30px' }}>
          <div className="section-header">
            <div className="section-title-group">
              <span className="section-num">
                <PlayCircle size={18} />
              </span>
              <h2 className="section-title">Trailer Oficial</h2>
            </div>
            <a href={movie.trailer_url} target="_blank" rel="noreferrer" className="section-link">
              ABRIR NO YOUTUBE
              <ExternalLink size={13} />
            </a>
          </div>
          <div className="trailer-frame-wrap">
            <iframe
              src={`https://www.youtube-nocookie.com/embed/${trailerKey}`}
              title={`${movie.title} Trailer`}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
            />
          </div>
        </section>
      )}

      {/* SEÇÃO TABULADA: ELENCO | FICHA TÉCNICA | MERCADO */}
      <ProductionDossier
        movie={movie}
        activeInfoTab={activeInfoTab}
        setActiveInfoTab={setActiveInfoTab}
        castList={castList}
        visibleCast={visibleCast}
        showAllCast={showAllCast}
        setShowAllCast={setShowAllCast}
        hasMoreCast={hasMoreCast}
        INITIAL_CAST_COUNT={INITIAL_CAST_COUNT}
        runtimeStr={runtimeStr}
        hasAnyProviders={hasAnyProviders}
        allProviders={allProviders}
      />

      {/* SEÇÃO TÍTULOS RECOMENDADOS / SIMILARES */}
      <RecommendationsCarousel
        recommendations={movie.recommendations}
        recsCarouselRef={recsCarouselRef}
        scrollRecs={scrollRecs}
        navigate={navigate}
      />

      {/* SEÇÃO DE CRÍTICAS DA COMUNIDADE */}
      <section className="section" style={{ paddingTop: '30px', paddingBottom: '60px' }}>
        <div className="section-header">
          <div className="section-title-group">
            <span className="section-num">
              <MessageSquare size={18} />
            </span>
            <h2 className="section-title">Críticas da Comunidade ({reviews.length})</h2>
          </div>
          {unreleased ? (
            <span className="movie-unreleased-chip">
              <Clock size={14} />
              ESTREIA EM {formatReleaseDate(movie.release_date)}
            </span>
          ) : userAlreadyReviewed ? (
            <span className="movie-already-reviewed-badge" style={{ padding: '6px 14px' }}>
              <Check size={14} />
              {isAnime(movie) ? 'AVALIAÇÃO DO ANIME PUBLICADA' : isEpisodic(movie) ? 'AVALIAÇÃO DA SÉRIE PUBLICADA' : 'SUA CRÍTICA JÁ FOI PUBLICADA'}
            </span>
          ) : (
            <button className="nav-btn nav-btn-accent" onClick={() => openReviewModal(movie, loadData)}>
              <Plus size={14} style={{ marginRight: '6px' }} />
              {isAnime(movie) ? (isEpisodic(movie) ? 'AVALIAR ANIME COMPLETO' : 'AVALIAR ANIME') : isEpisodic(movie) ? 'AVALIAR SÉRIE COMPLETA' : 'ESCREVER CRÍTICA'}
            </button>
          )}
        </div>

        {reviews.length === 0 ? (
          <div className="detail-reviews-empty">
            <h3 className="detail-reviews-empty-title">
              {unreleased ? 'Título aguardando lançamento' : 'Nenhuma avaliação para este título ainda'}
            </h3>
            <p className="detail-reviews-empty-desc">
              {unreleased
                ? `As avaliações serão liberadas a partir de ${formatReleaseDate(movie.release_date)}.`
                : 'Seja o primeiro a compartilhar sua análise crítica com a comunidade.'}
            </p>
            {!unreleased && (
              <button className="nav-btn nav-btn-accent" onClick={() => openReviewModal(movie, loadData)}>
                {isAnime(movie) ? (movie.media_type === 'tv' ? 'AVALIAR ANIME COMPLETO AGORA' : `AVALIAR "${movie.title}" AGORA`) : movie.media_type === 'tv' ? 'AVALIAR SÉRIE COMPLETA AGORA' : `AVALIAR "${movie.title}" AGORA`}
                <ArrowRight size={14} style={{ marginLeft: '6px' }} />
              </button>
            )}
          </div>
        ) : (
          <div className="movie-reviews-list">
            {userReviews.length > 0 && (
              <div className="movie-reviews-divider">
                <div className="movie-reviews-divider-line" />
                <span className="movie-reviews-divider-label">Sua Crítica</span>
                <div className="movie-reviews-divider-line" />
              </div>
            )}

            {userReviews.map((r) => {
              const epDetails = getEpisodeDetails(r.season_number, r.episode_number);
              return (
                <ReviewCard
                  key={r.review_id}
                  review={r}
                  episodeName={epDetails?.name}
                  episodeStillUrl={epDetails?.still_url}
                  onDelete={loadData}
                  isAnime={isAnime(movie)}
                />
              );
            })}

            {userReviews.length > 0 && otherReviews.length > 0 && (
              <div className="movie-reviews-divider">
                <div className="movie-reviews-divider-line" />
                <span className="movie-reviews-divider-label">Críticas da Comunidade</span>
                <div className="movie-reviews-divider-line" />
              </div>
            )}

            {otherReviews.map((r) => {
              const epDetails = getEpisodeDetails(r.season_number, r.episode_number);
              return (
                <ReviewCard
                  key={r.review_id}
                  review={r}
                  episodeName={epDetails?.name}
                  episodeStillUrl={epDetails?.still_url}
                  onDelete={loadData}
                  isAnime={isAnime(movie)}
                />
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
