#!/usr/bin/env python3
"""Normalize generated extra_hosts before signing; literal IPs need no DNS entry."""
import ipaddress
import json
from pathlib import Path
import re
import sys

def normalize(text, environment):
    lines = text.splitlines(keepends=True)
    output = []
    index = 0
    while index < len(lines):
        header = re.fullmatch(r'(\s*)extra_hosts:\s*\n?', lines[index])
        if not header:
            output.append(lines[index]); index += 1; continue
        indent = header.group(1)
        index += 1
        entries = {}
        while index < len(lines):
            match = re.fullmatch(re.escape(indent) + r'  - (".*")\s*\n?', lines[index])
            if not match: break
            entry = json.loads(match.group(1))
            def replace(match):
                key = match.group(1)
                if key not in environment: raise ValueError('Missing host mapping input: ' + key)
                return environment[key]
            entry = re.sub(r'\$\{([A-Z0-9_]+)\}', replace, entry)
            host, address = entry.split(':', 1)
            ipaddress.ip_address(address)
            try:
                ipaddress.ip_address(host)
            except ValueError:
                if not re.fullmatch(r'[A-Za-z0-9._-]+', host): raise ValueError('Invalid generated host name')
                host = host.lower()
                if host in entries and entries[host] != address: raise ValueError('Conflicting generated host mapping: ' + host)
                entries[host] = address
            index += 1
        if entries:
            output.append(indent + 'extra_hosts:\n')
            output.extend(indent + '  - ' + json.dumps(host + ':' + address) + '\n' for host, address in entries.items())
        else:
            output.append(indent + 'extra_hosts: []\n')
    return ''.join(output)

if __name__ == '__main__':
    role = Path(sys.argv[1])
    environment = {}
    for line in (role / '.env.production').read_text().splitlines():
        if '=' in line and not line.lstrip().startswith('#'):
            key, value = line.split('=', 1)
            environment[key] = value.strip().strip('"').strip("'")
    for file in role.glob('docker-compose*.yml'):
        file.write_text(normalize(file.read_text(), environment))
