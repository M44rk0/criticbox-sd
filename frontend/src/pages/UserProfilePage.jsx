import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  MessageSquare,
  Eye,
  Heart,
  Users,
  UserCheck,
  UserPlus,
  UserX,
  Search,
  X,
  Compass,
  ArrowLeft,
  Inbox,
  Award,
  SlidersHorizontal,
  Plus,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { useReviewModal } from '../context/ReviewModalContext';
import { useActivity } from '../context/ActivityContext';
import {
  getUserProfile,
  followUser,
  unfollowUser,
  getUserFollowers,
  getUserFollowing,
} from '../api/social';
import { getUserReviews, getMyReviews } from '../api/reviews';
import {
  getUserWatched,
  getUserFavorites,
  getMyWatched,
  getMyFavorites,
} from '../api/activity';
import { getMovieDetails } from '../api/movies';
import { getClientToken } from '../api/client';
import {
  computeReviewStats,
  computeActivityStats,
  filterActivityItems,
} from '../utils/activityHelpers';
import { isAnime, isEpisodic } from '../utils/media';
import ReviewCard from '../components/ReviewCard';
import MediaActivityGrid from '../components/MediaActivityGrid';
import './MyBoxPage.css';
import './UserProfilePage.css';

function CategorySearchToolbar({
  counts,
  showAnimeTab,
  activeCategory,
  onSelectCategory,
  showUnreviewedFilter = false,
  reviewFilter = 'all',
  onReviewFilterChange,
  unreviewedCount = 0,
  searchQuery,
  onSearchChange,
  placeholder,
}) {
  const categories = [
    { id: 'all', label: 'Todas', count: counts.all },
    { id: 'movie', label: 'Filmes', count: counts.movie },
    { id: 'tv', label: 'Séries', count: counts.tv },
  ];

  if (showAnimeTab) {
    categories.push({ id: 'anime', label: 'Animes', count: counts.anime });
  }

  return (
    <div className="my-box-toolbar">
      <div className="my-box-filters-group">
        <div className="my-box-segmented-tabs" role="tablist">
          {categories.map((cat) => (
            <button
              key={cat.id}
              type="button"
              role="tab"
              aria-selected={activeCategory === cat.id}
              className={`my-box-seg-btn ${activeCategory === cat.id ? 'active' : ''}`}
              onClick={() => onSelectCategory(cat.id)}
            >
              <span>{cat.label}</span>
              <span className="my-box-tab-count">{cat.count}</span>
            </button>
          ))}
        </div>

        {showUnreviewedFilter && (
          <div className="my-box-segmented-tabs my-box-status-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={reviewFilter === 'all'}
              className={`my-box-seg-btn ${reviewFilter === 'all' ? 'active' : ''}`}
              onClick={() => onReviewFilterChange('all')}
            >
              <span>Todos</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={reviewFilter === 'unreviewed'}
              className={`my-box-seg-btn ${reviewFilter === 'unreviewed' ? 'active' : ''}`}
              onClick={() => onReviewFilterChange('unreviewed')}
              title="Mostrar apenas títulos assistidos que ainda não possuem avaliação"
            >
              <span>Não Avaliados</span>
              <span className="my-box-tab-count">{unreviewedCount}</span>
            </button>
          </div>
        )}
      </div>

      <div className="my-box-toolbar-right">
        <div className="my-box-search-field">
          <Search size={14} className="my-box-search-icon" />
          <input
            type="text"
            className="my-box-search-input"
            placeholder={placeholder}
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
          />
          {searchQuery && (
            <button
              type="button"
              className="my-box-search-clear"
              onClick={() => onSearchChange('')}
              title="Limpar busca"
              aria-label="Limpar busca"
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function FilterEmptyCard({ title, description, onReset }) {
  return (
    <div className="my-box-empty-card" style={{ padding: '48px 24px' }}>
      <h3 className="my-box-empty-title" style={{ fontSize: '1.15rem' }}>
        {title}
      </h3>
      <p className="my-box-empty-desc" style={{ marginBottom: '16px' }}>
        {description}
      </p>
      <button type="button" className="nav-btn nav-btn-ghost" onClick={onReset}>
        LIMPAR FILTROS
      </button>
    </div>
  );
}

export default function UserProfilePage() {
  const { username: rawUsername } = useParams();
  const username = (rawUsername || '').replace(/^@+/, '').trim();
  const navigate = useNavigate();
  const { isLoggedIn, username: authUsername, token, openAuth } = useAuth();
  const cleanAuthUser = (authUsername || '').replace(/^@+/, '').trim();
  const { showToast } = useToast();
  const { reviewRevision } = useReviewModal();
  const { activityRevision, seedActivityItems } = useActivity();

  const [profile, setProfile] = useState(null);
  const [reviews, setReviews] = useState([]);
  const [watched, setWatched] = useState([]);
  const [favorites, setFavorites] = useState([]);
  const [followers, setFollowers] = useState([]);
  const [following, setFollowing] = useState([]);
  const [dynamicPosters, setDynamicPosters] = useState({});
  const fetchedPostersRef = useRef(new Set());

  const [activeTab, setActiveTab] = useState('dossier');
  const [socialSubTab, setSocialSubTab] = useState('followers');
  const [activeCategory, setActiveCategory] = useState('all');
  const [reviewFilter, setReviewFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [isPublicPreview, setIsPublicPreview] = useState(false);
  const [isMobileViewport, setIsMobileViewport] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 768px)').matches : false
  );

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const media = window.matchMedia('(max-width: 768px)');
    const onChange = (e) => setIsMobileViewport(e.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  const [loading, setLoading] = useState(true);
  const [socialLoading, setSocialLoading] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);

  const loadedUsernameRef = useRef('');
  const isInitialLoadRef = useRef(true);

  const isSelf = Boolean(
    isLoggedIn &&
      cleanAuthUser &&
      username &&
      cleanAuthUser.toLowerCase() === username.toLowerCase()
  );

  // Quando o dono ativa "Ver como visitante", toda a UI alterna para o modo público fiel
  const showPublicPreview = isSelf && isPublicPreview;
  const effectiveIsSelf = isSelf && !showPublicPreview;

  // Reset de abas, prévia e filtros ao navegar para outro usuário
  useEffect(() => {
    setActiveTab('dossier');
    setSocialSubTab('followers');
    setActiveCategory('all');
    setReviewFilter('all');
    setSearchQuery('');
    setIsPublicPreview(false);
    setFollowers([]);
    setFollowing([]);
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, [username]);

  // Carregamento principal (usa endpoints autenticados com dados privados quando for o próprio usuário)
  useEffect(() => {
    let isMounted = true;
    const isSameUserReload =
      loadedUsernameRef.current.toLowerCase() === username.toLowerCase();

    async function loadData() {
      if (!username) return;
      if (!isSameUserReload) {
        setLoading(true);
        isInitialLoadRef.current = true;
      }

      const usePrivateOwnerEndpoints = isSelf && Boolean(token || getClientToken());

      try {
        const [profData, revData, watchData, favData] = await Promise.all([
          getUserProfile(username).catch(() => null),
          (usePrivateOwnerEndpoints
            ? getMyReviews()
            : getUserReviews(username)
          ).catch(() => []),
          (usePrivateOwnerEndpoints
            ? getMyWatched(1, 100)
            : getUserWatched(username, 1, 100)
          ).catch(() => []),
          (usePrivateOwnerEndpoints
            ? getMyFavorites(1, 100)
            : getUserFavorites(username, 1, 100)
          ).catch(() => []),
        ]);

        if (!isMounted) return;

        const revList = Array.isArray(revData) ? revData : [];
        const watList = Array.isArray(watchData) ? watchData : [];
        const favList = Array.isArray(favData) ? favData : [];

        setProfile(profData);
        setReviews(revList);
        setWatched(watList);
        setFavorites(favList);

        if (usePrivateOwnerEndpoints) {
          seedActivityItems(watList, 'watched');
          seedActivityItems(favList, 'favorite');
        }

        loadedUsernameRef.current = username;
      } catch {
        if (isMounted) {
          showToast('Erro ao carregar perfil.', true);
        }
      } finally {
        if (isMounted) {
          setLoading(false);
          isInitialLoadRef.current = false;
        }
      }
    }

    loadData();
    return () => {
      isMounted = false;
    };
  }, [username, isSelf, token]);

  // Sincronização silenciosa ao criar ou excluir uma avaliação
  useEffect(() => {
    if (!isSelf || !isLoggedIn || reviewRevision === 0 || isInitialLoadRef.current) return;
    let isMounted = true;

    Promise.all([getMyReviews().catch(() => null), getMyWatched(1, 100).catch(() => null)]).then(
      ([revData, watData]) => {
        if (!isMounted) return;
        if (Array.isArray(revData)) setReviews(revData);
        if (Array.isArray(watData)) {
          setWatched(watData);
          seedActivityItems(watData, 'watched');
        }
      }
    );

    return () => {
      isMounted = false;
    };
  }, [reviewRevision, isSelf, isLoggedIn]);

  // Sincronização silenciosa ao marcar/desmarcar assistidos ou favoritos
  useEffect(() => {
    if (!isSelf || !isLoggedIn || activityRevision === 0 || isInitialLoadRef.current) return;
    let isMounted = true;

    Promise.all([getMyWatched(1, 100).catch(() => null), getMyFavorites(1, 100).catch(() => null)]).then(
      ([watData, favData]) => {
        if (!isMounted) return;
        if (Array.isArray(watData)) {
          setWatched(watData);
          seedActivityItems(watData, 'watched');
        }
        if (Array.isArray(favData)) {
          setFavorites(favData);
          seedActivityItems(favData, 'favorite');
        }
      }
    );

    return () => {
      isMounted = false;
    };
  }, [activityRevision, isSelf, isLoggedIn]);

  // Carrega seguidores e seguindo sob demanda
  useEffect(() => {
    if (activeTab !== 'connections') return;
    let isMounted = true;
    setSocialLoading(true);
    Promise.all([
      getUserFollowers(username).catch(() => []),
      getUserFollowing(username).catch(() => []),
    ])
      .then(([followersData, followingData]) => {
        if (!isMounted) return;
        setFollowers(Array.isArray(followersData) ? followersData : []);
        setFollowing(Array.isArray(followingData) ? followingData : []);
      })
      .finally(() => {
        if (isMounted) setSocialLoading(false);
      });
    return () => {
      isMounted = false;
    };
  }, [activeTab, username]);

  const handleFollowToggle = async () => {
    if (!isLoggedIn) {
      openAuth('login');
      return;
    }
    if (!profile) return;

    setActionLoading(true);
    try {
      if (profile.is_following) {
        await unfollowUser(username);
        setProfile((prev) => ({
          ...prev,
          is_following: false,
          is_mutual: false,
          followers_count: Math.max(0, (prev?.followers_count || 1) - 1),
        }));
        showToast(`Você deixou de seguir ${username}.`);
      } else {
        const res = await followUser(username);
        setProfile((prev) => ({
          ...prev,
          is_following: true,
          is_mutual: Boolean(res?.is_mutual),
          followers_count: (prev?.followers_count || 0) + 1,
        }));
        showToast(
          res?.is_mutual
            ? 'Vocês agora são amigos na rede!'
            : `Você agora está seguindo ${username}!`
        );
      }
    } catch (err) {
      showToast(err.message || 'Erro ao atualizar conexão.', true);
    } finally {
      setActionLoading(false);
    }
  };

  // Ao apagar uma crítica, mantém a obra marcada como assistida sem avaliação vinculada
  const handleDeleteReview = (deletedId) => {
    const deletedRev = reviews.find((r) => (r.review_id || r.id) === deletedId);
    setReviews((prev) => prev.filter((r) => (r.review_id || r.id) !== deletedId));

    if (deletedRev) {
      setWatched((prev) =>
        prev.map((w) => {
          if (
            Number(w.tmdb_id) === Number(deletedRev.tmdb_id) &&
            (w.media_type || 'movie') === (deletedRev.media_type || 'movie')
          ) {
            return {
              ...w,
              has_review: false,
              user_rating: 0,
              review_id: '',
            };
          }
          return w;
        })
      );
    }
  };

  const reviewStats = useMemo(() => computeReviewStats(reviews), [reviews]);
  const watchedStats = useMemo(() => computeActivityStats(watched), [watched]);
  const favoriteStats = useMemo(() => computeActivityStats(favorites), [favorites]);

  const unreviewedCategoryCounts = useMemo(() => {
    let all = 0;
    let movie = 0;
    let tv = 0;
    let anime = 0;
    watched.forEach((w) => {
      if (!w.has_review) {
        all++;
        if (isAnime(w)) anime++;
        else if (isEpisodic(w)) tv++;
        else movie++;
      }
    });
    return { all, movie, tv, anime };
  }, [watched]);

  const hasAnyAnime = useMemo(() => {
    return (
      (reviewStats.animeCount || 0) > 0 ||
      (watchedStats.animeCount || 0) > 0 ||
      (favoriteStats.animeCount || 0) > 0
    );
  }, [reviewStats, watchedStats, favoriteStats]);

  const postersMap = useMemo(() => {
    const map = { ...dynamicPosters };
    for (const list of [reviews, watched, favorites]) {
      for (const item of list) {
        if (item.poster_url) {
          map[`${item.tmdb_id}_${item.media_type || 'movie'}`] = item.poster_url;
          map[item.tmdb_id] = item.poster_url;
        }
      }
    }
    return map;
  }, [reviews, watched, favorites, dynamicPosters]);

  const resolvePoster = (item) =>
    item.poster_url ||
    postersMap[`${item.tmdb_id}_${item.media_type || 'movie'}`] ||
    postersMap[item.tmdb_id];

  // Busca pôsteres ausentes em lote atômico
  useEffect(() => {
    const missingMap = new Map();
    for (const r of reviews) {
      const key = `${r.tmdb_id}_${r.media_type || 'movie'}`;
      if (!r.poster_url && !postersMap[key] && !fetchedPostersRef.current.has(key)) {
        missingMap.set(key, { id: r.tmdb_id, type: r.media_type || 'movie', key });
      }
    }
    const batch = Array.from(missingMap.values()).slice(0, 5);
    if (batch.length === 0) return;

    batch.forEach(({ key }) => fetchedPostersRef.current.add(key));
    Promise.all(
      batch.map(async ({ id, type, key }) => {
        try {
          const details = await getMovieDetails(id, type);
          return details?.poster_url ? { id, key, url: details.poster_url } : null;
        } catch {
          return null;
        }
      })
    ).then((results) => {
      const valid = results.filter(Boolean);
      if (valid.length > 0) {
        setDynamicPosters((prev) => {
          const next = { ...prev };
          for (const { id, key, url } of valid) {
            next[key] = url;
            next[id] = url;
          }
          return next;
        });
      }
    });
  }, [reviews, postersMap]);

  const fourPillars = useMemo(() => {
    if (profile?.four_pillars) {
      try {
        const saved = JSON.parse(profile.four_pillars);
        if (Array.isArray(saved)) {
          return saved.map((item) => ({
            ...item,
            poster_url: item.poster_url || postersMap[item.tmdb_id],
          }));
        }
      } catch {}
    }
    return [];
  }, [profile?.four_pillars, postersMap]);

  const ratingSpectrum = useMemo(() => {
    const counts = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
    let max = 0;
    for (const r of reviews) {
      const score = Number(r.rating) || 0;
      if (score > 0) {
        const star = Math.min(5, Math.max(1, Math.round(score)));
        counts[star] = (counts[star] || 0) + 1;
        if (counts[star] > max) max = counts[star];
      }
    }
    return { counts, max: max || 1 };
  }, [reviews]);

  const filteredReviews = useMemo(
    () => filterActivityItems(reviews, activeCategory, searchQuery),
    [reviews, activeCategory, searchQuery]
  );
  const filteredWatched = useMemo(
    () => filterActivityItems(watched, activeCategory, searchQuery, effectiveIsSelf ? reviewFilter : 'all'),
    [watched, activeCategory, searchQuery, effectiveIsSelf, reviewFilter]
  );
  const filteredFavorites = useMemo(
    () => filterActivityItems(favorites, activeCategory, searchQuery),
    [favorites, activeCategory, searchQuery]
  );

  const memberSinceYear =
    profile?.created_at && profile.created_at.length >= 4
      ? profile.created_at.substring(0, 4)
      : '2026';

  const switchTab = (tabId) => {
    setActiveTab(tabId);
    setActiveCategory('all');
    setReviewFilter('all');
    setSearchQuery('');
  };

  const resetFilters = () => {
    setActiveCategory('all');
    setReviewFilter('all');
    setSearchQuery('');
  };

  const renderProfileReviewCard = (rev) => {
    const displayReview = showPublicPreview
      ? { ...rev, custom_rating: null, watched_with: '', viewing_venue: '' }
      : rev;

    return (
      <ReviewCard
        key={rev.review_id || rev.id}
        review={displayReview}
        posterUrl={resolvePoster(rev)}
        showPoster={true}
        onDelete={effectiveIsSelf ? handleDeleteReview : null}
        canDelete={effectiveIsSelf}
        variant="editorial"
        context={effectiveIsSelf ? 'my-box' : 'profile'}
        isAnime={isAnime(rev)}
      />
    );
  };

  if (loading) {
    return (
      <div className="user-profile-page">
        <div className="my-box-loading">
          <span className="my-box-loading-indicator" />
          <span>Carregando perfil de {username}...</span>
        </div>
      </div>
    );
  }

  if (!profile || profile.success === false || (!profile.username && !profile.user_id)) {
    return (
      <div className="user-profile-page">
        <div className="my-box-empty-card" style={{ padding: '80px 32px' }}>
          <div className="my-box-empty-icon">
            <UserX size={22} />
          </div>
          <h2 className="my-box-empty-title">USUÁRIO NÃO ENCONTRADO</h2>
          <p className="my-box-empty-desc" style={{ maxWidth: '420px', marginBottom: '24px' }}>
            Não encontramos nenhum perfil correspondente a <strong>{username}</strong> no Criticbox.
          </p>
          <button type="button" className="nav-btn nav-btn-accent" onClick={() => navigate('/')}>
            <ArrowLeft size={13} style={{ marginRight: '6px' }} />
            VOLTAR AO INÍCIO
          </button>
        </div>
      </div>
    );
  }

  const navTabs = [
    { id: 'dossier', label: 'VISÃO GERAL', icon: Award, count: null },
    { id: 'reviews', label: 'CRÍTICAS', icon: MessageSquare, count: reviews.length },
    { id: 'watched', label: 'ASSISTIDOS', icon: Eye, count: watched.length },
    { id: 'favorites', label: 'FAVORITOS', icon: Heart, count: favorites.length },
    {
      id: 'connections',
      label: 'CONEXÕES',
      icon: Users,
      count: (profile.followers_count || 0) + (profile.following_count || 0),
    },
  ];

  const activeSocialList = socialSubTab === 'followers' ? followers : following;

  return (
    <div className="user-profile-page">
      {/* PRÉVIA COMO VISITANTE */}
      {showPublicPreview && (
        <div className="profile-public-preview-banner" role="status">
          <div className="profile-public-preview-info">
            <Eye size={14} strokeWidth={2.2} aria-hidden="true" />
            <span className="profile-public-preview-label">MODO VISITANTE</span>
          </div>
          <button
            type="button"
            className="profile-public-preview-exit"
            onClick={() => setIsPublicPreview(false)}
          >
            <ArrowLeft size={13} strokeWidth={2.2} />
            <span>VOLTAR AO MEU PERFIL</span>
          </button>
        </div>
      )}

      {/* 1. CABEÇALHO DO PERFIL */}
      <header className="profile-masthead">
        <div className="profile-identity-strip">
          <div className="profile-identity-main">
            <div
              className={`profile-avatar-wrap ${effectiveIsSelf ? 'profile-avatar-self' : ''}`}
              onClick={effectiveIsSelf ? () => navigate('/editar-perfil') : undefined}
              onKeyDown={
                effectiveIsSelf
                  ? (e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        navigate('/editar-perfil');
                      }
                    }
                  : undefined
              }
              title={effectiveIsSelf ? 'Clique para editar foto de perfil e seus Top 4 filmes & séries' : undefined}
              role={effectiveIsSelf ? 'button' : undefined}
              tabIndex={effectiveIsSelf ? 0 : undefined}
            >
              {profile.avatar_url ? (
                <img src={profile.avatar_url} alt={profile.username} />
              ) : (
                (profile.username || 'U')[0].toUpperCase()
              )}
            </div>

            <div className="profile-identity-info">
              <div className="profile-title-wrap">
                <h1 className="profile-username">{profile.username}</h1>
                {!isSelf && profile.is_mutual && (
                  <span className="profile-pill-badge friends" title="Vocês se seguem mutuamente!">
                    <Users size={12} strokeWidth={2.2} /> AMIGOS
                  </span>
                )}
                {!isSelf && !profile.is_mutual && profile.is_followed_by && (
                  <span className="profile-pill-badge follows-you" title={`${profile.username} segue você!`}>
                    <UserCheck size={12} strokeWidth={2.2} /> SEGUE VOCÊ
                  </span>
                )}
              </div>
              <span className="profile-bio-sub">• Perfil ativo desde {memberSinceYear}</span>
            </div>
          </div>

          <div className="profile-masthead-actions">
            {isSelf ? (
              showPublicPreview ? (
                <button
                  type="button"
                  className="nav-btn nav-btn-accent"
                  disabled
                  style={{ opacity: 0.75, cursor: 'default' }}
                  title="Prévia de como outros usuários veem o botão Seguir no seu perfil"
                >
                  <UserPlus size={13} style={{ marginRight: '6px' }} />
                  SEGUIR
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="nav-btn nav-btn-accent"
                    onClick={() => navigate('/editar-perfil')}
                  >
                    <SlidersHorizontal size={13} style={{ marginRight: '6px' }} />
                    EDITAR PERFIL
                  </button>
                  <button
                    type="button"
                    className="nav-btn nav-btn-ghost"
                    onClick={() => setIsPublicPreview(true)}
                    title="Veja exatamente como seu perfil aparece para outros usuários"
                  >
                    <Eye size={13} style={{ marginRight: '6px' }} />
                    VER COMO VISITANTE
                  </button>
                </>
              )
            ) : (
              <button
                type="button"
                className={`nav-btn ${profile.is_following ? 'nav-btn-ghost' : 'nav-btn-accent'}`}
                onClick={handleFollowToggle}
                disabled={actionLoading}
              >
                {actionLoading ? (
                  'PROCESSANDO...'
                ) : profile.is_following ? (
                  <>
                    <UserCheck size={13} style={{ marginRight: '6px' }} />
                    SEGUINDO
                  </>
                ) : (
                  <>
                    <UserPlus size={13} style={{ marginRight: '6px' }} />
                    SEGUIR
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </header>

      {/* 2. ABAS DE NAVEGAÇÃO */}
      <nav className="profile-nav-bar" role="tablist">
        {navTabs.map(({ id, label, icon: Icon, count }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={activeTab === id}
            className={`profile-nav-tab ${activeTab === id ? 'active' : ''}`}
            onClick={() => switchTab(id)}
          >
            <Icon size={15} />
            <span>{label}</span>
            {count !== null && <span className="profile-nav-count">{count}</span>}
          </button>
        ))}
      </nav>

      {/* 3. VISÃO 1: VISÃO GERAL */}
      {activeTab === 'dossier' && (
        <>
          <section className="profile-pillars-section">
            <div className="profile-section-heading">
              <div className="profile-section-title">
                <span className="profile-section-title-accent">01</span>
                <span>TOP 4 FILMES & SÉRIES</span>
              </div>
              <span className="profile-section-desc">FAVORITOS DO PERFIL</span>
            </div>

            <div className="profile-pillars-grid">
              {fourPillars.map((item, idx) => (
                <div
                  key={item.tmdb_id || idx}
                  className="pillar-card"
                  onClick={() =>
                    navigate(`/movie/${item.tmdb_id}?type=${item.media_type || 'movie'}`)
                  }
                  title={item.title}
                >
                  <span className="pillar-rank-badge">#{String(idx + 1).padStart(2, '0')}</span>
                  <div className="pillar-poster-wrap">
                    <img
                      src={item.poster_url || 'https://via.placeholder.com/500x750?text=Sem+Poster'}
                      alt={item.title}
                      loading="lazy"
                    />
                  </div>
                  <div className="pillar-info">
                    <span className="pillar-title">{item.title}</span>
                    <div className="pillar-meta">
                      <span>{item.media_type === 'tv' ? 'SÉRIE' : 'FILME'}</span>
                      {item.rating && <span>★ {Number(item.rating).toFixed(1)}</span>}
                    </div>
                  </div>
                </div>
              ))}

              {Array.from({ length: Math.max(0, 4 - fourPillars.length) }).map((_, i) => (
                <div key={`empty-${i}`} className="pillar-empty-card">
                  <span className="pillar-empty-icon">■</span>
                  <span className="pillar-empty-text">
                    TOP #{String(fourPillars.length + i + 1).padStart(2, '0')} VAZIO
                  </span>
                  {effectiveIsSelf && (
                    <button
                      type="button"
                      className="pillar-empty-btn"
                      onClick={() => navigate('/editar-perfil')}
                    >
                      <Plus size={11} style={{ marginRight: '4px' }} />
                      ESCOLHER FAVORITO
                    </button>
                  )}
                </div>
              ))}
            </div>
          </section>

          <div className="profile-editorial-layout">
            <div className="profile-critique-column">
              <div className="profile-section-heading" style={{ marginBottom: '12px' }}>
                <div className="profile-section-title">
                  <span className="profile-section-title-accent">02</span>
                  <span>CRÍTICAS RECENTES</span>
                </div>
                <span className="profile-section-desc">{reviews.length} PUBLICAÇÕES</span>
              </div>

              {reviews.length === 0 ? (
                <div className="my-box-empty-card">
                  <div className="my-box-empty-icon">
                    <Inbox size={20} />
                  </div>
                  <h3 className="my-box-empty-title">
                    {effectiveIsSelf ? 'SUA CAIXA DE CRÍTICAS ESTÁ VAZIA' : 'NENHUMA CRÍTICA PUBLICADA'}
                  </h3>
                  <p className="my-box-empty-desc">
                    {effectiveIsSelf
                      ? 'Explore o catálogo para registrar suas notas, comentários e detalhes de sessão.'
                      : 'Este usuário ainda não publicou avaliações sobre os títulos assistidos.'}
                  </p>
                  {effectiveIsSelf && (
                    <button
                      type="button"
                      className="nav-btn nav-btn-accent"
                      onClick={() => navigate('/search?filter=trending')}
                    >
                      <Compass size={14} style={{ marginRight: '8px' }} />
                      EXPLORAR CATÁLOGO EM ALTA
                    </button>
                  )}
                </div>
              ) : (
                (() => {
                  const recentLimit = isMobileViewport ? 3 : 6;
                  return (
                    <div className="profile-critiques-list">
                      {reviews.slice(0, recentLimit).map(renderProfileReviewCard)}

                      {reviews.length > recentLimit && (
                        <button
                          type="button"
                          className="profile-sidebar-view-all"
                          style={{ padding: '12px', marginTop: '8px' }}
                          onClick={() => switchTab('reviews')}
                        >
                          VER TODAS AS {reviews.length} CRÍTICAS →
                        </button>
                      )}
                    </div>
                  );
                })()
              )}
            </div>

            <aside className="profile-sidebar-column">
              <div className="profile-sidebar-card">
                <div className="profile-card-header">
                  <span className="profile-card-title">RADIOGRAFIA CRÍTICA</span>
                </div>

                <div className="profile-spectrum-list">
                  {[5, 4, 3, 2, 1].map((star) => {
                    const count = ratingSpectrum.counts[star] || 0;
                    const pct = reviews.length > 0 ? (count / ratingSpectrum.max) * 100 : 0;

                    return (
                      <div key={star} className="profile-spectrum-row">
                        <span className="profile-spectrum-star">{star} ★</span>
                        <div className="profile-spectrum-bar-track">
                          <div
                            className="profile-spectrum-bar-fill"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <span className="profile-spectrum-count">{count}</span>
                      </div>
                    );
                  })}
                </div>

                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    paddingTop: '10px',
                    borderTop: '1px solid var(--gray-800)',
                    fontFamily: 'Space Grotesk, sans-serif',
                    fontSize: '0.75rem',
                    color: 'var(--gray-400)',
                  }}
                >
                  <span>Média Geral</span>
                  <strong style={{ color: 'var(--accent)', fontFamily: 'JetBrains Mono, monospace' }}>
                    ★ {reviewStats.avg || '—'}
                  </strong>
                </div>
              </div>

              <div className="profile-sidebar-card">
                <div className="profile-card-header">
                  <span className="profile-card-title">DIÁRIO RECENTE</span>
                  <span className="profile-card-badge">{watched.length} VISTOS</span>
                </div>

                {watched.length === 0 ? (
                  <p style={{ fontSize: '0.75rem', color: 'var(--gray-500)', margin: 0 }}>
                    Nenhum título recente registrado.
                  </p>
                ) : (
                  <>
                    <div className="profile-recent-strip">
                      {watched.slice(0, 6).map((item) => (
                        <div
                          key={item.tmdb_id}
                          className="profile-mini-poster"
                          onClick={() =>
                            navigate(`/movie/${item.tmdb_id}?type=${item.media_type || 'movie'}`)
                          }
                          title={item.movie_title || item.title}
                        >
                          <img
                            src={
                              resolvePoster(item) ||
                              'https://via.placeholder.com/300x450?text=Poster'
                            }
                            alt={item.movie_title || item.title}
                            loading="lazy"
                          />
                        </div>
                      ))}
                    </div>

                    <button
                      type="button"
                      className="profile-sidebar-view-all"
                      onClick={() => switchTab('watched')}
                    >
                      VER TODOS OS {watched.length} ASSISTIDOS →
                    </button>
                  </>
                )}
              </div>

              <div className="profile-sidebar-card">
                <div className="profile-card-header">
                  <span className="profile-card-title">COMUNIDADE</span>
                  <span className="profile-card-badge">CONEXÕES</span>
                </div>

                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-around',
                    textAlign: 'center',
                    padding: '8px 0',
                  }}
                >
                  <div
                    style={{ cursor: 'pointer' }}
                    onClick={() => {
                      switchTab('connections');
                      setSocialSubTab('followers');
                    }}
                  >
                    <div style={{ fontFamily: 'JetBrains Mono', fontSize: '1.2rem', fontWeight: 800, color: '#fff' }}>
                      {profile.followers_count || 0}
                    </div>
                    <div style={{ fontFamily: 'Space Grotesk', fontSize: '0.65rem', color: 'var(--gray-500)', textTransform: 'uppercase' }}>
                      Seguidores
                    </div>
                  </div>

                  <div style={{ width: '1px', background: 'var(--gray-800)' }} />

                  <div
                    style={{ cursor: 'pointer' }}
                    onClick={() => {
                      switchTab('connections');
                      setSocialSubTab('following');
                    }}
                  >
                    <div style={{ fontFamily: 'JetBrains Mono', fontSize: '1.2rem', fontWeight: 800, color: '#fff' }}>
                      {profile.following_count || 0}
                    </div>
                    <div style={{ fontFamily: 'Space Grotesk', fontSize: '0.65rem', color: 'var(--gray-500)', textTransform: 'uppercase' }}>
                      Seguindo
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  className="profile-sidebar-view-all"
                  onClick={() => switchTab('connections')}
                >
                  {effectiveIsSelf ? 'VER MINHAS CONEXÕES →' : 'EXPLORAR REDE DESTE USUÁRIO →'}
                </button>
              </div>
            </aside>
          </div>
        </>
      )}

      {/* 4. VISÃO 2: CRÍTICAS */}
      {activeTab === 'reviews' && (
        <>
          <CategorySearchToolbar
            counts={{
              all: reviewStats.total,
              movie: reviewStats.moviesCount,
              tv: reviewStats.tvCount,
              anime: reviewStats.animeCount,
            }}
            showAnimeTab={hasAnyAnime || activeCategory === 'anime'}
            activeCategory={activeCategory}
            onSelectCategory={setActiveCategory}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            placeholder="Filtrar críticas por obra ou texto..."
          />

          {reviews.length === 0 ? (
            <div className="my-box-empty-card">
              <div className="my-box-empty-icon">
                <Inbox size={22} />
              </div>
              <h2 className="my-box-empty-title">
                {effectiveIsSelf ? 'SUA CAIXA DE CRÍTICAS ESTÁ VAZIA' : 'NENHUMA CRÍTICA REGISTRADA'}
              </h2>
              <p className="my-box-empty-desc">
                {effectiveIsSelf
                  ? 'Você ainda não registrou nenhuma avaliação crítica. Explore o catálogo para registrar suas notas e comentários.'
                  : 'Este usuário ainda não publicou nenhuma avaliação no Criticbox.'}
              </p>
              {effectiveIsSelf && (
                <button
                  type="button"
                  className="nav-btn nav-btn-accent"
                  onClick={() => navigate('/search?filter=trending')}
                >
                  <Compass size={14} style={{ marginRight: '8px' }} />
                  EXPLORAR CATÁLOGO EM ALTA
                </button>
              )}
            </div>
          ) : filteredReviews.length === 0 ? (
            <FilterEmptyCard
              title="NENHUMA CRÍTICA ENCONTRADA"
              description="Nenhuma avaliação corresponde aos filtros ou ao termo pesquisado."
              onReset={resetFilters}
            />
          ) : (
            <div className="my-box-reviews-grid">
              {filteredReviews.map(renderProfileReviewCard)}
            </div>
          )}
        </>
      )}

      {/* 5. VISÃO 3 & 4: ASSISTIDOS E FAVORITOS */}
      {(activeTab === 'watched' || activeTab === 'favorites') && (() => {
        const isWatchedTab = activeTab === 'watched';
        const rawItems = isWatchedTab ? watched : favorites;
        const filteredItems = isWatchedTab ? filteredWatched : filteredFavorites;
        const stats = isWatchedTab ? watchedStats : favoriteStats;
        const toolbarCounts =
          isWatchedTab && effectiveIsSelf && reviewFilter === 'unreviewed'
            ? unreviewedCategoryCounts
            : {
                all: stats.total,
                movie: stats.moviesCount,
                tv: stats.tvCount,
                anime: stats.animeCount,
              };

        return (
          <>
            <CategorySearchToolbar
              counts={toolbarCounts}
              showAnimeTab={hasAnyAnime || activeCategory === 'anime'}
              activeCategory={activeCategory}
              onSelectCategory={setActiveCategory}
              showUnreviewedFilter={isWatchedTab && effectiveIsSelf}
              reviewFilter={reviewFilter}
              onReviewFilterChange={setReviewFilter}
              unreviewedCount={watchedStats.unreviewedCount}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              placeholder={
                isWatchedTab ? 'Buscar nos títulos assistidos...' : 'Buscar nos favoritos...'
              }
            />

            {rawItems.length === 0 ? (
              <div className="my-box-empty-card">
                <div
                  className="my-box-empty-icon"
                  style={
                    isWatchedTab
                      ? undefined
                      : { borderColor: 'rgba(255, 51, 102, 0.3)', color: '#ff3366' }
                  }
                >
                  {isWatchedTab ? <Eye size={22} /> : <Heart size={22} fill="currentColor" />}
                </div>
                <h2 className="my-box-empty-title">
                  {isWatchedTab
                    ? effectiveIsSelf
                      ? 'NENHUM TÍTULO MARCADO COMO ASSISTIDO'
                      : 'NENHUM TÍTULO ASSISTIDO'
                    : 'NENHUM TÍTULO FAVORITADO'}
                </h2>
                <p className="my-box-empty-desc">
                  {isWatchedTab
                    ? effectiveIsSelf
                      ? 'Marque filmes, séries e animes que você já assistiu pelo catálogo ou pela página do título. Tudo que você avaliar vira automaticamente assistido!'
                      : 'Este usuário ainda não registrou títulos assistidos.'
                    : effectiveIsSelf
                    ? 'Favorite os filmes e séries que marcaram sua trajetória clicando no coração em qualquer pôster ou página de detalhes.'
                    : 'Este usuário ainda não marcou títulos favoritos.'}
                </p>
                {effectiveIsSelf && (
                  <button
                    type="button"
                    className="nav-btn nav-btn-accent"
                    onClick={() => navigate('/search?filter=trending')}
                  >
                    <Compass size={14} style={{ marginRight: '8px' }} />
                    EXPLORAR CATÁLOGO EM ALTA
                  </button>
                )}
              </div>
            ) : filteredItems.length === 0 ? (
              <FilterEmptyCard
                title={
                  isWatchedTab && effectiveIsSelf && reviewFilter === 'unreviewed'
                    ? 'NENHUM TÍTULO PENDENTE DE CRÍTICA'
                    : 'NENHUM TÍTULO ENCONTRADO'
                }
                description={
                  isWatchedTab && effectiveIsSelf && reviewFilter === 'unreviewed'
                    ? 'Parabéns! Todas as obras assistidas correspondentes aos filtros ativos já possuem uma crítica registrada.'
                    : isWatchedTab
                    ? 'Nenhum título corresponde aos filtros ou ao termo pesquisado.'
                    : 'Nenhum título favorito corresponde aos filtros ou à busca.'
                }
                onReset={resetFilters}
              />
            ) : (
              <MediaActivityGrid
                items={filteredItems}
                posters={postersMap}
                onNavigate={(tmdbId, mediaType) =>
                  navigate(`/movie/${tmdbId}?type=${mediaType || 'movie'}`)
                }
                itemPrefix={isWatchedTab ? 'watched' : 'fav'}
              />
            )}
          </>
        );
      })()}

      {/* 6. VISÃO 5: CONEXÕES */}
      {activeTab === 'connections' && (
        <>
          <div className="my-box-toolbar" style={{ justifyContent: 'flex-start', gap: '16px' }}>
            <div className="my-box-segmented-tabs" role="tablist">
              <button
                type="button"
                className={`my-box-seg-btn ${socialSubTab === 'followers' ? 'active' : ''}`}
                onClick={() => setSocialSubTab('followers')}
              >
                <Users size={13} style={{ marginRight: '6px' }} />
                <span>Seguidores</span>
                <span className="my-box-tab-count">{profile.followers_count || 0}</span>
              </button>
              <button
                type="button"
                className={`my-box-seg-btn ${socialSubTab === 'following' ? 'active' : ''}`}
                onClick={() => setSocialSubTab('following')}
              >
                <UserCheck size={13} style={{ marginRight: '6px' }} />
                <span>Seguindo</span>
                <span className="my-box-tab-count">{profile.following_count || 0}</span>
              </button>
            </div>
          </div>

          {socialLoading ? (
            <div className="my-box-loading">
              <span className="my-box-loading-indicator" />
              <span>Consultando conexões da rede...</span>
            </div>
          ) : activeSocialList.length === 0 ? (
            <div className="my-box-empty-card">
              <div className="my-box-empty-icon">
                {socialSubTab === 'followers' ? <Users size={22} /> : <UserCheck size={22} />}
              </div>
              <h2 className="my-box-empty-title">
                {socialSubTab === 'followers'
                  ? 'SEM SEGUIDORES NO MOMENTO'
                  : 'NÃO SEGUE NINGUÉM AINDA'}
              </h2>
              <p className="my-box-empty-desc">
                {socialSubTab === 'followers'
                  ? effectiveIsSelf
                    ? 'Outros membros da comunidade que seguirem seu perfil aparecerão aqui.'
                    : 'Este usuário ainda não é acompanhado por outros membros da comunidade.'
                  : effectiveIsSelf
                  ? 'Você ainda não segue outros membros da rede.'
                  : 'Este usuário ainda não acompanha outros membros da rede.'}
              </p>
            </div>
          ) : (
            <div className="user-social-grid">
              {activeSocialList.map((u) => {
                const cleanUName = (u.username || '').replace(/^@+/, '');
                return (
                  <div
                    key={u.user_id || cleanUName}
                    className="user-social-card"
                    onClick={() => navigate(`/user/${cleanUName}`)}
                  >
                    <div className="user-social-card-left">
                      <div className="user-social-card-avatar">
                        {u.avatar_url ? (
                          <img src={u.avatar_url} alt={cleanUName} />
                        ) : (
                          cleanUName.charAt(0).toUpperCase()
                        )}
                      </div>
                      <div className="user-social-card-info">
                        <span className="user-social-card-name">{cleanUName}</span>
                        <span className="user-social-card-role">Membro Criticbox</span>
                      </div>
                    </div>
                    <span className="user-social-card-arrow">→</span>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}
