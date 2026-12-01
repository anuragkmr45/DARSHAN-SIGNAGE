#!/usr/bin/env bash
# Sourced by the installer after verified role preparation, before old CMS stop.
bootstrap="$release_root/backend/bootstrap-secrets/admin-password"
minimum="$(sed -n 's/^PASSWORD_MIN_LENGTH=//p' "$release_root/backend/.env.production")"
[[ "$minimum" =~ ^[0-9]+$ ]] || { echo 'Missing bootstrap password policy.' >&2; exit 1; }
validate_password() { python3 "$package_root/validate-admin-input.py" "$1" "$minimum"; }
if [[ -n "$password_file" ]]; then
  validate_password "$password_file"
  if [[ -f "$state/inputs-validated" && -f "$bootstrap" ]] && ! cmp -s "$password_file" "$bootstrap"; then
    echo 'A different bootstrap password is already retained; use that original password for this installation.' >&2
    exit 1
  fi
fi
if [[ ! -f "$state/inputs-validated" || ! -f "$bootstrap" && -n "$password_file" ]]; then
  if [[ -n "$password_file" ]]; then
    install -m 0600 "$password_file" "$bootstrap"
  elif [[ -f "$bootstrap" ]]; then
    validate_password "$bootstrap"
  else
    [[ -t 0 ]] || { echo 'Use a visible terminal or --admin-password-file for initial CMS credentials.' >&2; exit 1; }
    while true; do
      read -r -s -p 'Initial CMS administrator password: ' password
      printf '\n'
      read -r -s -p 'Repeat initial CMS administrator password: ' confirmation
      printf '\n'
      if [[ "$password" != "$confirmation" ]]; then unset password confirmation; echo 'Passwords differ; try again.'; continue; fi
      temporary="$(mktemp "$state/admin-input.XXXXXX")"
      printf '%s' "$password" > "$temporary"
      unset password confirmation
      if validate_password "$temporary"; then install -m 0600 "$temporary" "$bootstrap"; rm -f "$temporary"; break; fi
      rm -f "$temporary"
      echo 'Try again with a password meeting the policy.'
    done
  fi
  validate_password "$bootstrap"
  touch "$state/inputs-validated"
fi
