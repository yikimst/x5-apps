"""0.1.95: seeks pick the chunk from the index (cumulative times), the same way in the fetcher and in the daemon.
Simulates a video whose chunks are cut out of order (a forward seek), with real lengths that differ from EXTINF,
and checks: the index is one contiguous timeline, the total is the sum, every seek lands in the chunk whose
[start, end) holds it, and anid.js's chunkAt agrees."""
import json, os, random, subprocess, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..'))
import anifetch  # noqa: E402


def make_plist(rng, n_seg):
    # EXTINF runs a few percent off the real lengths; segment lengths vary
    return {'init': None, 'duration_ms': 0,
            'segments': [('https://cdn.example/%d.ts' % i, round(rng.uniform(3.0, 9.0), 3)) for i in range(n_seg)]}


def index_of(plist):
    plan = anifetch.plan_chunks(plist)
    chunks = [{'n': p['n'], 'start_ms': p['p_start'], 'end_ms': p['p_start'] + p['p_dur'], 'dur_ms': p['p_dur'],
               'done': False} for p in plan]
    return plan, chunks


def check_timeline(chunks):
    t = 0
    for e in chunks:
        assert e['start_ms'] == t, ('gap or overlap', e['n'], e['start_ms'], t)
        assert e['end_ms'] == e['start_ms'] + e['dur_ms']
        t = e['end_ms']
    return t


def main():
    rng = random.Random(95)
    checks = 0
    for trial in range(20):
        plist = make_plist(rng, rng.randint(40, 160))
        plan, chunks = index_of(plist)
        n = len(chunks)
        order = list(range(n))
        rng.shuffle(order)
        # cut in a shuffled order (forward seeks leave holes); each cut has its measured length
        for step, i in enumerate(order[: max(1, n * 2 // 3)]):
            chunks[i]['done'] = True
            chunks[i]['dur_ms'] = round(plan[i]['p_dur'] * rng.uniform(0.94, 1.06))
            anifetch.cumulate(chunks)
            total = check_timeline(chunks)
            assert total == sum(e['dur_ms'] for e in chunks)
            # every seek picks the chunk whose span holds it
            for _ in range(15):
                ms = rng.randint(0, max(0, total - 1))
                t = anifetch.chunk_index_at(chunks, ms)
                assert chunks[t]['start_ms'] <= ms and (ms < chunks[t]['end_ms'] or t == n - 1), (t, ms)
                checks += 1
        # daemon side: anid.js's chunkAt on the same table must pick the same chunks
        probes = [rng.randint(0, max(0, total - 1)) for _ in range(200)]
        with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False) as f:
            json.dump({'chunks': chunks, 'probes': probes}, f)
            path = f.name
        out = subprocess.run(['node', '-e', (
            "const a=require('./anid.js');const d=require(%r);"
            "const j=JSON.parse(require('fs').readFileSync(%r,'utf8'));"
            "process.stdout.write(JSON.stringify(j.probes.map(m=>{const k=a.chunkAt(j.chunks,m);return k?k.i:-1;})));"
        ) % ('./anid.js', path)], capture_output=True, text=True, cwd=HERE + '/..')
        os.unlink(path)
        assert out.returncode == 0, out.stderr
        daemon = json.loads(out.stdout)
        fetcher = [anifetch.chunk_index_at(chunks, m) for m in probes]
        assert daemon == fetcher, 'daemon and fetcher disagree on a seek'
        checks += len(probes)
    print('test_index_seek: ALL PASS (%d checks)' % checks)


if __name__ == '__main__':
    main()
