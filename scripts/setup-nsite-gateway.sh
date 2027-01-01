#!/usr/bin/env bash
#
# One-shot setup for a self-hosted nsite gateway that serves this site
# (the "bchnostr" NAMED nsite) at a custom domain over HTTPS.
#
# Run ONCE on your server (the box running nginx + strfry):
#
#     sudo bash setup-nsite-gateway.sh
#
# After this, you never touch the server again. To update the live site,
# just redeploy from Shakespeare — the gateway serves whatever manifest
# you've published, automatically.
#
# Safe to re-run: it recreates the container and rewrites the nginx site,
# but will not touch strfry or your other sites.
# ---------------------------------------------------------------------------
set -euo pipefail

# ── Settings (edit these two if they ever change) ─────────────────────────
DOMAIN="nsite.bchnostr.com"
# The NAMED-site label = base36(pubkey) + d-tag. This is what the gateway
# resolves to your site. It is stable for this npub + "bchnostr" d-tag.
NSITE_LABEL="5kesma493az1861vfs1smf013ag9df417rjs5683ml69rzhs5obchnostr.nsite.lol"

# Relays your deploy publishes to (+ your local strfry), and Blossom fallbacks.
NOSTR_RELAYS="wss://relay.nsite.lol,wss://relay.primal.net,wss://relay.nosto.re,wss://relay.ditto.pub"
BLOSSOM_SERVERS="https://blossom.primal.net,https://blossom.ditto.pub,https://cdn.sovbit.host"

GATEWAY_PORT="3000"
NGINX_SITE="/etc/nginx/sites-enabled/nsite.bchnostr"
CERT_EMAIL="bchreplyguy@bchnostr.com"   # used by certbot for expiry notices
# ──────────────────────────────────────────────────────────────────────────

echo "==> [1/5] Ensuring Docker is available"
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
fi

echo "==> [2/5] (Re)starting the nsite gateway container on 127.0.0.1:${GATEWAY_PORT}"
docker rm -f nsite >/dev/null 2>&1 || true
docker pull ghcr.io/hzrd149/nsite-gateway:master
docker run -d --name nsite --restart unless-stopped \
  -p "127.0.0.1:${GATEWAY_PORT}:3000" \
  -e NOSTR_RELAYS="${NOSTR_RELAYS}" \
  -e BLOSSOM_SERVERS="${BLOSSOM_SERVERS}" \
  -e RLEAY_SYNC_INTERVAL=live \
  -e MAX_FILE_SIZE="32 MB" \
  ghcr.io/hzrd149/nsite-gateway:master

echo "    waiting for the gateway to come up..."
sleep 6

echo "==> [3/5] Verifying the gateway serves the site locally"
if curl -fsS -o /dev/null -H "Host: ${NSITE_LABEL}" "http://127.0.0.1:${GATEWAY_PORT}/"; then
  echo "    OK: gateway returned the site."
else
  echo "    WARNING: local check failed. Showing container logs:"
  docker logs --tail 30 nsite || true
  echo "    (Continuing anyway — it may just need a few more seconds to sync.)"
fi

echo "==> [4/5] Writing nginx site (HTTP). certbot will add HTTPS next."
# NOTE: the critical line is 'proxy_set_header Host ${NSITE_LABEL}'.
# It makes the gateway resolve OUR named site regardless of the public domain.
cat > "${NGINX_SITE}" <<NGINX
server {
    listen 80;
    server_name ${DOMAIN};

    location / {
        proxy_pass http://127.0.0.1:${GATEWAY_PORT};
        proxy_set_header Host ${NSITE_LABEL};
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }
}
NGINX

nginx -t
systemctl reload nginx

echo "==> [5/5] Obtaining / renewing the HTTPS certificate"
# --redirect forces HTTP->HTTPS. certbot rewrites the file to add the 443
# block; because the proxy settings live inside 'location /', certbot copies
# them into the HTTPS block too — so the Host line is preserved.
certbot --nginx -d "${DOMAIN}" --non-interactive --agree-tos -m "${CERT_EMAIL}" --redirect

# Belt-and-suspenders: guarantee the Host line exists in EVERY location block,
# in case a certbot version split the config without copying proxy headers.
if ! grep -q "proxy_set_header Host ${NSITE_LABEL}" "${NGINX_SITE}"; then
  echo "    certbot dropped the Host header; re-inserting it into all location blocks."
  sed -i "s#proxy_pass http://127.0.0.1:${GATEWAY_PORT};#proxy_pass http://127.0.0.1:${GATEWAY_PORT};\n        proxy_set_header Host ${NSITE_LABEL};#g" "${NGINX_SITE}"
  nginx -t && systemctl reload nginx
fi

echo ""
echo "============================================================"
echo " Done.  Your nsite is live at:  https://${DOMAIN}"
echo ""
echo " To update the site later: just redeploy from Shakespeare."
echo " The gateway auto-serves your latest published manifest."
echo "============================================================"
