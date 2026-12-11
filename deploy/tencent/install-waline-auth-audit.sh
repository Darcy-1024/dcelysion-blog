#!/usr/bin/env bash
set -euo pipefail

src=$(cd -- "$(dirname -- "$0")" && pwd)
site=$(readlink -e /etc/nginx/sites-enabled/dcelysion-comments-public)
http=/etc/nginx/conf.d/dc-waline-auth-audit.conf
rotate=/etc/logrotate.d/dc-waline-auth-audit
dir=/var/log/nginx/dc-waline-auth
rule='access_log /var/log/nginx/dc-waline-auth/audit.log dc_waline_auth if=$dc_waline_auth_route;'

[[ $EUID == 0 && $site == /etc/nginx/* ]]
grep -Eq '^[[:space:]]*server_name comments\.dcelysion\.cn;' "$site"
[[ $(grep -Ec '^[[:space:]]*access_log off;$' "$site") == 1 ]]
[[ ! -e $http && ! -e $rotate ]]

backup=$(mktemp -d /var/backups/dc-waline-auth.XXXXXXXX)
cp -p -- "$site" "$backup/site.conf"
trap 'cp -p -- "$backup/site.conf" "$site"; rm -f -- "$http" "$rotate"; nginx -t && systemctl reload nginx' ERR

install -d -o root -g adm -m 0750 "$dir"
if [[ ! -e $dir/audit.log ]]; then
    install -o www-data -g adm -m 0640 /dev/null "$dir/audit.log"
fi
install -m 0644 "$src/nginx-waline-auth-audit.conf" "$http"
install -m 0644 "$src/logrotate-waline-auth-audit.conf" "$rotate"
sed -E "s|^([[:space:]]*)access_log off;\$|\1$rule|" "$backup/site.conf" > "$site"
nginx -t
logrotate --debug /etc/logrotate.conf
systemctl reload nginx
systemctl is-active --quiet nginx
trap - ERR
printf 'Original site configuration: %s/site.conf\n' "$backup"
