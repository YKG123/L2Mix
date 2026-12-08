# Annotated disassembly of an RKO module range: python3 dis.py L2.RKO 0x244 0x300
import sys, subprocess, re, os, tempfile
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from rko import parse
def dis(mod, start, end):
    m = parse(mod); ann = {}
    for n, k, o in m['imps']: ann.setdefault(o, []).append(f"{n}.{'seg' if k == 0x60 else 'off'}")
    for o, k in m['locs']: ann.setdefault(o, []).append(['DSEG', 'dofs', 'CSEG'][k] if k < 3 else f'k{k}')
    for n, (seg, off) in m['exps'].items():
        if seg: ann.setdefault(('label', off), []).append(n)
    f = tempfile.NamedTemporaryFile(delete=False, suffix='.bin'); f.write(m['code']); f.close()
    out = subprocess.run(['objdump', '-D', '-b', 'binary', '-m', 'i8086', '-M', 'intel', f'--start-address={start}', f'--stop-address={end}', f.name], capture_output=True, text=True).stdout
    os.unlink(f.name)
    res = []
    for line in out.splitlines():
        mm = re.match(r'\s+([0-9a-f]+):\s+((?:[0-9a-f]{2} )+)\s*(.*)', line)
        if not mm: continue
        a = int(mm.group(1), 16); nb = len(mm.group(2).split())
        lab = ann.get(('label', a))
        if lab: res.append(f'\n{lab[0]}:')
        notes = [x for i in range(a, a + nb) for x in ann.get(i, [])]
        res.append(f'{a:5x}: {mm.group(3):40s} {" ; " + ",".join(notes) if notes else ""}')
    return '\n'.join(res)
if __name__ == '__main__':
    print(dis(sys.argv[1], int(sys.argv[2], 16), int(sys.argv[3], 16)))
