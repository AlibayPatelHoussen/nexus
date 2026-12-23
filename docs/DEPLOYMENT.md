# Nexus — Deployment

No secret to give to GitHub: the server fetches `main` itself (see « Production Deployment » in the README).

## First Manual Deploy

SSH into your server and run:
```bash
cd ~ && git clone https://github.com/AlibayPatelHoussen/nexus.git /opt/nexus
cd /opt/nexus && bash scripts/setup-server.sh
```

Then, once, `sudo bash scripts/auto-deploy.sh install`: every change of `main` is deployed as soon as its CI is
green. A version that does not start is replaced by the one before it.

## Cloudflare Tunnel

Add this route in your tunnel config:
```
nexus.houssen-serveur.com → localhost:3001
```

The backend serves both the API (`/api/*`) and the built frontend (`/`).

## Sudoers (for service control)

```bash
sed "s/NEXUS_USER/$(whoami)/g" /opt/nexus/config/sudoers-nexus | sudo tee /etc/sudoers.d/nexus > /dev/null
sudo chmod 440 /etc/sudoers.d/nexus
sudo visudo -c  # verify no syntax errors
```

## Verify Everything Works

```bash
# Check backend is running
pm2 status

# Check logs
pm2 logs nexus-backend

# Test API
curl https://nexus.houssen-serveur.com/api/health
```
