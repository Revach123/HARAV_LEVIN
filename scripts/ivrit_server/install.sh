#!/usr/bin/env bash
# ============================================================================
#  scripts/ivrit_server/install.sh — התקנת שרת הזיהוי (ivrit.ai) על שרת Oracle Cloud חינמי (Ubuntu, ARM)
#
#  הרצה על השרת (פעם אחת; אפשר להריץ שוב לעדכון):
#    sudo bash install.sh <IVRIT_SECRET>
#  מתקין: Python + faster-whisper, המודל, שירות systemd (ivrit-stt), Caddy עם HTTPS אוטומטי
#  בכתובת <IP-עם-מקפים>.sslip.io, ופותח את פורטים 80/443 בחומת האש של השרת.
#  (בנוסף צריך לפתוח 80/443 גם בקונסולת Oracle - Security List. ר' README.)
# ============================================================================
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
SECRET="${1:-}"
[ -n "$SECRET" ] || { echo "usage: sudo bash install.sh <IVRIT_SECRET>"; exit 1; }
[ "$(id -u)" = 0 ] || { echo "run with sudo"; exit 1; }
DIR=/opt/ivrit-stt
SRC="$(cd "$(dirname "$0")" && pwd)"

echo "== packages"
apt-get update -y
apt-get install -y python3-venv python3-pip curl ca-certificates gnupg debian-keyring debian-archive-keyring apt-transport-https iptables-persistent

echo "== python env"
id ivrit >/dev/null 2>&1 || useradd --system --create-home --home-dir "$DIR" ivrit
mkdir -p "$DIR"
cp "$SRC/server.py" "$DIR/server.py"
[ -d "$DIR/venv" ] || python3 -m venv "$DIR/venv"
"$DIR/venv/bin/pip" install -q --upgrade pip
"$DIR/venv/bin/pip" install -q --upgrade "faster-whisper>=1.1,<2"
chown -R ivrit:ivrit "$DIR"

echo "== config"
umask 077
cat > /etc/ivrit-stt.env <<CONF
IVRIT_SECRET=$SECRET
IVRIT_MODEL=ivrit-ai/whisper-large-v3-turbo-ct2
IVRIT_PORT=8000
HF_HOME=$DIR/hf
CONF
chown root:ivrit /etc/ivrit-stt.env; chmod 640 /etc/ivrit-stt.env

cat > /etc/systemd/system/ivrit-stt.service <<UNIT
[Unit]
Description=ivrit.ai speech-to-text for the IVR
After=network-online.target
Wants=network-online.target

[Service]
User=ivrit
EnvironmentFile=/etc/ivrit-stt.env
WorkingDirectory=$DIR
ExecStart=$DIR/venv/bin/python $DIR/server.py
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT

echo "== firewall (ports 80, 443)"
for p in 80 443; do
  iptables -C INPUT -p tcp --dport $p -j ACCEPT 2>/dev/null || iptables -I INPUT 1 -p tcp --dport $p -j ACCEPT
done
netfilter-persistent save

echo "== caddy (HTTPS)"
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y && apt-get install -y caddy
fi
IP="$(curl -s https://api.ipify.org || true)"
[ -n "$IP" ] || IP="$(curl -s https://ifconfig.me)"
HOST="${IP//./-}.sslip.io"
cat > /etc/caddy/Caddyfile <<CADDY
$HOST {
	request_body {
		max_size 5MB
	}
	reverse_proxy 127.0.0.1:8000
}
CADDY

systemctl daemon-reload
systemctl enable --now ivrit-stt
systemctl restart ivrit-stt caddy

echo "== loading the model (first time downloads ~1.6GB; may take a few minutes)"
for i in $(seq 1 120); do
  curl -sf http://127.0.0.1:8000/health >/dev/null && break
  sleep 5
done
curl -sf http://127.0.0.1:8000/health && echo || { echo "server not up yet - check: journalctl -u ivrit-stt -n 50"; exit 1; }

echo
echo "Done. In Cloudflare set:"
echo "  IVRIT_URL    = https://$HOST"
echo "  IVRIT_SECRET = (the same secret you passed here)"
echo "Check from outside:  curl https://$HOST/health"
