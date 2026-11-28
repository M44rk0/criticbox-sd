import contextlib
import os
import queue
import sqlite3
from collections.abc import Generator
from typing import Any

import pymysql
import pymysql.cursors
from dotenv import load_dotenv
from sqlalchemy import Engine, delete
from sqlalchemy.orm import Session, sessionmaker

from common.db_utils import (
    LazySchemaInitializer,
    build_mysql_url,
    create_service_engine,
    get_mysql_connection_params,
    get_unix_socket,
    is_mysql_env,
    resolve_sqlite_path,
)
from services.review_service.storage.models import (
    FavoriteItem,
    Review,
    ReviewBase,
    WatchedItem,
)

load_dotenv()


def is_mysql() -> bool:
    return is_mysql_env("REVIEW")


def get_sqlite_path() -> str:
    backend_dir = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
    return resolve_sqlite_path("REVIEW_DATABASE_PATH", backend_dir, "reviews.db")


def get_database_url() -> str:
    if is_mysql():
        return build_mysql_url("REVIEW", "criticbox_reviews")

    sqlite_path = get_sqlite_path().replace("\\", "/")
    return f"sqlite:///{sqlite_path}"


_ENGINES: dict[str, Engine] = {}
_SCHEMA_INIT = LazySchemaInitializer()


def get_engine() -> Engine:
    url = get_database_url()
    if url not in _ENGINES:
        unix_socket = get_unix_socket("REVIEW") if is_mysql() else ""
        _ENGINES[url] = create_service_engine(url, unix_socket=unix_socket)
    return _ENGINES[url]


def get_sessionmaker() -> sessionmaker[Session]:
    return sessionmaker(autocommit=False, autoflush=False, bind=get_engine())


@contextlib.contextmanager
def get_session() -> Generator[Session, None, None]:
    _SCHEMA_INIT.ensure_initialized(get_database_url(), init_db)
    sm = get_sessionmaker()
    session = sm()
    try:
        yield session
        session.commit()
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()


def init_db():
    url = get_database_url()
    engine = get_engine()
    ReviewBase.metadata.create_all(bind=engine)

    # Migração automática segura para colunas adicionadas recentemente
    with engine.begin() as conn:
        for col_name, col_type in [
            ("custom_rating", "INTEGER DEFAULT 0"),
            ("watched_with", "TEXT DEFAULT ''"),
            ("viewing_venue", "TEXT DEFAULT ''"),
        ]:
            try:
                conn.exec_driver_sql(f"ALTER TABLE reviews ADD COLUMN {col_name} {col_type}")
            except Exception:
                pass  # Coluna já existe ou banco já atualizado
    _SCHEMA_INIT.mark_initialized(url)


def clear_db():
    with get_session() as session:
        session.execute(delete(Review))
        session.execute(delete(WatchedItem))
        session.execute(delete(FavoriteItem))


class DBClient:
    """Adaptador de compatibilidade para consultas SQL raw (legado/Entrega 2).

    O código de produção canônico utiliza exclusivamente `get_session()` com SQLAlchemy ORM.
    """

    def __init__(self, conn: Any, is_mysql_conn: bool):
        self.conn = conn
        self.is_mysql = is_mysql_conn

    def execute(self, query: str, params: tuple = ()) -> Any:
        ph = "%s" if self.is_mysql else "?"
        adapted_query = query.replace("?", ph)
        if self.is_mysql:
            cursor = self.conn.cursor()
            cursor.execute(adapted_query, params)
            return cursor
        return self.conn.execute(adapted_query, params)


_SQLITE_POOL: queue.Queue = queue.Queue(maxsize=20)


def _create_sqlite_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(get_sqlite_path(), timeout=10.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA synchronous = NORMAL;")
    conn.execute("PRAGMA busy_timeout = 5000;")
    return conn


@contextlib.contextmanager
def get_connection():
    """Gerenciador de contexto legado para conexões SQL brutas (Entrega 2).

    Preferir `get_session()` para operações da aplicação.
    """
    if is_mysql():
        params = get_mysql_connection_params("REVIEW", "criticbox_reviews")
        connect_kwargs: dict[str, Any] = {
            "user": params["user"],
            "password": params["password"],
            "database": params["database"],
            "cursorclass": pymysql.cursors.DictCursor,
            "autocommit": True,
        }
        if params["unix_socket"]:
            connect_kwargs["unix_socket"] = params["unix_socket"]
        else:
            connect_kwargs["host"] = params["host"]
            connect_kwargs["port"] = params["port"]
        conn = pymysql.connect(**connect_kwargs)
        try:
            yield DBClient(conn, is_mysql_conn=True)
        finally:
            conn.close()
    else:
        conn = None
        try:
            conn = _SQLITE_POOL.get_nowait()
        except queue.Empty:
            conn = _create_sqlite_conn()

        cm = conn if hasattr(conn, "__enter__") else contextlib.nullcontext(conn)
        try:
            with cm:
                yield DBClient(conn, is_mysql_conn=False)
            try:
                _SQLITE_POOL.put_nowait(conn)
            except queue.Full:
                if hasattr(conn, "close"):
                    conn.close()
        except Exception:
            try:
                if hasattr(conn, "close"):
                    conn.close()
            except Exception:
                pass
            raise
