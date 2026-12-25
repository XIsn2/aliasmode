import pefile, re, struct
p = pefile.PE(r"F:\MoreLoginPlus\2.76.0.0\resources\assets\window\envkit\env-kit.exe", fast_load=True)
data = bytes(p.__data__)
# Go 1.20 pclntab magic is 0xFFFFFFF1 little endian; header: magic(4), pad(2), minLC(1), ptrSize(1), nfunc(8), nfiles(8), textStart(8), funcnameOffset(8), cuOffset(8), filetabOffset(8), pctabOffset(8), pclnOffset(8)
idx=0
while True:
    i=data.find(b"\xf1\xff\xff\xff", idx)
    if i<0: break
    # check plausibility: bytes 4-7: 0,0,minLC(1),ptrSize(8)
    if data[i+4:i+6]==b"\x00\x00" and data[i+6]==1 and data[i+7]==8:
        nfunc=struct.unpack_from("<Q",data,i+8)[0]
        if 1000 < nfunc < 200000:
            print("pclntab candidate at",hex(i),"nfunc",nfunc)
            textStart=struct.unpack_from("<Q",data,i+24)[0]
            print("textStart",hex(textStart))
            # header size: for Go1.18-1.20: 8 bytes fields: magic, pad/minLC/ptrSize, nfunc, nfiles, textStart, funcnameOffset, cuOffset, filetabOffset, pctabOffset, pclnOffset = 72 bytes
            funcnameOffset=struct.unpack_from("<Q",data,i+32)[0]
            pclnOffset=struct.unpack_from("<Q",data,i+64)[0]
            print("funcnameOffset",hex(funcnameOffset),"pclnOffset",hex(pclnOffset))
            ftab=i+pclnOffset
            # functab: nfunc entries of (entryoff uint32, funcoff uint32)
            funcs=[]
            for k in range(nfunc):
                entryoff,funcoff=struct.unpack_from("<II",data,ftab+k*8)
                funcs.append((entryoff,funcoff))
            print("first funcs", funcs[:3])
            # func data at ftab+funcoff: for go1.18+: entryOff uint32? Actually _func struct: entryOff uint32, nameOff int32, args int32, deferreturn uint32, pcsp uint32, pcfile uint32, pcln uint32, npcdata uint32, cuOffset uint32, startLine int32, funcID uint8...
            names=[]
            for entryoff,funcoff in funcs:
                fpos=ftab+funcoff
                nameoff=struct.unpack_from("<i",data,fpos+4)[0]
                npos=i+funcnameOffset+nameoff
                end=data.find(b"\x00",npos)
                nm=data[npos:end].decode(errors="ignore")
                names.append((nm,entryoff))
            print("total names",len(names))
            for nm,eo in names:
                if nm.startswith("main.") or "fingerprint" in nm.lower() or "advanced" in nm.lower() or "launch" in nm.lower():
                    print(hex(eo), nm)
            break
    idx=i+1
