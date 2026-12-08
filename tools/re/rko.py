# Parser for Lemmings 2 .RKO relocatable modules (research helper).
import struct, os
ROOT = os.environ.get('L2DIR', os.path.join(os.path.dirname(__file__), '../../../Lemm2')) + '/'
def parse(name):
    d = open(ROOT + name, 'rb').read()
    nsym, nexp, dsz, nx, csz, nimp, nloc = struct.unpack_from('<HHIHHHH', d, 0)
    p = 0x10; names = []
    for i in range(nsym):
        n = d[p]; names.append(d[p+1:p+n].decode('latin1')); p += 1 + n
    pre = d[p:p+4]; p += 4
    exps = {}
    for i in range(nexp - 1):
        s, seg, off = struct.unpack_from('<BBH', d, p); p += 4; exps[names[s]] = (seg, off)
    data = d[p:p+dsz]; p += dsz
    drel = []
    for i in range(nx):
        k, off = struct.unpack_from('<BH', d, p); p += 3; drel.append((off, k))
    code = d[p:p+csz]; p += csz
    imps = []
    for i in range(nimp):
        s, k, off = struct.unpack_from('<BBH', d, p); p += 4; imps.append((names[s], k, off))
    locs = []
    for i in range(nloc):
        k, off = struct.unpack_from('<BH', d, p); p += 3; locs.append((off, k))
    assert p == len(d)
    return dict(name=names[0], names=names, pre=pre, exps=exps, data=data, drel=drel, code=code, imps=imps, locs=locs)
