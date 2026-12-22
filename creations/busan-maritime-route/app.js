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
const box={x:75,y:35,w:660,h:555};
function center(i){let r=Math.floor(i/W),c=i%W;return [box.x+(c+.5)*box.w/W,box.y+(H-r-.5)*box.h/H]}
function mapDraw(valid,signals,routes,t,routeValid){
 const c=$("map"),g=c.getContext("2d");g.clearRect(0,0,c.width,c.height);g.fillStyle="#0b293f";g.fillRect(0,0,c.width,c.height);
 const cw=box.w/W,ch=box.h/H;
 for(let i=0;i<N;i++){let [x,y]=center(i);g.fillStyle=valid[i]?layerColor(layer,layerValue(layer,t,i,signals,routeValid)):"#304359";g.fillRect(x-cw/2+1,y-ch/2+1,cw-2,ch-2)}
 g.font="13px sans-serif";g.fillStyle="#b5d4e1";g.textAlign="center";
 for(let i=0;i<W;i+=2)g.fillText(D.lon[i].toFixed(2)+"°E",center(i)[0],box.y+box.h+20);
 g.textAlign="right";for(let i=0;i<H;i+=2)g.fillText(D.lat[i].toFixed(2)+"°N",box.x-8,center(i*W)[1]+4);
 function route(r,col,dash){if(!r)return;g.strokeStyle=col;g.lineWidth=5;g.lineJoin="round";g.lineCap="round";g.setLineDash(dash);g.beginPath();r.forEach((idx,i)=>{const [x,y]=center(idx);i?g.lineTo(x,y):g.moveTo(x,y)});g.stroke();g.setLineDash([])}
 route(routes[0],"#d8e4eb",[6,7]);route(routes[1],"#00f0b0",[]);
 for(const s of stations){const i=near(s.lat,s.lon,valid);if(i<0)continue;let [x,y]=center(i);g.fillStyle="#ffe49c";g.strokeStyle="#242a30";g.lineWidth=2;g.beginPath();g.arc(x,y,7,0,2*Math.PI);g.fill();g.stroke();g.font="bold 11px sans-serif";g.textAlign="center";g.fillStyle="#fff";g.fillText(s.name.slice(-1),x,y-11)}
 for(const [i,t,col] of [[+$("start").value,"출발","#2ea8ff"],[+$("end").value,"도착","#ffcb5d"]])if(valid[i]){let [x,y]=center(i);g.fillStyle=col;g.strokeStyle="white";g.lineWidth=2;g.beginPath();g.arc(x,y,12,0,2*Math.PI);g.fill();g.stroke();g.fillStyle="#fff";g.font="bold 12px sans-serif";g.textAlign="center";g.fillText(t,x,y-17)}
 const values=layers[layer].stops;
 g.font="12px sans-serif";g.textAlign="left";g.fillStyle="#eaf6f7";g.fillText(layers[layer].name,748,28);
 values.forEach((v,k)=>{let y=50+k*27;g.fillStyle=layerColor(layer,v);g.fillRect(748,y,17,22);g.fillStyle="#eaf6f7";g.fillText((k===0?"≤":k===values.length-1?"≥":"")+v.toString(),770,y+15)});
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
 $("dateLabel").textContent=D.dates[t]+" · NOAA 실제 관측 분석값 · "+valid.filter(Boolean).length+"개 유효 격자 · 0.25°";
 ["wind","wave","air","rh","weight"].forEach(k=>$(k+"Out").value=$(k).value);
 const ocean=signals.filter(Boolean),measured=ocean.filter(v=>v.full).length;
 const names=[["풍속","windReal"],["파고","waveReal"],["기온","airReal"],["습도","rhReal"]];
 $("weatherStatus").textContent=measured===0?"이 날짜 전체 해양환경 자료 미확보 · 가정값 모드만 가능":("4개 환경변수 모두 확보: "+measured+"/"+ocean.length+" 격자");
 $("weatherCoverage").innerHTML=names.map(([name,key])=>'<div><span>'+name+'</span><b>'+ocean.filter(v=>v[key]).length+'/'+ocean.length+'</b></div>').join("");
 $("qualityMode").textContent=strict?"실자료 전용 모드 / 불완전 격자 제외":(measured===ocean.length?"전 격자 재분석자료 사용":"일부 또는 전체 가정값 사용 · 연구 시나리오");
 $("layerNotice").textContent=layer==="sinr"?"SINR은 가상 중계소 기반의 미보정 추정값이며 실제 통신 측정치가 아닙니다.":(layer==="sst"?"NOAA OISST 관측 기반 분석값":"ERA5 재분석 자료만 표시 · 회색은 결측/미확보");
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
$("date").min=D.dates[0];$("date").max=D.dates.at(-1);$("date").value=D.dates.includes("2024-07-24")?"2024-07-24":D.dates.at(-1);
options(D.dates.indexOf($("date").value),true);
$("date").addEventListener("change",()=>{if(!D.dates.includes($("date").value))$("date").value=D.dates.at(-1);options(D.dates.indexOf($("date").value),false);refresh()});
for(const id of ["start","end","depart","speed","wind","wave","air","rh","environmentMode","threshold","weight"])$(id).addEventListener("input",refresh);
for(const [id,value] of [["pickStart","start"],["pickEnd","end"]])$(id).onclick=()=>{pick=value;$("pickStart").classList.toggle("active",pick==="start");$("pickEnd").classList.toggle("active",pick==="end")};
$("layerSelect").addEventListener("change",()=>{layer=$("layerSelect").value;refresh()});
function showDetail(i,v,label){
 const tag=(x)=>x?"ERA5":"가정";
 $("cellDetail").textContent=label+" · "+coords(i).map(x=>x.toFixed(3)).join(", ")+" · 수온 "+fmt(v.sst)+"°C · 풍속 "+fmt(v.wind)+"m/s ["+tag(v.windReal)+"] · 파고 "+fmt(v.wave)+"m ["+tag(v.waveReal)+"] · 기온 "+fmt(v.air)+"°C ["+tag(v.airReal)+"] · 습도 "+fmt(v.rh)+"% ["+tag(v.rhReal)+"] · 표면 굴절도 "+fmt(v.refractivity)+" N-unit ["+(v.airReal&&v.rhReal&&v.pressureReal?"ERA5 기반":"가정 포함")+"] · 모델 SINR "+(current.routeValid[i]?fmt(v.sinr)+" dB":"미산정");
}
$("map").onclick=e=>{
 const c=$("map"),r=c.getBoundingClientRect(),x=(e.clientX-r.left)*c.width/r.width,y=(e.clientY-r.top)*c.height/r.height;
 let col=Math.floor((x-box.x)*W/box.w),row=H-1-Math.floor((y-box.y)*H/box.h);
 if(row<0||row>=H||col<0||col>=W)return;const i=row*W+col;
 if(!current.valid[i]){$("cellDetail").textContent="이 격자는 수온 데이터가 없으므로 경로 대상에서 제외됩니다.";return}
 $(pick).value=i;refresh();let v=current.signals[i];showDetail(i,v,"선택 격자");
};
$("reset").onclick=()=>{for(const [id,v] of Object.entries({wind:5,wave:1,air:20,rh:75,environmentMode:"scenario",threshold:5,weight:4,speed:12,depart:"09:00"}))$(id).value=v;options(D.dates.indexOf($("date").value),true);refresh()};
refresh();
