#!/usr/bin/env bash
# Certificates between the API, the collector and the credential vault
# (ADR-0018). Usage: scripts/vault-certs.sh DIR [renew]
# Creates the private CA once and one certificate per party, valid for a year.
# "renew" issues new certificates from the same CA; old ones stay valid until
# they expire, so containers can be recreated one after another.
# vault-ca/ca.key signs them. No container ever mounts it; move that directory
# to offline storage when you are done and bring it back to renew.
set -euo pipefail
dir="${1:?directory}"; mode="${2:-ensure}"
ca="$dir/vault-ca"
umask 077
mkdir -p "$ca"; chmod 700 "$ca"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT

if [[ ! -s "$dir/vault_ca.pem" ]]; then
  openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$ca/ca.key" 2>/dev/null
  openssl req -x509 -new -key "$ca/ca.key" -sha256 -days 3650 -subj "/CN=Invenio DCIM vault CA" \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:0" -addext "keyUsage=critical,keyCertSign" -out "$dir/vault_ca.pem"
  echo "created vault_ca.pem"
fi

issue() { # name, subjectAltName, extendedKeyUsage
  local name="$1"
  if [[ "$mode" != renew && -s "$dir/$name.pem" && -s "$dir/$name.key" ]]; then echo "keep    $name.pem"; return; fi
  [[ -s "$ca/ca.key" ]] || { echo "vault-ca/ca.key is needed to issue certificates" >&2; exit 1; }
  openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$tmp/$name.key" 2>/dev/null
  openssl req -new -key "$tmp/$name.key" -subj "/CN=$name" -out "$tmp/$name.csr"
  printf 'subjectAltName=%s\nextendedKeyUsage=%s\nkeyUsage=critical,digitalSignature\nbasicConstraints=critical,CA:FALSE\n' "$2" "$3" >"$tmp/$name.ext"
  openssl x509 -req -in "$tmp/$name.csr" -CA "$dir/vault_ca.pem" -CAkey "$ca/ca.key" -set_serial "0x$(openssl rand -hex 16)" \
    -days 365 -sha256 -extfile "$tmp/$name.ext" -out "$tmp/$name.pem" 2>/dev/null
  # Written in place: a running container keeps its bind mount.
  cat "$tmp/$name.key" >"$dir/$name.key"; cat "$tmp/$name.pem" >"$dir/$name.pem"
  echo "issued  $name.pem"
}
issue vault_server DNS:vault serverAuth
issue vault_api_client URI:spiffe://invenio-dcim/api clientAuth
issue vault_collector_client URI:spiffe://invenio-dcim/collector clientAuth
chmod 644 "$dir"/vault_ca.pem "$dir"/vault_{server,api_client,collector_client}.{pem,key}
