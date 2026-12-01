import { WORLD_SIZE } from './mesh.js';

const bound=(v,min,max)=>Math.max(min,Math.min(max,v));

function drawRelief(canvas,field,window,preset,contours) {
  const {width:w,height:h}=canvas, ctx=canvas.getContext('2d');
  const image=ctx.createImageData(w,h);
  const dx=window.width/w, dz=window.height/h;
  const heights=new Float32Array((w+1)*(h+1));
  for(let j=0;j<=h;j++)for(let i=0;i<=w;i++)
    heights[j*(w+1)+i]=field.height(window.x+i*dx,window.z+j*dz);
  for(let j=0;j<h;j++)for(let i=0;i<w;i++) {
    const n=j*(w+1)+i, s=heights[n];
    const sx=(heights[n+1]-s)/dx, sz=(heights[n+w+1]-s)/dz;
    const shade=bound(.88+(sx*.8+sz*.55)/Math.hypot(sx,sz,1),.48,1.27);
    const sea=preset==='volcanic'&&s<0;
    const rgb=sea?0x59878b:field.color(window.x+i*dx,window.z+j*dz,s,Math.hypot(sx,sz));
    const line=contours&&!sea&&Math.abs(s/200-Math.round(s/200))<.046;
    const k=sea?1:shade*(line?.79:1);
    const p=(j*w+i)*4;
    image.data.set([(rgb>>16)*k,((rgb>>8)&255)*k,(rgb&255)*k,255],p);
  }
  ctx.putImageData(image,0,0);
}

export function thumbnail(canvas,field,preset) {
  drawRelief(canvas,field,{x:-13000,z:-10500,width:26000,height:21000},preset,false);
}

export class ReliefMap {
  constructor(canvas){
    this.canvas=canvas;
    this.base=document.createElement('canvas');
  }
  draw(field,preset,x,z,span){
    const global=span===WORLD_SIZE;
    const w=256,h=global?256:144;
    // Recenter the local chart after crossing 4 km, keeping clicks and continuous motion inexpensive.
    const depth=span*h/w;
    const cx=global?0:bound(Math.round(x/4000)*4000,-WORLD_SIZE/2+span/2,WORLD_SIZE/2-span/2);
    const cz=global?0:bound(Math.round(z/4000)*4000,-WORLD_SIZE/2+depth/2,WORLD_SIZE/2-depth/2);
    const key=[preset,span,cx,cz].join('/');
    const area={x:cx-span/2,z:cz-depth/2,width:span,height:depth};
    if(this.key!==key||this.field!==field){
      this.base.width=w;this.base.height=h;
      drawRelief(this.base,field,area,preset,!global);
      this.canvas.width=w;this.canvas.height=h;this.key=key;this.field=field;
    }
    this.area=area;
    const ctx=this.canvas.getContext('2d');
    ctx.drawImage(this.base,0,0);
    const px=bound((x-area.x)/span*w,0,w),py=bound((z-area.z)/depth*h,0,h);
    ctx.strokeStyle='#fcf5dfe0';ctx.lineWidth=.6;
    ctx.beginPath();ctx.moveTo(px,0);ctx.lineTo(px,h);ctx.moveTo(0,py);ctx.lineTo(w,py);ctx.stroke();
    ctx.fillStyle='#d86229';ctx.strokeStyle='#fff8e5';ctx.lineWidth=2;
    ctx.beginPath();ctx.arc(bound(px,4,w-4),bound(py,4,h-4),4,0,Math.PI*2);ctx.fill();ctx.stroke();
    const bar=global?128000:10000;
    const len=bar/span*w;
    ctx.fillStyle='#203b36ca';ctx.fillRect(4,h-20,len+12,16);
    ctx.fillStyle='#fffbe7';ctx.font='9px monospace';ctx.fillText(bar/1000+' km',10,h-10);
    ctx.fillRect(10,h-8,len,1);
  }
  point(u,v){return [this.area.x+u*this.area.width,this.area.z+v*this.area.height];}
}
