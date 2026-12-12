#!/usr/bin/env python3
"""Validate the existing fresh-bootstrap password policy without logging input."""
import os
import re
import stat
import sys

def read_password(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or stat.S_IMODE(info.st_mode) != 0o600 or info.st_nlink != 1:
            raise ValueError('Administrator password file must be a regular, non-linked mode-0600 file.')
        raw = os.read(fd, 4097)
        if len(raw) > 4096: raise ValueError('Administrator password input is too large.')
    finally: os.close(fd)
    value = re.sub(r'\r?\n$', '', raw.decode('utf-8'))
    if not value or any(c in value for c in '\r\n\0'): raise ValueError('Password must contain one nonempty line.')
    return value

def validate_existing(path):
    # This is input for a normal login acceptance, never a password write/reset.
    # Older valid passwords are not rejected by today's new-password policy.
    read_password(path)

def validate(path, minimum):
    value = read_password(path)
    # JavaScript password.length counts UTF-16 code units, and \w/\d are ASCII.
    whitespace = '\t\v\f\r\n \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'
    special = any(not re.match(r'[A-Za-z0-9_]', c) and c not in whitespace for c in value)
    if len(value.encode('utf-16-le'))//2 < minimum or not all(re.search(p,value) for p in [r'[A-Z]',r'[a-z]',r'[0-9]']) or not special:
        raise ValueError('Password must meet the configured minimum length and include uppercase, lowercase, a number and a special character.')

if __name__ == '__main__':
    try:
        if len(sys.argv)==3 and sys.argv[2]=='--existing': validate_existing(sys.argv[1])
        else: validate(sys.argv[1],int(sys.argv[2]))
    except (ValueError,OSError,UnicodeError) as error: raise SystemExit(str(error))
