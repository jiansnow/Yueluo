"""Set the Finder icon coordinates for files inside our generated DMG to the source values (0,0).
DiscRecording assigns (-1,-1) by default, producing nonempty FinderInfo on signed executables."""
import mmap, struct, os
with open('hfs.dmg','r+b') as f:
    a=mmap.mmap(f.fileno(),0)
    def u32(p):return struct.unpack_from('>I',a,p)[0]
    def u16(p):return struct.unpack_from('>H',a,p)[0]
    assert a[1024:1026]==b'PM' and a[1072:1081]==b'Apple_HFS'
    vol=u32(1024+8)*512
    s=vol+1024
    assert a[s:s+4]==b'H+\x00\x04'
    cat=s+112+2*80
    assert u32(cat+12)==u32(cat+20)
    start=vol+u32(cat+16)*u32(s+40)
    nodeSize=u16(start+32)
    idx=u32(start+24)
    count=0
    while idx:
        node=start+idx*nodeSize
        assert a[node+8]==255
        for i in range(u16(node+10)):
            key=node+u16(node+nodeSize-2*i-2)
            val=key+2+u16(key)
            if u16(val) not in [1,2]:continue
            finfo=val+48
            if a[finfo:finfo+32]==bytes(10)+bytes.fromhex('ffffffff')+bytes(18):
                a[finfo+10:finfo+14]=bytes(4)
                count+=1
        idx=u32(node)
    print('Finder positions set',count)
    a.flush()
    a.close()
