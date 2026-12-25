import pefile, json, struct, sys, re
from capstone import *
p = pefile.PE(r"F:\MoreLoginPlus\2.76.0.0\resources\assets\window\envkit\env-kit.exe", fast_load=True)
data = bytes(p.__data__)
# map RVA to file offset using sections
secs=[]
for s in p.sections:
    secs.append((s.VirtualAddress, s.Misc_VirtualSize, s.PointerToRawData, s.SizeOfRawData, s.Name.decode(errors="ignore").strip("\x00")))
def rva2off(rva):
    for va,vsz,raw,rsz,nm in secs:
        if va <= rva < va+max(vsz,rsz):
            return raw + (rva-va)
    return None
funcs=json.load(open(r"C:\Users\ZhiHao\AppData\Local\Temp\ek_funcs.json"))
funcs_sorted=sorted(funcs, key=lambda x:x[1])
# base image 0x140000000; entryoff is RVA from textStart? Go pclntab entryoff is offset from textStart (0x1540)
TEXT_START=0x1540
def find_func(name):
    for i,(nm,eo) in enumerate(funcs_sorted):
        if nm==name:
            end = funcs_sorted[i+1][1] if i+1<len(funcs_sorted) else eo+0x2000
            return eo, end
    return None
md=Cs(CS_ARCH_X86, CS_MODE_64); md.detail=False
def dis(name, maxlen=0x8000):
    r=find_func(name)
    if not r: print("not found",name); return
    eo,end=r
    size=min(end-eo, maxlen)
    start_va=0x140000000+TEXT_START+eo
    off=rva2off(TEXT_START+eo)
    print(f"=== {name} entryoff={hex(eo)} size={size} va={hex(start_va)} ===")
    code=data[off:off+size]
    out=[]
    for ins in md.disasm(code, start_va):
        out.append(f"{ins.address:x}: {ins.mnemonic} {ins.op_str}")
    return out
if __name__=="__main__":
    name=sys.argv[1]; maxlen=int(sys.argv[2],0) if len(sys.argv)>2 else 0x8000
    out=dis(name,maxlen)
    if out:
        # filter calls to interesting functions & string refs
        print("\n".join(out[:200]))

