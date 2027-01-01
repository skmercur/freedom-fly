"""Download the open data behind the Algiers scenery.

python scripts/algiers/fetch.py <data_dir>
  relief    Mapzen terrain tiles (SRTM and others, public domain / CC BY)
  imagery   Sentinel-2 cloudless 2016 by EOX (CC BY 4.0)
  map       OpenStreetMap through the Overpass API (ODbL)
"""
import sys
import urllib.request,urllib.parse,math,os,concurrent.futures as cf,time
D=sys.argv[1].rstrip('/')+'/'; S,W,N,E=36.69,2.96,36.84,3.19
def get(u,p,data=None):
    if os.path.exists(D+p) and os.path.getsize(D+p)>200: return p,'kept'
    for k in range(3):
        try:
            b=urllib.request.urlopen(urllib.request.Request(u,data=data,headers={'User-Agent':'flight-sim-build/1.0'}),timeout=90).read(); open(D+p,'wb').write(b); return p,len(b)
        except Exception as e: err=e; time.sleep(3)
    return p,'FAIL '+str(err)
def tile(lat,lon,z): n=2**z; r=math.radians(lat); return (lon+180)/360*n,(1-math.asinh(math.tan(r))/math.pi)/2*n
jobs=[]
for z,name,u in [(13,'dem','https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'),(14,'s2','https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/g/{z}/{y}/{x}.jpg')]:
    x0,y0=tile(N,W,z); x1,y1=tile(S,E,z)
    for x in range(int(x0),int(x1)+1):
        for y in range(int(y0),int(y1)+1): jobs.append((u.format(z=z,x=x,y=y),f'{name}_{z}_{x}_{y}'+('.png' if name=='dem' else '.jpg'),None))
bb=f'[out:json][timeout:85][bbox:{S},{W},{N},{E}];'
q={'river.json':'way["waterway"="river"];out tags geom;','buildings.json':'way["building"];out tags geom qt;','roads.json':'way["highway"~"motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|service|pedestrian"];out tags geom qt;',
'rail.json':'way["railway"~"^(rail|tram)$"];out tags geom qt;','coast.json':'way["natural"="coastline"];out geom;',
'land.json':'(way["landuse"];way["leisure"];way["natural"~"wood|scrub|beach|water|sand|bare_rock|cliff|grassland"];way["man_made"~"pier|breakwater|groyne|quay"];way["aeroway"];way["amenity"~"grave_yard|parking"];relation["landuse"]["type"="multipolygon"];relation["natural"~"wood|scrub|water|beach"];relation["leisure"];);out tags geom qt;',
'bldrel.json':'relation["building"];out tags geom qt;'}
with cf.ThreadPoolExecutor(6) as ex:
    f=[ex.submit(get,*j) for j in jobs]
    for n,k in q.items(): print(*get('https://overpass-api.de/api/interpreter',n,urllib.parse.urlencode({'data':bb+k}).encode()),flush=True)
    r=[x.result() for x in f]; print(len(r),'tiles',[x for x in r if 'FAIL' in str(x[1])][:5])
