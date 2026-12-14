# Build/run only on an existing, authorized GPU host. This does not rent a GPU.
FROM python:3.11.14-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends git libsndfile1 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY services/omnivoice/requirements.lock /tmp/requirements.lock
RUN pip install --no-cache-dir -r /tmp/requirements.lock
COPY config/omnivoice-kazakh.json /app/config/omnivoice-kazakh.json
COPY services/omnivoice /app/services/omnivoice
ENV HF_HOME=/data/huggingface OMNIVOICE_STATE_DIR=/data/omnivoice OMNIVOICE_PRECISION=fp16
EXPOSE 8000
CMD ["uvicorn", "services.omnivoice.server:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
