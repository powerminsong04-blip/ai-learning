"use strict";
// No network dependency. Values from the real SST file and optional ERA5 are
// clearly distinguished from illustrative channel/environment assumptions.
const D=window.OCEAN_DATA;
if(!D){document.body.innerHTML="<h1>데이터 전처리 필요</h1><p>준비.cmd를 실행하세요.</p>";throw new Error("Missing model_data.js")}
const $=id=>document.getElementById(id), H=D.lat.length,W=D.lon.length,N=H*W;
const stations=[
 {lat:34.875,lon:128.875,name:"가상 중계소 A"},
 {lat:34.625,lon:129.625,name:"가상 중계소 B"},
 {lat:35.125,lon:130.125,name:"가상 중계소 C"}
];
let pick="start", layer="sinr", current=null;
const rad=x=>x*Math.PI/180;
const fmt=(x,d=1)=>Number.isFinite(x)?x.toFixed(d):"—";
const coords=i=>[D.lat[Math.floor(i/W)],D.lon[i%W]];
function km(a,b){const p=rad(a[0]),q=rad(b[0]),x=Math.sin((q-p)/2)**2+Math.cos(p)*Math.cos(q)*Math.sin(rad(b[1]-a[1])/2)**2;return 12742*Math.asin(Math.sqrt(Math.min(1,x)))}
function near(lat,lon,valid){let answer=-1,dist=Infinity;for(let i=0;i<N;i++){if(valid[i]&&km(coords(i),[lat,lon])<dist){answer=i;dist=km(coords(i),[lat,lon])}}return answer}
function dataAt(key,t,i){let v=D.weather?.[key]?.[t]?.[i];return typeof v==="number"&&Number.isFinite(v)?v:null}
function toC(v){return v==null?null:v>150?v-273.15:v}
function saturation(x){return 6.112*Math.exp(17.67*x/(x+243.5))}
function actualEnv(t,i){
 const u=dataAt("u10",t,i),v=dataAt("v10",t,i),air=toC(dataAt("t2m",t,i)),dew=toC(dataAt("d2m",t,i));
 const pressure=dataAt("sp",t,i);
 return {sst:D.sst[t][i],wind:dataAt("wind_speed",t,i)??(u!=null&&v!=null?Math.hypot(u,v):null),
 wave:dataAt("swh",t,i),air,rh:dataAt("rh",t,i)??(air!=null&&dew!=null?Math.min(100,100*saturation(dew)/saturation(air)):null),
 pressure:pressure==null?null:pressure>2000?pressure/100:pressure};
}
function surfaceN(air,rh,pressure){
 const T=air+273.15,e=rh/100*saturation(air);
 return 77.6*(pressure-e)/T+72*e/T+3.75e5*e/(T*T);
}
function env(t,i){
 const a=actualEnv(t,i);
 const e={sst:a.sst,wind:a.wind??+$( "wind").value,wave:a.wave??+$( "wave").value,
 air:a.air??+$( "air").value,rh:a.rh??+$( "rh").value,pressure:a.pressure??1013.25,
 windReal:a.wind!=null,waveReal:a.wave!=null,airReal:a.air!=null,rhReal:a.rh!=null,pressureReal:a.pressure!=null,
 actual:a};
 e.full=e.windReal&&e.waveReal&&e.airReal&&e.rhReal;
 e.refractivity=surfaceN(e.air,e.rh,e.pressure);
 return e;
}
function estimate(t,i){
  const e=env(t,i), xy=coords(i);
  // Illustrative channel: FSPL+visual sensitivity penalties. The empirical
  // coefficients are intentionally labelled hypotheses, not measured fits.
  const margin=.35*e.wind+1.1*e.wave+.12*Math.abs(e.air-e.sst);
  const horizon=4.12*(Math.sqrt(40)+Math.sqrt(8));
  let p=-Infinity, station="";
  for(const s of stations){
    const distance=Math.max(1,km(xy,[s.lat,s.lon]));
    const fspl=32.44+20*Math.log10(900)+20*Math.log10(distance);
    const loss=.75*Math.max(0,distance-horizon);
    const r=33+10-fspl-loss-margin;
    if(r>p){p=r;station=s.name}
  }
  const floor=10*Math.log10(10**(-101/10)+10**(-97/10));
  return {sinr:p-floor,rx:p,station,...e};
}
function neighbors(i,valid){
  const r=Math.floor(i/W),c=i%W,out=[];
  for(let dr=-1;dr<=1;dr++)for(let dc=-1;dc<=1;dc++){
    if(!dr&&!dc)continue;
    const rr=r+dr,cc=c+dc,j=rr*W+cc;
    if(rr<0||rr>=H||cc<0||cc>=W||!valid[j])continue;
    // Do not cut corners across missing cells.
    if(dr&&dc&&(!valid[(r+dr)*W+c]||!valid[r*W+c+dc]))continue;
    out.push(j);
  }
  return out;
}
function dijkstra(start,end,valid,signals,weight,threshold){
  if(!valid[start]||!valid[end])return null;
  const cost=new Float64Array(N).fill(Infinity),done=new Uint8Array(N),parent=new Int32Array(N).fill(-1);cost[start]=0;
  for(let k=0;k<N;k++){
    let i=-1,best=Infinity;
    for(let j=0;j<N;j++)if(!done[j]&&cost[j]<best){i=j;best=cost[j]}
    if(i<0||i===end)break;done[i]=1;
    for(const j of neighbors(i,valid)){
      const dist=km(coords(i),coords(j)),min=Math.min(signals[i].sinr,signals[j].sinr);
      const penalty=1+weight*Math.max(0,threshold-min)/10;
      const q=cost[i]+dist*penalty;
      if(q<cost[j]){cost[j]=q;parent[j]=i}
    }
  }
  if(!Number.isFinite(cost[end]))return null;
  let q=end,route=[q];while(q!==start){q=parent[q];if(q<0)return null;route.push(q)}
  return route.reverse();
}
function summarize(route,signals,threshold){
  let distance=0,covered=0,sum=0,min=Infinity,profile=[{d:0,s:signals[route[0]].sinr,i:route[0]}];
  for(let j=0;j<route.length;j++){
    min=Math.min(min,signals[route[j]].sinr);
    if(!j)continue;
    let d=km(coords(route[j-1]),coords(route[j])),a=signals[route[j-1]].sinr,b=signals[route[j]].sinr;
    distance+=d;sum+=d*(a+b)/2;
    if(Math.min(a,b)>=threshold)covered+=d;
    profile.push({d:distance,s:b,i:route[j]});
  }
  return {distance,coverage:distance?100*covered/distance:(min>=threshold?100:0),average:distance?sum/distance:min,min,profile};
}
const palette=[[-20,"#943b58"],[-5,"#cc644e"],[0,"#eac66a"],[5,"#93c7a2"],[15,"#32a994"],[30,"#127f7c"]];
function mix(p,q,t){const f=x=>x.match(/\w\w/g).map(z=>parseInt(z,16)),a=f(p),b=f(q);return "rgb("+a.map((z,i)=>Math.round(z+(b[i]-z)*t)).join(",")+")"}
function color(v){if(v==null||!Number.isFinite(v))return "#304359";for(let x=1;x<palette.length;x++)if(v<=palette[x][0]){const p=palette[x-1],q=palette[x];return mix(p[1],q[1],Math.max(0,(v-p[0])/(q[0]-p[0])))}return palette.at(-1)[1]}
const layers={
 sinr:{name:"SINR (dB)",stops:[-20,-5,0,5,15,30]},
 sst:{name:"수온 (°C)",stops:[9,14,18,23,27,32],colors:["#257da9","#e67943"]},
 wind:{name:"풍속 (m/s)",stops:[0,4,8,12,16,20],colors:["#cbe5e4","#255085"]},
 wave:{name:"유의파고 (m)",stops:[0,1,2,3,4,5],colors:["#cce5ec","#473b91"]},
 air:{name:"기온 (°C)",stops:[-5,5,15,20,25,35],colors:["#257da9","#e67943"]},
 rh:{name:"상대습도 (%)",stops:[30,45,60,70,85,100],colors:["#e3c48b","#1e8190"]},
 refractivity:{name:"굴절도 N",stops:[250,280,310,340,370,400],colors:["#d7d8eb","#6554aa"]}
};
function layerColor(key,v){
 if(v==null||!Number.isFinite(v))return "#304359";
 if(key==="sinr")return color(v);
 const p=layers[key],lo=p.stops[0],hi=p.stops.at(-1);
 return mix(p.colors[0],p.colors[1],Math.max(0,Math.min(1,(v-lo)/(hi-lo))));
}
function layerValue(key,t,i,signals,routeValid){
 if(key==="sinr")return routeValid[i]?signals[i].sinr:null;
 if(key==="sst")return D.sst[t][i];
 const a=signals[i].actual;
 if(key==="refractivity")return a.air!=null&&a.rh!=null&&a.pressure!=null?surfaceN(a.air,a.rh,a.pressure):null;
 return a[key];
}
const box={x:68,y:40,w:666,h:548};
let viewport={r0:0,r1:H-1,c0:0,c1:W-1};
function routeView(routes){
 const indices=[...new Set(routes.flatMap(r=>r||[]))];
 if($("viewSelect").value!=="route"||!indices.length)return {r0:0,r1:H-1,c0:0,c1:W-1};
 const rr=indices.map(i=>Math.floor(i/W)),cc=indices.map(i=>i%W);
 function bounds(values,n,minSize){
  let lo=Math.max(0,Math.min(...values)-1),hi=Math.min(n-1,Math.max(...values)+1);
  while(hi-lo+1<Math.min(n,minSize)){if(lo>0)lo--;if(hi-lo+1<minSize&&hi<n-1)hi++;if(lo===0&&hi===n-1)break}
  return [lo,hi];
 }
 const [r0,r1]=bounds(rr,H,6),[c0,c1]=bounds(cc,W,8);
 return {r0,r1,c0,c1};
}
function center(i){
 const r=Math.floor(i/W),c=i%W,cw=box.w/(viewport.c1-viewport.c0+1),ch=box.h/(viewport.r1-viewport.r0+1);
 return [box.x+(c-viewport.c0+.5)*cw,box.y+(viewport.r1-r+.5)*ch];
}
function visible(i){const r=Math.floor(i/W),c=i%W;return r>=viewport.r0&&r<=viewport.r1&&c>=viewport.c0&&c<=viewport.c1}
function roundedPath(g,points){
 if(!points.length)return;
 g.beginPath();g.moveTo(...points[0]);
 for(let k=1;k<points.length-1;k++){
  const a=points[k-1],b=points[k],c=points[k+1],dx=a[0]-b[0],dy=a[1]-b[1],ex=c[0]-b[0],ey=c[1]-b[1];
  const l1=Math.hypot(dx,dy),l2=Math.hypot(ex,ey),d=Math.min(14,l1*.20,l2*.20);
  if(!d){g.lineTo(...b);continue}
  g.lineTo(b[0]+d*dx/l1,b[1]+d*dy/l1);
  g.quadraticCurveTo(b[0],b[1],b[0]+d*ex/l2,b[1]+d*ey/l2);
 }
 if(points.length>1)g.lineTo(...points.at(-1));
}
function routeStroke(g,points,color,width,dashes=[]){
 if(points.length<2)return;
 g.lineWidth=width;g.lineJoin="round";g.lineCap="round";g.strokeStyle=color;g.setLineDash(dashes);roundedPath(g,points);g.stroke();g.setLineDash([]);
}
function routeArrow(g,a,b){
 const dx=b[0]-a[0],dy=b[1]-a[1],len=Math.hypot(dx,dy);if(len<26)return;
 const ux=dx/len,uy=dy/len,x=a[0]+dx*.52,y=a[1]+dy*.52;
 g.beginPath();g.moveTo(x-ux*5+uy*5,y-uy*5-ux*5);g.lineTo(x+ux*4,y+uy*4);g.lineTo(x-ux*5-uy*5,y-uy*5+ux*5);
 g.strokeStyle="#e5fff4";g.lineWidth=2.5;g.lineCap="round";g.lineJoin="round";g.stroke();
}
function pointLabel(g,x,y,label,sub,accent){
 const width=116,height=38;
 const lx=Math.max(box.x+3,Math.min(box.x+box.w-width-3,x-width/2));
 const ly=y-box.y>65?y-58:y+20;
 g.fillStyle="#061923";g.strokeStyle=accent;g.lineWidth=1.5;
 g.beginPath();g.roundRect(lx,ly,width,height,7);g.fill();g.stroke();
 g.fillStyle="#eaf6f7";g.font="bold 13px sans-serif";g.textAlign="center";g.fillText(label,lx+width/2,ly+15);
 g.fillStyle="#a7c9d4";g.font="10px sans-serif";g.fillText(sub,lx+width/2,ly+29);
}
function mapDraw(valid,signals,routes,t,routeValid){
 const c=$("map"),g=c.getContext("2d"),focus=$("viewSelect").value==="route";
 viewport=routeView(routes);g.clearRect(0,0,c.width,c.height);g.fillStyle="#081d2a";g.fillRect(0,0,c.width,c.height);
 const cw=box.w/(viewport.c1-viewport.c0+1),ch=box.h/(viewport.r1-viewport.r0+1);
 g.fillStyle="#102b39";g.fillRect(box.x,box.y,box.w,box.h);
 for(let i=0;i<N;i++){
  if(!visible(i))continue;
  const [x,y]=center(i),v=valid[i]?layerValue(layer,t,i,signals,routeValid):null;
  g.fillStyle=valid[i]?"#183c4a":"#293745";g.fillRect(x-cw/2,y-ch/2,cw,ch);
  if(v!=null){
   g.globalAlpha=focus?.25:.92;g.fillStyle=layerColor(layer,v);g.fillRect(x-cw/2+1,y-ch/2+1,cw-2,ch-2);g.globalAlpha=1;
  }
  g.strokeStyle=focus?"rgba(156,204,218,0.10)":"rgba(156,204,218,0.20)";g.lineWidth=.7;g.strokeRect(x-cw/2,y-ch/2,cw,ch);
 }
 g.font="12px sans-serif";g.fillStyle="#a8d0d9";g.textAlign="center";
 const cstep=(viewport.c1-viewport.c0+1)>9?2:1,rstep=(viewport.r1-viewport.r0+1)>8?2:1;
 for(let i=viewport.c0;i<=viewport.c1;i+=cstep)g.fillText(D.lon[i].toFixed(2)+"°E",center(i)[0],box.y+box.h+20);
 g.textAlign="right";for(let i=viewport.r0;i<=viewport.r1;i+=rstep)g.fillText(D.lat[i].toFixed(2)+"°N",box.x-8,center(i*W)[1]+4);
 g.textAlign="left";g.fillStyle="#9bc3ce";g.font="bold 12px sans-serif";g.fillText(focus?"추천 경로 확대 · 모식 지도":"전체 0.25° 해양 격자",box.x,24);
 // 가상 중계소: route underlays keep these markers visually secondary.
 for(const st of stations){
  const i=near(st.lat,st.lon,valid);if(i<0||!visible(i))continue;let [x,y]=center(i);
  g.fillStyle="#f2dda0";g.strokeStyle="#161f26";g.lineWidth=2;g.beginPath();g.arc(x,y,6,0,Math.PI*2);g.fill();g.stroke();
  g.fillStyle="#b7cbd0";g.font="10px sans-serif";g.textAlign="center";g.fillText(st.name.slice(-1),x,y-9);
 }
 const shortest=(routes[0]||[]).map(center),best=(routes[1]||[]).map(center);
 routeStroke(g,shortest,"#061620",9);
 routeStroke(g,shortest,"#f4bf6d",4,[8,9]);
 // Dark casing and glow make the recommended route apparent even on heat maps.
 routeStroke(g,best,"rgba(0,220,184,.13)",25);
 routeStroke(g,best,"#04151d",13);
 routeStroke(g,best,"#0bf0c0",7);
 for(let k=1;k<best.length;k++)routeArrow(g,best[k-1],best[k]);
 for(let k=1;k<best.length-1;k++){
  const [x,y]=best[k];g.fillStyle="#06252a";g.strokeStyle="#b2ffec";g.lineWidth=1.6;g.beginPath();g.arc(x,y,4,0,Math.PI*2);g.fill();g.stroke();
 }
 for(const [i,name,sub,col] of [[+$("start").value,"출발","START","#50b6ff"],[+$("end").value,"목적지","DESTINATION","#ffce6d"]]){
  if(!valid[i]||!visible(i))continue;
  let [x,y]=center(i);g.fillStyle="#0a2230";g.strokeStyle=col;g.lineWidth=3;
  g.beginPath();g.arc(x,y,13,0,Math.PI*2);g.fill();g.stroke();g.fillStyle=col;g.beginPath();g.arc(x,y,5.5,0,Math.PI*2);g.fill();
  pointLabel(g,x,y,name,sub,col);
 }
 // Compact, fixed-scale legend (background softened in focus mode).
 const values=layers[layer].stops;
 g.font="12px sans-serif";g.textAlign="left";g.fillStyle="#d7ecf1";g.fillText(layers[layer].name,747,28);
 values.forEach((v,k)=>{let y=50+k*27;g.fillStyle=layerColor(layer,v);g.fillRect(748,y,17,22);g.fillStyle="#d7ecf1";g.fillText((k===0?"≤":k===values.length-1?"≥":"")+v,770,y+15)});
 g.strokeStyle="#b4d5d9";g.lineWidth=1.5;g.beginPath();g.moveTo(795,232);g.lineTo(795,201);g.lineTo(790,211);g.moveTo(795,201);g.lineTo(800,211);g.stroke();g.textAlign="center";g.font="bold 11px sans-serif";g.fillStyle="#b4d5d9";g.fillText("N",795,194);
 g.textAlign="left";g.fillStyle="#a5c6ce";g.font="11px sans-serif";g.fillText("격자 노드 기준 · 반경 곡선은 시각 표현",box.x,628);
 const info=$("routeFocusInfo");if(best.length){
  const q=summarize(routes[1],signals,+$("threshold").value||0);
  info.textContent="추천 경로 "+fmt(q.distance)+" km · "+Math.max(0,best.length-1)+"개 이동 구간 · 모델 통신 가능 "+fmt(q.coverage,0)+"%";
 }else info.textContent="현재 조건에서 추천 경로 없음";
}
function profileDraw(a,b,threshold){
 const c=$("profile"),g=c.getContext("2d"),L=60,T=15,R=c.width-25,B=c.height-35;g.clearRect(0,0,c.width,c.height);g.fillStyle="#f4f8fa";g.fillRect(0,0,c.width,c.height);
 if(!a||!b)return;
 const all=[...a.profile,...b.profile].map(p=>p.s),lo=Math.floor(Math.min(threshold,...all)/10)*10,hi=Math.max(lo+10,Math.ceil(Math.max(threshold,...all)/10)*10);
 const y=s=>B-(s-lo)/(hi-lo)*(B-T),x=f=>L+f*(R-L);
 g.lineWidth=1;g.strokeStyle="#d6e3e9";g.font="12px sans-serif";g.fillStyle="#56727f";
 for(let s=lo;s<=hi;s+=Math.max(10,Math.ceil((hi-lo)/60)*10)){g.beginPath();g.moveTo(L,y(s));g.lineTo(R,y(s));g.stroke();g.fillText(s+" dB",7,y(s)+4)}
 for(let j=0;j<=4;j++){let f=j/4;g.fillText(Math.round(f*100)+"%",x(f)-10,B+22)}
 g.strokeStyle="#e68d47";g.setLineDash([6,4]);g.beginPath();g.moveTo(L,y(threshold));g.lineTo(R,y(threshold));g.stroke();g.setLineDash([]);
 const plot=(o,col,dash)=>{g.strokeStyle=col;g.lineWidth=3;g.setLineDash(dash);g.beginPath();o.profile.forEach((p,j)=>{let xx=x(o.distance?p.d/o.distance:0),yy=y(p.s);j?g.lineTo(xx,yy):g.moveTo(xx,yy)});g.stroke();g.setLineDash([])};
 plot(a,"#85a4bc",[7,4]);plot(b,"#008e7d",[]);
}
function options(t,initial){
 let valid=D.sst[t].map(v=>v!==null),s=+$("start").value,e=+$("end").value;
 const opts=valid.map((v,i)=>v?'<option value="'+i+'">'+coords(i).map(x=>x.toFixed(3)).join(", ")+'</option>':"").join("");
 $("start").innerHTML=opts;$("end").innerHTML=opts;
 $("start").value=!initial&&valid[s]?s:near(34.875,128.875,valid);
 $("end").value=!initial&&valid[e]?e:near(35.125,130.125,valid);
}
function duration(d){let minutes=Math.round(d/(Math.max(2,+$("speed").value||12)*1.852)*60);return Math.floor(minutes/60)+"시간 "+minutes%60+"분"}
function eta(d){let [h,m]=($("depart").value||"09:00").split(":").map(Number);let total=h*60+m+Math.round(d/(Math.max(2,+$("speed").value||12)*1.852)*60);return (total>=1440?"+"+Math.floor(total/1440)+"일 ":"")+String(Math.floor(total/60)%24).padStart(2,"0")+":"+String(total%60).padStart(2,"0")}
function refresh(){
 const t=Math.max(0,D.dates.indexOf($("date").value)),valid=D.sst[t].map(v=>v!==null);
 const signals=valid.map((v,i)=>v?estimate(t,i):null),th=+$("threshold").value||0,weight=+$("weight").value;
 const strict=$("environmentMode").value==="actual";
 const routeValid=valid.map((v,i)=>v&&(!strict||signals[i].full));
 const start=+$("start").value,end=+$("end").value;
 const r1=dijkstra(start,end,routeValid,signals,0,th),r2=dijkstra(start,end,routeValid,signals,weight,th);
 current={t,valid,routeValid,signals,routes:[r1,r2]};
 $("dateLabel").textContent=D.dates[t]+" · NOAA 일별 수온 · "+(D.dates[t]>="2023-01-01"?"ERA5 09 UTC":"ERA5 미확보")+" · "+valid.filter(Boolean).length+"개 해양 격자";
 ["wind","wave","air","rh","weight"].forEach(k=>$(k+"Out").value=$(k).value);
 const ocean=signals.filter(Boolean),measured=ocean.filter(v=>v.full).length;
 const names=[["풍속","windReal"],["파고","waveReal"],["기온","airReal"],["습도","rhReal"]];
 $("weatherStatus").textContent=measured===0?"이 날짜 전체 해양환경 자료 미확보 · 가정값 모드만 가능":("ERA5 09 UTC · 4개 환경변수 완비: "+measured+"/"+ocean.length+" 격자");
 $("weatherCoverage").innerHTML=names.map(([name,key])=>'<div><span>'+name+'</span><b>'+ocean.filter(v=>v[key]).length+'/'+ocean.length+'</b></div>').join("");
 const areaMean=(key)=>{const a=ocean.map(v=>key==="sst"?v.sst:v.actual[key]).filter(Number.isFinite);return a.length?a.reduce((x,y)=>x+y,0)/a.length:NaN};
 $("dayAverages").textContent="선택일 해양 격자 평균 · 수온 "+fmt(areaMean("sst"))+"°C · 풍속 "+fmt(areaMean("wind"))+"m/s · 파고 "+fmt(areaMean("wave"))+"m · 기온 "+fmt(areaMean("air"))+"°C · 습도 "+fmt(areaMean("rh"))+"% (유효 자료만)";
 const used=r2?(r2.filter(i=>signals[i].full).length+"/"+r2.length):"—";
 $("qualityMode").textContent=(strict?"실자료 전용 / 불완전 격자 제외":(measured===ocean.length?"전 격자 ERA5 사용":"자료 우선 / 결측 가정값 사용"))+" · 추천 경로 ERA5 완비 노드 "+used;
 $("layerNotice").textContent=layer==="sinr"?"SINR은 가상 중계소 기반의 미보정 추정값이며 실제 통신 측정치가 아닙니다.":(layer==="sst"?"NOAA OISST 관측 기반 분석값":"ERA5 09 UTC 순간값 · 회색은 결측/미확보");
 const detail=signals[start];if(detail)showDetail(start,detail,"출발 격자");

 $("routeError").textContent=r1&&r2?"":"유효 자료가 있는 격자에서 경로를 찾을 수 없습니다. 자료 상태·모드·지점을 확인하세요.";
 mapDraw(valid,signals,[r1,r2],t,routeValid);
 if(!r1||!r2){$("metrics").innerHTML="";$("compare").innerHTML="";$("contact").innerHTML="";profileDraw(null,null,th);return}
 const a=summarize(r1,signals,th),b=summarize(r2,signals,th);
 const delta=b.distance-a.distance;
 $("metrics").innerHTML=[
 ["추천 경로 거리",fmt(b.distance)+" km","최단 대비 "+(delta>=0?"+":"")+fmt(delta)+" km"],
 ["통신 가능 구간",fmt(b.coverage,0)+"%","기준 SINR ≥ "+th+" dB"],
 ["예상 평균 SINR",fmt(b.average)+" dB","단순 모델"]
 ].map(x=>'<div class="metric"><small>'+x[0]+'</small><strong>'+x[1]+'</strong><em>'+x[2]+'</em></div>').join("");
 $("compare").innerHTML=[
 ["거리",fmt(a.distance)+" km",fmt(b.distance)+" km"],["예상 이동 시간",duration(a.distance),duration(b.distance)],
 ["통신 가능 구간",fmt(a.coverage,0)+"%",fmt(b.coverage,0)+"%"],["평균 모델 SINR",fmt(a.average)+" dB",fmt(b.average)+" dB"],
 ["최저 모델 SINR",fmt(a.min)+" dB",fmt(b.min)+" dB"]
 ].map(x=>"<tr>"+x.map(y=>"<td>"+y+"</td>").join("")+"</tr>").join("");
 profileDraw(a,b,th);
 const p=b.profile.reduce((a,b)=>b.s>a.s?b:a),xy=coords(p.i),best=signals[p.i];
 $("contact").innerHTML=[
 ["추천 격자",xy.map(x=>x.toFixed(3)+"°").join(" / ")],["도착 시각 (가정)",eta(p.d)],["추정 SINR",fmt(best.sinr)+" dB"]
 ].map(x=>"<div><small>"+x[0]+"</small><strong>"+x[1]+"</strong></div>").join("");
 
}
const dateYears=[...new Set(D.dates.map(d=>d.slice(0,4)))];
function dateSelect(el,values,chosen,suffix=""){
 const select=$(el);select.innerHTML=values.map(v=>'<option value="'+v+'">'+v+suffix+'</option>').join("");
 select.value=values.includes(chosen)?chosen:values.at(-1);return select.value;
}
function selectDate(date,initial=false){
 const parts=(date||D.dates.at(-1)).split("-");
 const y=dateSelect("dateYear",dateYears,parts[0],"년");
 const months=[...new Set(D.dates.filter(d=>d.startsWith(y+"-")).map(d=>d.slice(5,7)))];
 const m=dateSelect("dateMonth",months,parts[1],"월");
 const days=D.dates.filter(d=>d.startsWith(y+"-"+m+"-")).map(d=>d.slice(8,10));
 const d=dateSelect("dateDay",days,parts[2],"일");
 $("date").value=y+"-"+m+"-"+d;
 const t=D.dates.indexOf($("date").value);
 if(t<0)throw new Error("Invalid selected date");
 $("prevDate").disabled=t===0;$("nextDate").disabled=t===D.dates.length-1;
 options(t,initial);refresh();
}
function partsChanged(){selectDate($("dateYear").value+"-"+$("dateMonth").value+"-"+$("dateDay").value)}
for(const id of ["dateYear","dateMonth","dateDay"])$(id).addEventListener("change",partsChanged);
$("prevDate").onclick=()=>selectDate(D.dates[Math.max(0,D.dates.indexOf($("date").value)-1)]);
$("nextDate").onclick=()=>selectDate(D.dates[Math.min(D.dates.length-1,D.dates.indexOf($("date").value)+1)]);
selectDate(D.dates.includes("2024-07-24")?"2024-07-24":D.dates.at(-1),true);
for(const id of ["start","end","depart","speed","wind","wave","air","rh","environmentMode","threshold","weight"])$(id).addEventListener("input",refresh);
for(const [id,value] of [["pickStart","start"],["pickEnd","end"]])$(id).onclick=()=>{pick=value;$("pickStart").classList.toggle("active",pick==="start");$("pickEnd").classList.toggle("active",pick==="end")};
$("layerSelect").addEventListener("change",()=>{layer=$("layerSelect").value;refresh()});
$("viewSelect").addEventListener("change",refresh);
function showDetail(i,v,label){
 const tag=(x)=>x?"ERA5":"가정";
 $("cellDetail").textContent=label+" · "+coords(i).map(x=>x.toFixed(3)).join(", ")+" · 수온 "+fmt(v.sst)+"°C · 풍속 "+fmt(v.wind)+"m/s ["+tag(v.windReal)+"] · 파고 "+fmt(v.wave)+"m ["+tag(v.waveReal)+"] · 기온 "+fmt(v.air)+"°C ["+tag(v.airReal)+"] · 습도 "+fmt(v.rh)+"% ["+tag(v.rhReal)+"] · 표면 굴절도 "+fmt(v.refractivity)+" N-unit ["+(v.airReal&&v.rhReal&&v.pressureReal?"ERA5 기반":"가정 포함")+"] · 모델 SINR "+(current.routeValid[i]?fmt(v.sinr)+" dB":"미산정");
}
$("map").onclick=e=>{
 const c=$("map"),r=c.getBoundingClientRect(),x=(e.clientX-r.left)*c.width/r.width,y=(e.clientY-r.top)*c.height/r.height;
 if(x<box.x||x>=box.x+box.w||y<box.y||y>=box.y+box.h)return;
 let col=viewport.c0+Math.floor((x-box.x)*(viewport.c1-viewport.c0+1)/box.w),row=viewport.r1-Math.floor((y-box.y)*(viewport.r1-viewport.r0+1)/box.h);
 if(row<0||row>=H||col<0||col>=W)return;const i=row*W+col;
 if(!current.valid[i]){$("cellDetail").textContent="이 격자는 수온 데이터가 없으므로 경로 대상에서 제외됩니다.";return}
 $(pick).value=i;refresh();let v=current.signals[i];showDetail(i,v,"선택 격자");
};
$("reset").onclick=()=>{for(const [id,v] of Object.entries({wind:5,wave:1,air:20,rh:75,environmentMode:"scenario",viewSelect:"route",threshold:5,weight:4,speed:12,depart:"09:00"}))$(id).value=v;options(D.dates.indexOf($("date").value),true);refresh()};
refresh();
