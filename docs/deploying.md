# Deploying EDUBOT (free hosting)

EDUBOT runs on one small Linux server with **Docker**:

- **edubot**: the bot (Node.js + SQLite database in `data/db/`)
- **caddy**: the web server in front of it. It gets and renews a free HTTPS certificate on its
  own (Meta only talks to HTTPS addresses)

Only `/webhook`, `/privacy` and `/health` are reachable from the internet. The simulator is
switched off in production.

**Free option used here:** Oracle Cloud *Always Free* virtual machine plus a free
**DuckDNS** address. Alternative: a Google Cloud *e2-micro* free-tier VM (same steps from step 3).

> Free tiers can change, and Oracle may reclaim Always Free VMs it considers idle. Keep the
> daily backups (step 8) and the repository, so the bot can be rebuilt anywhere in about 30 minutes.

---

## 1. Create the server (Oracle Cloud)

1. Sign up at <https://www.oracle.com/cloud/free/> (a card is asked for identity; Always Free
   resources are not charged). Pick a home region near Zimbabwe, e.g. *South Africa (Johannesburg)*.
2. **Compute → Instances → Create instance**
   - Image: **Ubuntu 24.04**
   - Shape: **Ampere (VM.Standard.A1.Flex)**, 1 OCPU / 6 GB is plenty. If Oracle reports no
     capacity, try again later or use **VM.Standard.E2.1.Micro** (AMD, also Always Free)
   - Networking: create a VCN with a **public IP**
   - SSH keys: **Generate a key pair for me** → download the private key and keep it safe
3. Note the instance's **public IP address**.

## 2. Open ports 80 and 443

Oracle blocks them twice:

1. **Networking → Virtual cloud networks → your VCN → Security lists → Default →
   Add ingress rules**: source `0.0.0.0/0`, TCP, destination ports `80,443`.
2. On the server itself (step 3 first), allow them in the firewall:

   ```
   sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
   sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
   sudo netfilter-persistent save
   ```

## 3. Connect and install Docker

From PowerShell on your PC:

```powershell
ssh -i C:\path\to\ssh-key.key ubuntu@YOUR.PUBLIC.IP
```

On the server:

```
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker ubuntu
exit
```

Log in again so the `docker` group applies.

## 4. Free address: DuckDNS

1. Sign in at <https://www.duckdns.org>, create a subdomain (e.g. `eduvest-bot`) and set its IP to
   the server's public IP.
2. Your domain is now `eduvest-bot.duckdns.org`. Wait a minute, then check from your PC:
   `ping eduvest-bot.duckdns.org` should show the server's IP.

(When the school wants its own address, e.g. `bot.eduvest.co.zw`, point that name at the same IP
and change `DOMAIN` in `.env`.)

## 5. Copy EDUBOT to the server

**Option A, recommended:** push the project to a **private** GitHub repository, then on the server:

```
git clone https://github.com/YOUR-ACCOUNT/EDUBOT.git
cd EDUBOT
```

**Option B, no GitHub:** on your PC, in the project folder:

```powershell
git archive --format=tar.gz -o edubot.tar.gz HEAD
scp -i C:\path\to\ssh-key.key edubot.tar.gz ubuntu@YOUR.PUBLIC.IP:~
```

and on the server: `mkdir EDUBOT && tar -xzf edubot.tar.gz -C EDUBOT && cd EDUBOT`

Then create the database folder. It must belong to user id 1000, which the bot runs as inside Docker:

```
mkdir -p data/db
sudo chown 1000:1000 data/db
```

## 6. Create `.env` and start

```
cp .env.example .env
nano .env
```

Set at least:

```
DOMAIN=eduvest-bot.duckdns.org
SCHOOL_NAME=EduVest Learning Institution
PHONE_HASH_SECRET=        ← generate with: openssl rand -hex 32
META_ACCESS_TOKEN=        ← docs/meta-setup.md step 3
META_PHONE_NUMBER_ID=     ← docs/meta-setup.md step 2
META_APP_SECRET=          ← docs/meta-setup.md step 4
META_VERIFY_TOKEN=        ← docs/meta-setup.md step 5
```

`WHATSAPP_PROVIDER`, `NODE_ENV`, `DATABASE_PATH` and the content settings are set by
`docker-compose.yml`. Save (Ctrl+O, Enter, Ctrl+X), then protect the file and start:

```
chmod 600 .env
docker compose up -d --build
docker compose logs --tail 30 edubot
```

You should see `school content loaded` and `EDUBOT server started`. Open
`https://YOUR-DOMAIN/health` in a browser: `{"status":"ok",…,"provider":"meta"}`.

If EDUBOT stops at start-up, the log names the missing or wrong **setting** (never its value).

Now finish the Meta side: [meta-setup.md](meta-setup.md), from step 6.

## 7. Updating school information

School information lives in `data/content/school-content.json` (format:
[managing-content.md](managing-content.md)). It's loaded automatically every time EDUBOT starts.

**Recommended:** edit and check on your PC first (`npm run content:check`), commit, then on
the server:

```
git pull                      # or copy the new file across with scp
docker compose run --rm edubot node dist/content/load.js --check /app/data/content/school-content.json
docker compose restart edubot
```

The `--check` line previews the changes (+ new, ~ changed, - removed) and changes nothing. If the
file has a mistake, EDUBOT **refuses to start** and the log says what's wrong. The bot is down
until the file is fixed, so always run the check first.

## 8. Updating the program

```
git pull
docker compose up -d --build
```

## 9. Backups

Make a backup now, then every night:

```
chmod +x deploy/backup-cron.sh
./deploy/backup-cron.sh
crontab -e
```

Add this line (adjust the path if the project is elsewhere):

```
15 2 * * * /home/ubuntu/EDUBOT/deploy/backup-cron.sh >> /home/ubuntu/edubot-backup.log 2>&1
```

Backups go to `data/db/backups/` (the newest 14 are kept). Copy them off the server from time to time:

```powershell
scp -i C:\path\to\ssh-key.key -r ubuntu@YOUR.PUBLIC.IP:EDUBOT/data/db/backups .
```

**Restore:** `docker compose stop edubot`, copy a backup over `data/db/edubot.db` (remove any
`edubot.db-wal` and `edubot.db-shm` next to it), `docker compose start edubot`.

## 10. Emergency stop / rollback

| Need | Do |
|---|---|
| Stop the bot answering at once | `docker compose stop edubot`. Parents' messages still reach the school number but get no automatic reply |
| Disconnect from WhatsApp completely | Meta app → **WhatsApp → Configuration → Webhook**: unsubscribe **messages** |
| Go back to the previous program version | `git checkout <previous commit>` then `docker compose up -d --build` |

## Security checklist

- [ ] `.env` is `chmod 600` and never committed or shared
- [ ] `PHONE_HASH_SECRET` is a fresh random value (EDUBOT refuses the development default)
- [ ] Only ports 22, 80 and 443 are open
- [ ] The privacy page was approved by the school before being given to Meta
- [ ] Backups run nightly and are copied off the server regularly
- [ ] Ubuntu security updates: `sudo apt update && sudo apt upgrade` monthly (or enable
      `unattended-upgrades`)
