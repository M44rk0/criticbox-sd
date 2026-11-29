import React from 'react';
import { Navigate } from 'react-router-dom';
import { LogIn, UserPlus } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import './MyBoxPage.css';

/**
 * Rota de entrada "/minha-caixa":
 * Quando o usuário está autenticado, redireciona para o perfil unificado (/user/:username).
 * Quando está deslogado, exibe o convite de identificação.
 */
export default function MyBoxPage() {
  const { isLoggedIn, username, openAuth } = useAuth();
  const cleanUsername = (username || '').replace(/^@+/, '').trim();

  if (isLoggedIn && cleanUsername) {
    return <Navigate to={`/user/${encodeURIComponent(cleanUsername)}`} replace />;
  }

  return (
    <div className="my-box-page">
      <header className="my-box-header">
        <div className="my-box-header-main">
          <div className="my-box-title-row">
            <h1 className="my-box-title">MINHA CAIXA</h1>
          </div>
          <p className="my-box-subtitle">
            Seu acervo pessoal de críticas, filmes assistidos, favoritos e Top 4 do perfil.
          </p>
        </div>
      </header>

      <div className="my-box-empty-card">
        <div className="my-box-empty-icon">
          <LogIn size={20} />
        </div>
        <h2 className="my-box-empty-title">IDENTIFICAÇÃO NECESSÁRIA</h2>
        <p className="my-box-empty-desc">
          Entre na sua conta para acessar sua caixa de críticas, filmes assistidos, favoritos e perfil público.
        </p>
        <div className="my-box-auth-buttons">
          <button type="button" className="nav-btn nav-btn-accent" onClick={() => openAuth('login')}>
            <LogIn size={13} style={{ marginRight: '6px' }} />
            ENTRAR NA CONTA
          </button>
          <button type="button" className="nav-btn nav-btn-ghost" onClick={() => openAuth('register')}>
            <UserPlus size={13} style={{ marginRight: '6px' }} />
            CRIAR CONTA
          </button>
        </div>
      </div>
    </div>
  );
}
