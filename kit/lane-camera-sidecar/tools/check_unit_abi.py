#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Fails if a build will not run on the iDrive 7 head unit.

The unit has glibc 2.27 and libstdc++ 6.0.24 (GLIBCXX_3.4.24, CXXABI_1.3.11)
and no /lib64: the loader is /lib/ld-linux-x86-64.so.2.

    check_unit_abi.py [--shared] BINARY   (--shared: a shared object, no interpreter check)
"""
import re
import subprocess
import sys

INTERP = '/lib/ld-linux-x86-64.so.2'
MAX = {'GLIBC': (2, 27), 'GLIBCXX': (3, 4, 24), 'CXXABI': (1, 3, 11)}
VER = re.compile(r'(GLIBC|GLIBCXX|CXXABI)_([0-9.]+)')


def readelf(*args):
    return subprocess.run(['readelf', *args], check=True,
                          stdout=subprocess.PIPE, universal_newlines=True).stdout


def main():
    args = sys.argv[1:]
    shared = '--shared' in args   # a shared object (a Node addon): no program interpreter to check
    args = [x for x in args if x != '--shared']
    if len(args) != 1:
        sys.exit(__doc__)
    path = args[0]
    bad = []

    if not shared:
        interp = re.search(r'Requesting program interpreter: (\S+?)\]',
                           readelf('-l', '-W', path))
        if not interp or interp.group(1) != INTERP:
            bad.append(f'interpreter is {interp.group(1) if interp else "none"}, want {INTERP}')

    newest = {}
    for line in readelf('--dyn-syms', '-W', path).splitlines():
        for family, ver in VER.findall(line):
            v = tuple(int(x) for x in ver.rstrip('.').split('.'))
            if family not in newest or v > newest[family]:
                newest[family] = v
    for family, v in sorted(newest.items()):
        if v > MAX[family]:
            bad.append(f'needs {family} {".".join(map(str, v))}, unit has '
                       f'{".".join(map(str, MAX[family]))}')

    if bad:
        for b in bad:
            print(f'FAIL: {b}', file=sys.stderr)
        sys.exit(1)
    print(f'OK: {path} runs on the unit (interpreter, GLIBC, GLIBCXX, CXXABI)')


if __name__ == '__main__':
    main()
