#!/bin/bash
# Set the system hostname (used by the /setup web page).
# Installed root-owned to /usr/local/sbin/saw-set-hostname by install-pizero2w.sh, and
# allowed via /etc/sudoers.d/stuffedanimalwar so the web app can run it without a password.
# Part of StuffedAnimalWar by Jaemzware LLC

set -e

NEW_HOSTNAME="$1"

if [[ ! "$NEW_HOSTNAME" =~ ^[a-zA-Z0-9-]{1,63}$ ]]; then
    echo "Invalid hostname: '$NEW_HOSTNAME'" >&2
    exit 1
fi

echo "$NEW_HOSTNAME" > /etc/hostname

if grep -q '^127\.0\.1\.1' /etc/hosts; then
    sed -i "s/^127\.0\.1\.1.*/127.0.1.1\t$NEW_HOSTNAME/" /etc/hosts
else
    printf '127.0.1.1\t%s\n' "$NEW_HOSTNAME" >> /etc/hosts
fi

hostnamectl set-hostname "$NEW_HOSTNAME"

echo "Hostname set to $NEW_HOSTNAME"
