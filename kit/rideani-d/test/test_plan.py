# 0.1.32: the chunk plan (anifetch.plan_chunks): from the playlist's EXTINF alone, segments grouped to about CHUNK_MS.
# Run: python3 -I test/test_plan.py [playlist.m3u8]   (default: the real test playlist when it is there, else synthetic)
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import anifetch as A

def check(plist, label):
    plan = A.plan_chunks(plist)
    segs = plist['segments']
    assert plan, label
    assert plan[0]['seg_start'] == 0 and plan[0]['p_start'] == 0, label
    assert plan[-1]['seg_end'] == len(segs), label
    t = 0
    for i, p in enumerate(plan):
        assert p['n'] == i, label
        assert p['p_start'] == t, (label, i)
        if i:
            assert p['seg_start'] == plan[i - 1]['seg_end'], label
        assert p['seg_end'] > p['seg_start'], label
        span = sum(round(s * 1000) for _, s in segs[p['seg_start']:p['seg_end']])
        assert span == p['p_dur'], (label, i, span, p['p_dur'])
        if i < len(plan) - 1:
            assert p['p_dur'] >= A.CHUNK_MS, (label, i, p['p_dur'])
        t += p['p_dur']
    print(label, 'chunks', len(plan), 'total ms', t, 'first/last dur', plan[0]['p_dur'], plan[-1]['p_dur'])

if len(sys.argv) > 1:
    import re
    with open(sys.argv[1], encoding='utf-8') as f:
        durs = [float(x) for x in re.findall(r'#EXTINF:([\d.]+)', f.read())]   # (local test playlist: relative URLs)
    check({'segments': [('s%d.ts' % k, d) for k, d in enumerate(durs)], 'duration_ms': 0, 'init': None}, 'playlist')
else:
    segs = [('s%d.ts' % k, 2.0 + (k % 3) * 0.37) for k in range(40)]
    check({'segments': segs, 'duration_ms': 0, 'init': None}, 'synthetic')
print('test_plan.py: OK')
