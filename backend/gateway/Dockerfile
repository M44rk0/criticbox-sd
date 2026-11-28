# syntax=docker/dockerfile:1

FROM python:3.12-slim-bookworm AS build

ENV PIP_NO_CACHE_DIR=1 \
    POETRY_VIRTUALENVS_CREATE=false

WORKDIR /workspace

RUN pip install --no-cache-dir poetry==2.4.1 \
    && python -m venv /opt/venv

COPY backend/pyproject.toml backend/poetry.lock ./
RUN VIRTUAL_ENV=/opt/venv PATH="/opt/venv/bin:$PATH" poetry install --only main --no-interaction --no-ansi --no-root

COPY backend/proto ./proto
COPY backend/scripts ./scripts
RUN /opt/venv/bin/python scripts/compile_proto.py

FROM python:3.12-slim-bookworm AS runtime

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONPATH=/app \
    PATH="/opt/venv/bin:$PATH"

WORKDIR /app

RUN groupadd --gid 10001 app \
    && useradd --uid 10001 --gid app --no-create-home app

COPY --from=build /opt/venv /opt/venv
COPY --from=build /workspace/generated ./generated
COPY backend/common ./common
COPY backend/gateway ./gateway

RUN chown -R 10001:10001 /app
USER 10001:10001

EXPOSE 8000
ENTRYPOINT ["python", "-m", "gateway"]
