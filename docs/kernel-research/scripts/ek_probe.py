import pefile, re
p = pefile.PE(r"F:\MoreLoginPlus\2.76.0.0\resources\assets\window\envkit\env-kit.exe", fast_load=True)
data = bytes(p.__data__)
print("size", len(data))
for kw in ["fingerprint","canvas","webgl","webrtc","client_rects","speech_voise","audio_context","port_scan_protection","RealFpItems","advanced_setting","ciphers","exe_args","hostname","mac_address","browser_launch","launch_args","gopclntab","runtime.main"]:
    print(kw, data.count(kw.encode()))
# find go pclntab magic
for magic in [b"\xf1\xff\xff\xff", b"\xfb\xff\xff\xff", b"\xf0\xff\xff\xff"]:
    print("magic", magic.hex(), data.count(magic))
# search for 'main.' symbols in pclntab
m = re.findall(rb"[A-Za-z0-9_./-]+\.[A-Za-z0-9_()*-]{4,}", data)
print("sample funcnames", [x.decode(errors="ignore") for x in m[:20]])
