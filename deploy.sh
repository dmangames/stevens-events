#!/bin/sh
# Pull the latest code and rebuild the production stack. Run on the server: ./deploy.sh
set -e
cd "$(dirname "$0")"
git pull --ff-only
# Clear old build cache before building, so it can't fill the disk. Volumes (database, backups) are untouched.
docker builder prune -f
docker compose -f docker-compose.prod.yml up -d --build
docker image prune -f
