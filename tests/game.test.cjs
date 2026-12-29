const fs=require('fs'),vm=require('vm'),assert=require('assert');
const html=fs.readFileSync(require('path').join(__dirname,'../index.html'),'utf8');
let js=html.match(/<script>([\s\S]*?)<\/script>/)[1];
js=js.replace('draw()})();','draw();globalThis.testApi={getPlayer:()=>player,getState:()=>({running,score,lives}),addStar:s=>stars.push(s),addRock:r=>rocks.push(r)};})();');
const listeners={},store={},queue=[];
const context2d={createLinearGradient:()=>({addColorStop(){}})};
for(const k of ['clearRect','fillRect','save','translate','beginPath','moveTo','lineTo','closePath','fill','arc','restore','rotate','stroke'])context2d[k]=()=>{};
const els={};
for(const id of ['overlay','score','best','lives','start','headline','message'])els['#'+id]={hidden:false,textContent:'',addEventListener(){}};
els['#game']={getContext:()=>context2d,addEventListener(){},getBoundingClientRect(){return {left:0,width:960}}};
const sandbox={document:{querySelector:s=>els[s],querySelectorAll:()=>[]},window:{addEventListener:(name,fn)=>{listeners[name]=fn}},localStorage:{getItem:k=>store[k]||null,setItem:(k,v)=>{store[k]=v}},performance:{now:()=>0},requestAnimationFrame:fn=>queue.push(fn),Math,console};
vm.createContext(sandbox);vm.runInContext(js,sandbox);
const {testApi:a}=sandbox;assert.equal(a.getState().running,false);els['#start'].onclick();assert.equal(a.getState().running,true);assert.equal(queue.length,1);els['#start'].onclick();assert.equal(queue.length,1,'duplicate start');
function frame(t){const f=queue.shift();assert(f,'expected frame');f(t)}
listeners.keydown({key:'ArrowRight',preventDefault(){}});frame(16.67);assert(a.getPlayer().x>480,'right key did not move');listeners.keyup({key:'ArrowRight'});
let p=a.getPlayer();a.addStar({x:p.x,y:p.y-2});frame(33.34);assert.equal(a.getState().score,1);assert.equal(store.arcadeBest,1);
for(let i=0;i<3;i++){p=a.getPlayer();a.addRock({x:p.x,y:p.y-3.2,r:13});frame(50+16.67*i)}
assert.equal(a.getState().lives,0);assert.equal(a.getState().running,false);assert.equal(els['#overlay'].hidden,false);assert.equal(els['#headline'].textContent,'航行结束');
els['#start'].onclick();assert.equal(a.getState().lives,3);assert.equal(a.getState().score,0);assert.equal(a.getState().running,true);
console.log('PASS: start, double-start, keyboard movement, star scoring, persisted best, three collisions, game-over and restart');
