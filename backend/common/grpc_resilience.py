import os
import random
import signal
import threading
import time
from concurrent import futures

import grpc

from common.telemetry import TraceClientInterceptor, configure_service_logger

logger = configure_service_logger("GRPCResilience")

RETRYABLE_STATUS_CODES = (
    grpc.StatusCode.UNAVAILABLE,
    grpc.StatusCode.DEADLINE_EXCEEDED,
)


def is_truthy(val: str | None) -> bool:
    return (val or "").strip().lower() in ("1", "true", "yes", "on")


def resolve_service_port(env_key: str, default: int) -> int:
    """Resolve a porta de escuta priorizando PORT (Cloud Run) sobre a variável do serviço."""
    raw = (os.getenv("PORT") or os.getenv(env_key) or str(default)).strip()
    return int(raw)


def normalize_grpc_target(
    host: str,
    port: str | int | None,
    *,
    use_tls: bool | None = None,
    default_port: int = 50051,
) -> tuple[str, bool]:
    """Normaliza host/porta gRPC e determina se o canal deve usar TLS."""
    raw_host = (host or "localhost").strip()
    auto_tls = False

    if raw_host.startswith("https://"):
        raw_host = raw_host[len("https://") :]
        auto_tls = True
    elif raw_host.startswith("http://"):
        raw_host = raw_host[len("http://") :]

    clean_host = raw_host.split("/", 1)[0].strip() or "localhost"
    tls_enabled = use_tls if use_tls is not None else (auto_tls or is_truthy(os.getenv("GRPC_USE_TLS")))

    if ":" in clean_host:
        return clean_host, tls_enabled

    resolved_port = str(port).strip() if port not in (None, "") else ("443" if tls_enabled else str(default_port))
    return f"{clean_host}:{resolved_port}", tls_enabled


def _extract_rpc_error(outcome) -> grpc.RpcError | None:
    if isinstance(outcome, grpc.RpcError):
        return outcome
    if hasattr(outcome, "exception") and callable(outcome.exception):
        try:
            exc = outcome.exception()
            if isinstance(exc, grpc.RpcError):
                return exc
        except Exception:
            pass
    return None


class RetryClientInterceptor(grpc.UnaryUnaryClientInterceptor):
    """Interceptor gRPC cliente que aplica retries automáticos com exponential backoff."""

    def __init__(
        self,
        max_attempts: int | None = None,
        initial_backoff: float | None = None,
        max_backoff: float | None = None,
        retryable_codes: tuple[grpc.StatusCode, ...] = RETRYABLE_STATUS_CODES,
    ):
        self.max_attempts = max(
            1,
            max_attempts if max_attempts is not None else int(os.getenv("GRPC_RETRY_MAX_ATTEMPTS", "3")),
        )
        self.initial_backoff = (
            initial_backoff
            if initial_backoff is not None
            else float(os.getenv("GRPC_RETRY_BACKOFF", "0.2"))
        )
        self.max_backoff = (
            max_backoff if max_backoff is not None else float(os.getenv("GRPC_RETRY_MAX_BACKOFF", "1.5"))
        )
        self.retryable_codes = retryable_codes

    def _compute_delay(self, attempt: int) -> float:
        base = min(self.max_backoff, self.initial_backoff * (2 ** (attempt - 1)))
        jitter = random.uniform(0.0, min(0.05, base * 0.25)) if base > 0 else 0.0
        return base + jitter

    def intercept_unary_unary(self, continuation, client_call_details, request):
        last_outcome = None

        for attempt in range(1, self.max_attempts + 1):
            try:
                outcome = continuation(client_call_details, request)
            except grpc.RpcError as rpc_exc:
                code = rpc_exc.code() if hasattr(rpc_exc, "code") else None
                if code in self.retryable_codes and attempt < self.max_attempts:
                    delay = self._compute_delay(attempt)
                    logger.warning(
                        "gRPC %s falhou com %s (tentativa %d/%d). Retentando em %.2fs...",
                        getattr(client_call_details, "method", "RPC"),
                        getattr(code, "name", code),
                        attempt,
                        self.max_attempts,
                        delay,
                    )
                    if delay > 0:
                        time.sleep(delay)
                    continue
                raise

            rpc_error = _extract_rpc_error(outcome)
            if rpc_error is None:
                return outcome

            last_outcome = outcome
            code = rpc_error.code() if hasattr(rpc_error, "code") else None
            if code in self.retryable_codes and attempt < self.max_attempts:
                delay = self._compute_delay(attempt)
                logger.warning(
                    "gRPC %s falhou com %s (tentativa %d/%d). Retentando em %.2fs...",
                    getattr(client_call_details, "method", "RPC"),
                    getattr(code, "name", code),
                    attempt,
                    self.max_attempts,
                    delay,
                )
                if delay > 0:
                    time.sleep(delay)
                continue

            return outcome

        return last_outcome


def create_grpc_channel(
    host: str,
    port: str | int | None,
    *,
    default_port: int = 50051,
    use_tls: bool | None = None,
    max_attempts: int | None = None,
) -> tuple[grpc.Channel, str, bool]:
    """Cria canal gRPC (insecure local ou TLS em nuvem) com telemetria e retries."""
    target, tls_enabled = normalize_grpc_target(
        host,
        port,
        use_tls=use_tls,
        default_port=default_port,
    )
    options = [
        ("grpc.keepalive_time_ms", 30000),
        ("grpc.keepalive_timeout_ms", 10000),
        ("grpc.keepalive_permit_without_calls", 0),
        ("grpc.http2.max_pings_without_data", 2),
        ("grpc.max_receive_message_length", 16 * 1024 * 1024),
    ]

    if tls_enabled:
        base_channel = grpc.secure_channel(target, grpc.ssl_channel_credentials(), options=options)
    else:
        base_channel = grpc.insecure_channel(target, options=options)

    intercepted = grpc.intercept_channel(
        base_channel,
        TraceClientInterceptor(),
        RetryClientInterceptor(max_attempts=max_attempts),
    )
    return intercepted, target, tls_enabled


def serve_grpc(
    add_servicer_fn,
    servicer,
    port: int,
    service_name: str,
    service_logger,
    *,
    max_workers: int = 10,
    on_start=None,
) -> None:
    """Inicializa servidor gRPC com bind 0.0.0.0 e encerramento gracioso por SIGTERM."""
    server = grpc.server(futures.ThreadPoolExecutor(max_workers=max_workers))
    add_servicer_fn(servicer, server)
    server_address = f"0.0.0.0:{port}"
    server.add_insecure_port(server_address)
    service_logger.info("Servidor gRPC %s escutando em %s", service_name, server_address)

    if threading.current_thread() is threading.main_thread():
        def _handle_shutdown(signum, _frame):
            service_logger.info("Recebido sinal %s, encerrando %s...", signum, service_name)
            server.stop(grace=5)

        signal.signal(signal.SIGTERM, _handle_shutdown)
        signal.signal(signal.SIGINT, _handle_shutdown)

    if on_start is not None:
        on_start()

    server.start()
    server.wait_for_termination()
