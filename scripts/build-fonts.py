from fontTools.ttLib import TTFont
from fontTools.merge import Merger
import uharfbuzz as hb, json, os, itertools
fams={'arimo':'arimo','david-libre':'david','tinos':'tinos','frank-ruhl-libre':'frank','heebo':'heebo'}
marks=[c for c in itertools.chain(range(0x5b0,0x5bd),[0x5bf,0x5c1,0x5c2,0x5c7])]
out={}
for f,k in fams.items():
  for w in (400,700):
    parts=[]
    for s in ('hebrew','latin'):
      t=TTFont(f'node_modules/@fontsource/{f}/files/{f}-{s}-{w}-normal.woff2'); t.flavor=None
      p=f'/tmp/{k}{w}{s}.ttf'; t.save(p); parts.append(p)
    blob=hb.Blob.from_file_path(parts[0]); face=hb.Face(blob); font=hb.Font(face); upm=face.upem
    cm=TTFont(parts[0]).getBestCmap(); tab={}
    for b in range(0x5d0,0x5eb):
      for m in marks:
        if b not in cm or m not in cm: continue
        buf=hb.Buffer(); buf.add_str(chr(b)+chr(m)); buf.direction='rtl'; buf.script='Hebr'
        hb.shape(font,buf,{'ccmp':False,'kern':False})
        x=0;pos={}
        for i,p in zip(buf.glyph_infos,buf.glyph_positions):
          pos[i.codepoint]=(x+p.x_offset,p.y_offset); x+=p.x_advance
        gb,gm=font.get_nominal_glyph(b),font.get_nominal_glyph(m)
        if gb in pos and gm in pos:
          tab[chr(b)+chr(m)]=[round((pos[gm][0]-pos[gb][0])*1000/upm),round(pos[gm][1]*1000/upm)]
    out[f'{k}-{w}']=tab
    clean=[]
    for p in parts:
      t=TTFont(p)
      for x in ('GPOS','GSUB','GDEF','DSIG','STAT','gasp','fpgm','prep','cvt ','hdmx','VDMX','LTSH','kern'):
        if x in t: del t[x]
      if hasattr(t['glyf'],'glyphs'):
        for g in t.getGlyphOrder(): t['glyf'][g].removeHinting()
      if t['head'].unitsPerEm!=1000:
        from fontTools.ttLib.scaleUpem import scale_upem; scale_upem(t,1000)
      t.save(p)
    m=Merger().merge(parts); m.save(f'site/fonts/{k}-{w}.ttf')
    c=m.getBestCmap(); print(k,w,os.path.getsize(f'site/fonts/{k}-{w}.ttf'),len(c),len(tab),[ch for ch in 'אשםa9(₪"״׳–€' if ord(ch) not in c], m['name'].getDebugName(4))
json.dump(out,open('site/fonts/marks.json','w'),ensure_ascii=False,separators=(',',':'))
