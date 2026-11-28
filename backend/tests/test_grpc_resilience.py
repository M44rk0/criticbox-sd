import os
import sys
import unittest
from unittest.mock import MagicMock, patch

import grpc

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)

from common.grpc_resilience import (
    RetryClientInterceptor,
    create_grpc_channel,
    normalize_grpc_target,
    resolve_service_port,
)


class _FakeRpcError(grpc.RpcError):
    def __init__(self, code: grpc.StatusCode, details: str = "erro"):
        super().__init__()
        self._code = code
        self._details = details

    def code(self):
        return self._code

    def details(self):
        return self._details


class TestGRPCResilienceAndCloudConfig(unittest.TestCase):
    def test_resolve_service_port_prioritizes_cloud_run_port(self):
        with patch.dict(os.environ, {"PORT": "8080", "MOVIE_SERVICE_PORT": "50051"}, clear=False):
            self.assertEqual(resolve_service_port("MOVIE_SERVICE_PORT", 50051), 8080)

        env_no_port = {k: v for k, v in os.environ.items() if k != "PORT"}
        env_no_port["MOVIE_SERVICE_PORT"] = "50099"
        with patch.dict(os.environ, env_no_port, clear=True):
            self.assertEqual(resolve_service_port("MOVIE_SERVICE_PORT", 50051), 50099)

        env_empty = {k: v for k, v in os.environ.items() if k not in ("PORT", "MOVIE_SERVICE_PORT")}
        with patch.dict(os.environ, env_empty, clear=True):
            self.assertEqual(resolve_service_port("MOVIE_SERVICE_PORT", 50051), 50051)

    def test_normalize_grpc_target_local_and_cloud_run_tls(self):
        with patch.dict(os.environ, {"GRPC_USE_TLS": "false"}, clear=False):
            target, tls = normalize_grpc_target("user-service", None, default_port=50053)
            self.assertEqual(target, "user-service:50053")
            self.assertFalse(tls)

        with patch.dict(os.environ, {"GRPC_USE_TLS": "true"}, clear=False):
            target, tls = normalize_grpc_target("criticbox-user.a.run.app", None, default_port=50053)
            self.assertEqual(target, "criticbox-user.a.run.app:443")
            self.assertTrue(tls)

        target_https, tls_https = normalize_grpc_target("https://criticbox-movie.a.run.app/", None, default_port=50051)
        self.assertEqual(target_https, "criticbox-movie.a.run.app:443")
        self.assertTrue(tls_https)

        target_explicit, tls_explicit = normalize_grpc_target("review-service:50052", "9999", use_tls=False)
        self.assertEqual(target_explicit, "review-service:50052")
        self.assertFalse(tls_explicit)

    def test_create_grpc_channel_selects_secure_or_insecure(self):
        with patch("grpc.secure_channel") as mock_secure, patch("grpc.insecure_channel") as mock_insecure:
            mock_secure.return_value = MagicMock(spec=grpc.Channel)
            mock_insecure.return_value = MagicMock(spec=grpc.Channel)

            _, target_tls, is_tls = create_grpc_channel("svc.a.run.app", "443", use_tls=True)
            self.assertTrue(is_tls)
            self.assertEqual(target_tls, "svc.a.run.app:443")
            mock_secure.assert_called_once()
            mock_insecure.assert_not_called()

            mock_secure.reset_mock()
            _, target_plain, is_plain = create_grpc_channel("localhost", "50051", use_tls=False)
            self.assertFalse(is_plain)
            self.assertEqual(target_plain, "localhost:50051")
            mock_insecure.assert_called_once()
            mock_secure.assert_not_called()

    def test_retry_interceptor_retries_transient_error_until_success(self):
        interceptor = RetryClientInterceptor(max_attempts=3, initial_backoff=0.0, max_backoff=0.0)
        details = MagicMock()
        details.method = "/review.ReviewService/GetMovieStats"

        outcomes = [
            _FakeRpcError(grpc.StatusCode.UNAVAILABLE, "temporarily down"),
            _FakeRpcError(grpc.StatusCode.DEADLINE_EXCEEDED, "slow"),
            "success-outcome",
        ]
        calls = 0

        def continuation(_details, _req):
            nonlocal calls
            res = outcomes[calls]
            calls += 1
            return res

        result = interceptor.intercept_unary_unary(continuation, details, "req")
        self.assertEqual(result, "success-outcome")
        self.assertEqual(calls, 3)

    def test_retry_interceptor_does_not_retry_non_retryable_status(self):
        interceptor = RetryClientInterceptor(max_attempts=3, initial_backoff=0.0, max_backoff=0.0)
        details = MagicMock()
        details.method = "/user.UserService/GetUserProfile"

        calls = 0

        def continuation(_details, _req):
            nonlocal calls
            calls += 1
            return _FakeRpcError(grpc.StatusCode.NOT_FOUND, "user not found")

        result = interceptor.intercept_unary_unary(continuation, details, "req")
        self.assertIsInstance(result, grpc.RpcError)
        self.assertEqual(result.code(), grpc.StatusCode.NOT_FOUND)
        self.assertEqual(calls, 1)

    def test_retry_interceptor_exhausts_attempts_on_raised_rpc_error(self):
        interceptor = RetryClientInterceptor(max_attempts=3, initial_backoff=0.0, max_backoff=0.0)
        details = MagicMock()
        details.method = "/movie.MovieService/SearchMovies"

        calls = 0

        def continuation(_details, _req):
            nonlocal calls
            calls += 1
            raise _FakeRpcError(grpc.StatusCode.UNAVAILABLE, "down")

        with self.assertRaises(grpc.RpcError):
            interceptor.intercept_unary_unary(continuation, details, "req")
        self.assertEqual(calls, 3)
