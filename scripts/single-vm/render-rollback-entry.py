"""Explicit old-role lifecycle adapter; originals and their guards stay intact.

Only append a protected Compose restart override to each exact canonical Compose
prefix. This is not a PATH/BASH_ENV interception or a general script rewriter.
Caller authenticates original source, validates final rendered Compose services,
and stores rendered bytes/hash under the protected transaction before execution.
"""
from pathlib import Path
import re
import shlex

PREFIX='docker compose --env-file .env.production -f docker-compose.yml'
PATTERN=re.compile(re.escape(PREFIX)+r'(?: -f docker-compose\.live\.yml)?')

def render(source, role_root, override):
    role_root,override=Path(role_root),Path(override)
    if not role_root.is_absolute() or not override.is_absolute() or '..' in role_root.parts or '..' in override.parts:
        raise ValueError('FIXED_ABSOLUTE_ADAPTER_PATHS_REQUIRED')
    if not source.startswith('#!/usr/bin/env bash\n') or 'set -euo pipefail' not in source:
        raise ValueError('CANONICAL_OLD_ROLE_ENTRY_REQUIRED')
    count=len(PATTERN.findall(source))
    if not count or count!=len(re.findall(r'\bdocker\s+compose\b',source)):
        raise ValueError('UNKNOWN_OLD_COMPOSE_INVOCATION')
    result=PATTERN.sub(lambda match:match[0]+' -f '+shlex.quote(str(override)),source)
    cd='cd "$(dirname "$0")"'
    if source.count(cd)>1:raise ValueError('AMBIGUOUS_ROLE_DIRECTORY')
    if cd in source:result=result.replace(cd,'cd -- '+shlex.quote(str(role_root)))
    return result
