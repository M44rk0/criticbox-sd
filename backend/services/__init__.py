import importlib

__all__ = ["user_service", "review_service", "movie_service", "tmdb"]


def __getattr__(name: str):
    if name in __all__:
        return importlib.import_module(f"services.{name}")
    raise AttributeError(f"module 'services' has no attribute {name!r}")
