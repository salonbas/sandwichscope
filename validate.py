import json, time, urllib.request
from datetime import datetime, timezone
from collections import defaultdict

BASE='https://api.geckoterminal.com/api/v2'
def get(url):
    req=urllib.request.Request(url, headers={'Accept':'application/json','User-Agent':'sandwichscope-validation/0.1'})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)

def parse(t):
    a=t['attributes']
    kind=a['kind']
    base_amt=float(a['to_token_amount'] if kind=='buy' else a['from_token_amount'])
    base_price=float(a['price_to_in_usd'] if kind=='buy' else a['price_from_in_usd'])
    return {
        'ts': datetime.fromisoformat(a['block_timestamp'].replace('Z','+00:00')).timestamp(),
        'slot': a['block_number'], 'tx': a['tx_hash'], 'wallet': a['tx_from_address'],
        'kind': kind, 'base_amt': base_amt, 'price': base_price,
        'vol': float(a['volume_in_usd']), 'anom': a.get('is_anomalous'),
    }

def detect(trades, max_dt):
    trades=sorted(trades, key=lambda x:(x['ts'], x['slot']))
    events=[]; used=set()
    for i,b in enumerate(trades):
        if b['kind']!='buy' or i in used: continue
        for j in range(i+1, len(trades)):
            s=trades[j]
            if s['ts']-b['ts']>max_dt: break
            if s['wallet']!=b['wallet'] or s['kind']!='sell': continue
            ratio=s['base_amt']/b['base_amt'] if b['base_amt'] else 0
            if not (0.85<=ratio<=1.15): continue
            victims=[t for t in trades[i+1:j] if t['kind']=='buy' and t['wallet']!=b['wallet']]
            if not victims: continue
            profit=s['vol']-b['vol']
            events.append({'buy':b,'sell':s,'victims':victims,'dt':s['ts']-b['ts'],
                           'slot_diff':s['slot']-b['slot'],'ratio':ratio,'profit':profit,
                           'victim_vol':sum(v['vol'] for v in victims)})
            used.add(i); used.add(j)
            break
    return events

pools=get(f'{BASE}/networks/solana/trending_pools?page=1&include=base_token,dex')['data'][:10]
all_events=[]
for p in pools:
    pid=p['id'].split('_',1)[-1]; name=p['attributes'].get('name')
    time.sleep(0.6)
    try:
        raw=get(f'{BASE}/networks/solana/pools/{pid}/trades')['data']
    except Exception as e:
        print(name, 'ERROR', e); continue
    trades=[parse(t) for t in raw]
    span=(max(t['ts'] for t in trades)-min(t['ts'] for t in trades))/60 if trades else 0
    line=f"{name:18s} trades={len(trades)} span={span:5.1f}min"
    for dt in (5,15,60):
        ev=detect(trades, dt)
        prof=[e for e in ev if e['profit']>0]
        line+=f" | <={dt}s: {len(ev)} events, {len(prof)} profitable"
        if dt==60:
            for e in ev: e['pool']=name; e['pool_id']=pid
            all_events+=ev
    print(line)

print('\n=== Top profitable events (<=60s window) ===')
for e in sorted([e for e in all_events if e['profit']>0], key=lambda x:-x['profit'])[:12]:
    print(f"{e['pool']:18s} dt={e['dt']:.0f}s slots=+{e['slot_diff']} attacker_vol=${e['buy']['vol']:.2f}->${e['sell']['vol']:.2f} "
          f"profit=${e['profit']:.2f} victims={len(e['victims'])} victim_vol=${e['victim_vol']:.2f} ratio={e['ratio']:.3f}")
    print(f"   attacker {e['buy']['wallet']}")
    print(f"   buy tx  {e['buy']['tx']}")
    print(f"   sell tx {e['sell']['tx']}")
print('\n=== Tightest events (dt<=5s, any profit) ===')
for e in sorted([e for e in all_events if e['dt']<=5], key=lambda x:-x['victim_vol'])[:12]:
    print(f"{e['pool']:18s} dt={e['dt']:.0f}s slots=+{e['slot_diff']} profit=${e['profit']:.2f} victims={len(e['victims'])} victim_vol=${e['victim_vol']:.2f} attacker_vol=${e['buy']['vol']:.2f}")
# repeat attackers
cnt=defaultdict(lambda:[0,0.0])
for e in all_events:
    if e['profit']>0:
        cnt[e['buy']['wallet']][0]+=1; cnt[e['buy']['wallet']][1]+=e['profit']
print('\nrepeat profitable attackers:', [(w[:8],v[0],round(v[1],2)) for w,v in sorted(cnt.items(),key=lambda x:-x[1][0])[:8]])
