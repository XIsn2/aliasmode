import pefile, re, struct, json, sys
p = pefile.PE(r"F:\MoreLoginPlus\2.76.0.0\resources\assets\window\envkit\env-kit.exe", fast_load=True)
data = bytes(p.__data__)
i=data.find(b"\xf1\xff\xff\xff", 0)
while not (data[i+4:i+6]==b"\x00\x00" and data[i+6]==1 and data[i+7]==8):
    i=data.find(b"\xf1\xff\xff\xff", i+1)
nfunc=struct.unpack_from("<Q",data,i+8)[0]
textStart=struct.unpack_from("<Q",data,i+24)[0]
funcnameOffset=struct.unpack_from("<Q",data,i+32)[0]
pclnOffset=struct.unpack_from("<Q",data,i+64)[0]
ftab=i+pclnOffset
funcs=[]
for k in range(nfunc):
    entryoff,funcoff=struct.unpack_from("<II",data,ftab+k*8)
    fpos=ftab+funcoff
    nameoff=struct.unpack_from("<i",data,fpos+4)[0]
    npos=i+funcnameOffset+nameoff
    end=data.find(b"\x00",npos)
    nm=data[npos:end].decode(errors="ignore")
    funcs.append((nm,entryoff))
json.dump(funcs, open(r"C:\Users\ZhiHao\AppData\Local\Temp\ek_funcs.json","w"), ensure_ascii=False)
print("saved", len(funcs))
kw=re.compile(r"browsermanager|OpenBrowser|openBrowser|BuildArgs|buildArgs|AdvancedSetting|advancedSetting|Fingerprint|ExecBrowser|execBrowser|Launch|launch|Profile|profile", re.I)
names=[(nm,eo) for nm,eo in funcs if nm.startswith("env-kit/") and kw.search(nm)]
print("matches", len(names))
for nm,eo in names:
    if any(x in nm for x in ["browsermanager","OpenBrowser","openBrowser","Advanced","Fingerprint","Args","Exec","Launch","Profile"]) and not nm.endswith(("Reset","String","ProtoMessage","ProtoReflect","Descriptor")) and ".Get" not in nm:
        print(hex(eo), nm)
