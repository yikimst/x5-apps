# scale_chunk (anifetch.py) with a stand-in scaler: the replacement, the record count, and a failing scaler's files kept.
# The real rideani-aniscaler (MSDK) runs only on the car; this checks the fetcher's side of the contract.
import os, struct, subprocess, sys, tempfile
here = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(here))
import anifetch

FAKE = r'''
import os, struct, sys
ins = sys.argv[1:]
if os.environ.get("FAKE_FAIL"):
    sys.stderr.write("fake failure\n"); sys.exit(3)
vin, iin, vout, iout = ins[:4]
with open(iin, "rb") as f:
    head = f.read(32); data = f.read()
n = struct.unpack_from("<I", head, 16)[0]
keep = n // 2
recs = data[:keep * 17]
hdr = bytearray(head); struct.pack_into("<I", hdr, 16, keep)
with open(vout, "wb") as f: f.write(b"SCALED" + open(vin, "rb").read())
with open(iout, "wb") as f: f.write(bytes(hdr) + recs)
'''

def write_chunk(d, n):
    vpath = os.path.join(d, "000001.h264"); ipath = os.path.join(d, "000001.idx")
    with open(vpath, "wb") as f: f.write(b"ORIGINAL-PICTURE")
    head = bytearray(32); head[0:4] = b"MGYI"
    struct.pack_into("<HHHHH", head, 4, 4, 1024, 576, 30, 1)
    struct.pack_into("<I", head, 16, n); struct.pack_into("<I", head, 20, 0)
    with open(ipath, "wb") as f:
        f.write(bytes(head))
        for i in range(n):
            f.write(anifetch.REC.pack(i * 40, i * 100, 100, 1 if i % 30 == 0 else 0))
    return vpath, ipath

def main():
    ok = 0
    with tempfile.TemporaryDirectory() as d:
        fake = os.path.join(d, "fake_scaler.py")
        with open(fake, "w") as f: f.write(FAKE)
        # the fetcher runs the scaler as a binary: a wrapper script with the interpreter in its first line
        sc = os.path.join(d, "scaler"); 
        with open(sc, "w") as f: f.write("#!%s\n%s" % (sys.executable, "import runpy,sys\nsys.argv=[sys.argv[0]]+sys.argv[1:]\nrunpy.run_path(%r, run_name='__main__')\n" % fake))
        os.chmod(sc, 0o755)

        # 1. success: picture and index replaced, record count returned
        vp, ip = write_chunk(d, 60)
        n = anifetch.scale_chunk(sc, vp, ip)
        assert n == 30, n
        assert open(vp, "rb").read().startswith(b"SCALED"), "picture not replaced"
        with open(ip, "rb") as f: h = f.read(32)
        assert struct.unpack_from("<I", h, 16)[0] == 30 and h[0:4] == b"MGYI"
        assert os.path.getsize(ip) == 32 + 30 * 17, os.path.getsize(ip)
        assert not os.path.exists(vp + ".s") and not os.path.exists(ip + ".s")
        ok += 1; print("ok 1 - scaled chunk replaces picture and index, count 60 -> 30")

        # 2. failing scaler: RuntimeError, originals untouched
        vp, ip = write_chunk(d, 10)
        before = (open(vp, "rb").read(), open(ip, "rb").read())
        os.environ["FAKE_FAIL"] = "1"
        try:
            anifetch.scale_chunk(sc, vp, ip)
            raise AssertionError("no error from a failing scaler")
        except RuntimeError as e:
            assert "fake failure" in str(e), e
        finally:
            del os.environ["FAKE_FAIL"]
        assert (open(vp, "rb").read(), open(ip, "rb").read()) == before, "original changed on failure"
        ok += 1; print("ok 2 - failing scaler: error raised, original files unchanged")

        # 3. missing scaler binary: an OS error, not silent
        vp, ip = write_chunk(d, 4)
        try:
            anifetch.scale_chunk(os.path.join(d, "missing"), vp, ip)
            raise AssertionError("missing scaler accepted")
        except OSError:
            pass
        ok += 1; print("ok 3 - missing scaler binary raises")
    print("all %d scale_chunk tests passed" % ok)

if __name__ == "__main__":
    main()
