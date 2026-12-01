const bounds={left:-560,top:-495,width:1120,depth:963};
const px=(x,w)=>(x-bounds.left)/bounds.width*w;
const py=(z,h)=>(z-bounds.top)/bounds.depth*h;
export class TrailChart{
  constructor(canvas,course){
    this.canvas=canvas;this.course=course;
    this.base=document.createElement('canvas');this.base.width=canvas.width;this.base.height=canvas.height;
    const ctx=this.base.getContext('2d'),{width:w,height:h}=canvas;
    const img=ctx.createImageData(w,h);
    for(let j=0;j<h;j++)for(let i=0;i<w;i++){
      const x=bounds.left+i*bounds.width/w,z=bounds.top+j*bounds.depth/h;
      const height=course.height(x,z),dx=course.height(x+3,z)-height,dz=course.height(x,z+3)-height;
      const shade=Math.max(-35,Math.min(32,10*(dx+dz)));
      const line=Math.abs(height/14-Math.round(height/14))<Math.min(.17,.025+Math.hypot(dx,dz)*.027);
      const k=(line?-25:0)+shade;
      img.data.set([180+k+height*.055,192+k,156+k-height*.03,255],4*(j*w+i));
    }
    ctx.putImageData(img,0,0);
    ctx.font='14px monospace';ctx.fillStyle='#334b3c';ctx.fillText('N ↑',10,20);
  }
  draw(run){
    const ctx=this.canvas.getContext('2d'),{width:w,height:h}=this.canvas;
    const pt=p=>[px(p.x,w),py(p.z,h)];
    ctx.drawImage(this.base,0,0);
    const [gx,gy]=pt(this.course.beacon);
    ctx.fillStyle='#253f32';ctx.beginPath();ctx.moveTo(gx,gy-7);ctx.lineTo(gx-6,gy+6);ctx.lineTo(gx+6,gy+6);ctx.fill();
    if(run.springSeen){
      const [sx,sy]=pt(this.course.spring);
      ctx.fillStyle='#277c83';ctx.beginPath();ctx.arc(sx,sy,5,0,Math.PI*2);ctx.fill();
      ctx.font='bold 12px sans-serif';ctx.fillText('水場',sx+8,sy+4);
    }
    ctx.lineWidth=3;ctx.strokeStyle='#8c5032';ctx.beginPath();
    run.trail.forEach((p,i)=>i?ctx.lineTo(...pt(p)):ctx.moveTo(...pt(p)));ctx.lineTo(...pt(run));ctx.stroke();
    const [x,y]=pt(run);ctx.fillStyle='#d5683e';ctx.strokeStyle='#fff6d1';ctx.lineWidth=2;
    ctx.beginPath();ctx.arc(x,y,5.5,0,Math.PI*2);ctx.fill();ctx.stroke();
  }
}
