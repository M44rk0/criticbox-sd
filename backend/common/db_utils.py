import logging
import os
import sqlite3
import tempfile
import threading
from collections.abc import Callable
from urllib.parse import quote_plus

from sqlalchemy import Engine, create_engine, event
from sqlalchemy.pool import StaticPool


def resolve_sqlite_path(env_key: str, default_dir: str, filename: str) -> str:
    """Resolve caminho SQLite local, com fallback temporário se o diretório for somente leitura."""
    custom_path = os.getenv(env_key) or os.getenv("DATABASE_PATH")
    if custom_path:
        return custom_path

    data_dir = os.path.join(default_dir, "data")
    try:
        os.makedirs(data_dir, exist_ok=True)
        return os.path.join(data_dir, filename)
    except OSError:
        fallback_dir = os.path.join(tempfile.gettempdir(), "criticbox-data")
        os.makedirs(fallback_dir, exist_ok=True)
        return os.path.join(fallback_dir, filename)


def is_mysql_env(prefix: str) -> bool:
    """Detecta se o serviço deve usar MySQL/Cloud SQL com base nas variáveis de ambiente."""
    if os.getenv(f"{prefix}_DATABASE_PATH") or os.getenv("DATABASE_PATH"):
        return False
    return (
        bool(
            os.getenv(f"{prefix}_DB_HOST")
            or os.getenv("DB_HOST")
            or os.getenv(f"{prefix}_DB_UNIX_SOCKET")
            or os.getenv("DB_UNIX_SOCKET")
        )
        or os.getenv("DB_TYPE", "").lower() == "mysql"
    )


def get_unix_socket(prefix: str) -> str:
    """Retorna o caminho do Unix socket (ex: /cloudsql/...) se configurado."""
    return (os.getenv(f"{prefix}_DB_UNIX_SOCKET") or os.getenv("DB_UNIX_SOCKET") or "").strip()


def get_mysql_connection_params(prefix: str, default_db: str) -> dict[str, str | int]:
    """Resolve parâmetros de conexão MySQL específicos do serviço com fallback global."""
    host = os.getenv(f"{prefix}_DB_HOST") or os.getenv("DB_HOST", "localhost")
    port = int(os.getenv(f"{prefix}_DB_PORT") or os.getenv("DB_PORT", "3306"))
    user = os.getenv(f"{prefix}_DB_USER") or os.getenv("DB_USER", "root")
    password = os.getenv(f"{prefix}_DB_PASSWORD") or os.getenv("DB_PASSWORD", "")
    legacy_name_key = f"DB_NAME_{prefix}"
    database = (
        os.getenv(f"{prefix}_DB_NAME")
        or os.getenv(legacy_name_key)
        or os.getenv("DB_NAME")
        or default_db
    )
    unix_socket = get_unix_socket(prefix)
    return {
        "host": host,
        "port": port,
        "user": user,
        "password": password,
        "database": database,
        "unix_socket": unix_socket,
    }


def build_mysql_url(prefix: str, default_db: str) -> str:
    """Constrói a URL SQLAlchemy mysql+pymysql com escape seguro de credenciais."""
    params = get_mysql_connection_params(prefix, default_db)
    user_enc = quote_plus(str(params["user"]))
    pass_enc = quote_plus(str(params["password"]))
    base_url = f"mysql+pymysql://{user_enc}:{pass_enc}@{params['host']}:{params['port']}/{params['database']}?charset=utf8mb4"
    if params["unix_socket"]:
        sock_enc = quote_plus(str(params["unix_socket"]))
        return f"{base_url}&unix_socket={sock_enc}"
    return base_url


def create_service_engine(url: str, *, unix_socket: str = "") -> Engine:
    """Cria Engine SQLAlchemy configurado para SQLite (WAL) ou MySQL/Cloud SQL (pool enxuto)."""
    if url.startswith("sqlite"):
        engine = create_engine(
            url,
            connect_args={"check_same_thread": False},
            poolclass=StaticPool if ":memory:" in url else None,
        )

        @event.listens_for(engine, "connect")
        def set_sqlite_pragma(dbapi_connection, connection_record):
            if isinstance(dbapi_connection, sqlite3.Connection):
                cursor = dbapi_connection.cursor()
                cursor.execute("PRAGMA journal_mode = WAL")
                cursor.execute("PRAGMA synchronous = NORMAL")
                cursor.execute("PRAGMA busy_timeout = 5000")
                cursor.close()

        return engine

    connect_args: dict[str, str | int] = {
        "connect_timeout": int(os.getenv("DB_CONNECT_TIMEOUT", "3")),
    }
    if unix_socket:
        connect_args["unix_socket"] = unix_socket
    return create_engine(
        url,
        pool_pre_ping=True,
        pool_recycle=int(os.getenv("DB_POOL_RECYCLE", "1800")),
        pool_size=int(os.getenv("DB_POOL_SIZE", "3")),
        max_overflow=int(os.getenv("DB_MAX_OVERFLOW", "2")),
        connect_args=connect_args,
    )


class LazySchemaInitializer:
    """Controla inicialização preguiçosa e thread-safe do schema por URL de banco."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._initialized_urls: set[str] = set()

    def mark_initialized(self, url: str) -> None:
        with self._lock:
            self._initialized_urls.add(url)

    def ensure_initialized(self, url: str, init_fn: Callable[[], None]) -> None:
        if url in self._initialized_urls:
            return
        with self._lock:
            if url in self._initialized_urls:
                return
            init_fn()
            self._initialized_urls.add(url)


def try_init_service_db(
    init_fn: Callable[[], None],
    service_name: str,
    service_logger: logging.Logger,
) -> bool:
    """Tenta inicializar o schema na partida sem derrubar o servidor se o banco estiver offline."""
    try:
        init_fn()
        service_logger.info("Banco de dados isolado inicializado no %s.", service_name)
        return True
    except Exception as exc:
        service_logger.warning(
            "Banco indisponível na inicialização do %s (%s). Servidor subirá e tentará inicializar quando o banco responder.",
            service_name,
            exc,
        )
        return False
