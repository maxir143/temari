#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

# CI has no local service secrets: fill the blank .env.example values with throwaway ones.
cp .env.example .env
sed -i \
  -e "s|^POSTGRES_PASSWORD=$|POSTGRES_PASSWORD=$(openssl rand -hex 16)|" \
  -e "s|^APP_DB_PASSWORD=$|APP_DB_PASSWORD=$(openssl rand -hex 16)|" \
  -e "s|^SECRETS_KEY=$|SECRETS_KEY=$(openssl rand -base64 32)|" \
  .env
