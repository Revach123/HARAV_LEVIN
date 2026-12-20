#!/usr/bin/env bash
# ============================================================================
#  scripts/ivrit_server/install.sh — התקנת שרת הזיהוי (ivrit.ai) על שרת Oracle Cloud חינמי (Ubuntu, ARM)
#
#  הרצה על השרת (פעם אחת; אפשר להריץ שוב לעדכון):
#    sudo bash install.sh <IVRIT_SECRET> [ACME_EMAIL]
#  ACME_EMAIL (רשות): מייל לרישום אצל ZeroSSL - אז התעודה מ-ZeroSSL קודם, ו-Let's Encrypt כגיבוי.
#  מתקין: Python + faster-whisper, המודל, שירות systemd (ivrit-stt), Caddy עם HTTPS אוטומטי
#  בכתובת <IP-עם-מקפים>.sslip.io, ופותח את פורטים 80/443 בחומת האש של השרת.
#  (בנוסף צריך לפתוח 80/443 גם בקונסולת Oracle - Security List. ר' README.)
# ============================================================================
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
SECRET="${1:-}"
EMAIL="${2:-}"
[ -n "$SECRET" ] || { echo "usage: sudo bash install.sh <IVRIT_SECRET>"; exit 1; }
[ "$(id -u)" = 0 ] || { echo "run with sudo"; exit 1; }
DIR=/opt/ivrit-stt
SRC="$(cd "$(dirname "$0")" && pwd)"

echo "== packages"
rm -f /etc/apt/sources.list.d/caddy-stable.list          # מקור חיצוני מגרסה קודמת של הסקריפט (חתימה לא תקינה)
apt-get -o DPkg::Lock::Timeout=900 update -y
apt-get -o DPkg::Lock::Timeout=900 install -y python3-venv python3-pip curl ca-certificates gnupg debian-keyring debian-archive-keyring apt-transport-https iptables-persistent

echo "== python env"
id ivrit >/dev/null 2>&1 || useradd --system --create-home --home-dir "$DIR" ivrit
mkdir -p "$DIR"
cp "$SRC/server.py" "$DIR/server.py"
[ -d "$DIR/venv" ] || python3 -m venv "$DIR/venv"
"$DIR/venv/bin/pip" install -q --upgrade pip
"$DIR/venv/bin/pip" install -q --upgrade "faster-whisper>=1.1,<2" "av>=11,<16"          # av 16+ לא תואם ל-faster-whisper 1.2 (metadata_errors)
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
# הגרסה הרשמית העדכנית מ-GitHub (בחבילה של Ubuntu 24.04 יש 2.6, שלא מצליחה לקבל תעודה מ-Let's Encrypt היום)
if dpkg -s caddy >/dev/null 2>&1; then apt-get -o DPkg::Lock::Timeout=900 remove -y caddy; fi
if ! /usr/bin/caddy version 2>/dev/null | grep -qE '^v2\.(8|9|[1-9][0-9])\.'; then
  case "$(uname -m)" in aarch64) A=arm64;; x86_64) A=amd64;; *) echo "unsupported arch"; exit 1;; esac
  V="$(curl -fsS https://api.github.com/repos/caddyserver/caddy/releases/latest | sed -n 's/.*"tag_name": *"v\([^"]*\)".*/\1/p')"
  [ -n "$V" ] || { echo "could not find the latest Caddy version"; exit 1; }
  systemctl stop caddy 2>/dev/null || true
  curl -fsSL "https://github.com/caddyserver/caddy/releases/download/v$V/caddy_${V}_linux_$A.tar.gz" | tar xz -C /usr/bin caddy
fi
/usr/bin/caddy version
id caddy >/dev/null 2>&1 || useradd --system --home /var/lib/caddy --create-home --shell /usr/sbin/nologin caddy
mkdir -p /var/lib/caddy && chown caddy:caddy /var/lib/caddy
systemctl unmask caddy 2>/dev/null || true          # הסרת החבילה של Ubuntu משאירה את השירות חסום (קישור ל-/dev/null)
rm -f /etc/systemd/system/caddy.service
cat > /etc/systemd/system/caddy.service <<'UNIT'
[Unit]
Description=Caddy
After=network-online.target
Wants=network-online.target

[Service]
User=caddy
Environment=HOME=/var/lib/caddy
ExecStart=/usr/bin/caddy run --environ --config /etc/caddy/Caddyfile
ExecReload=/usr/bin/caddy reload --config /etc/caddy/Caddyfile
AmbientCapabilities=CAP_NET_BIND_SERVICE
Restart=on-failure

[Install]
WantedBy=multi-user.target
UNIT
mkdir -p /etc/caddy
IP="$(curl -s https://api.ipify.org || true)"
[ -n "$IP" ] || IP="$(curl -s https://ifconfig.me)"
HOST="${IP//./-}.sslip.io"
GLOBAL=""
if [ -n "$EMAIL" ]; then
  GLOBAL="{
	email $EMAIL
	cert_issuer acme https://acme.zerossl.com/v2/DV90
	cert_issuer acme
}
"
fi
umask 027
cat > /etc/caddy/Caddyfile <<CADDY
$GLOBAL$HOST {
	request_body {
		max_size 5MB
	}
	reverse_proxy 127.0.0.1:8000
}
CADDY
chown root:caddy /etc/caddy/Caddyfile; chmod 640 /etc/caddy/Caddyfile
/usr/bin/caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null

systemctl daemon-reload
systemctl enable --now ivrit-stt caddy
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
