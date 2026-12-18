#!/bin/sh
# Daily database backup. Install on the server with:  crontab -e
#   15 2 * * * /home/ubuntu/EDUBOT/deploy/backup-cron.sh >> /home/ubuntu/edubot-backup.log 2>&1
cd "$(dirname "$0")/.." || exit 1
docker compose exec -T edubot node dist/db/backup.js /data/backups 14
