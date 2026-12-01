import * as T from 'three';
import {courses} from './course.js';

const vector=(x,y,z)=>new T.Vector3(x,y,z);
function solid(geometry,color){
  return new T.Mesh(geometry,new T.MeshStandardMaterial({color,roughness:.96}));
}
function ground(course){
  const geo=new T.PlaneGeometry(4800,4800,192,192);
  geo.rotateX(-Math.PI/2);
  const positions=geo.attributes.position;
  const colors=new Float32Array(positions.count*3),tint=new T.Color();
  // Spend most vertices in the playable kilometre; the distant skyline uses a coarser grid.
  const axis=value=>{
    const t=Math.abs(value)/2400;
    return Math.sign(value)*(t<.68?t/.68*550:550+1850*((t-.68)/.32)**1.35);
  };
  for(let i=0;i<positions.count;i++){
    const x=axis(positions.getX(i)),z=axis(positions.getZ(i)),h=course.height(x,z);
    positions.setX(i,x);positions.setZ(i,z);
    geo.attributes.uv.setXY(i,x/4800+.5,.5-z/4800);
    const steep=Math.hypot(course.height(x+3,z)-h,course.height(x,z+3)-h)/3;
    positions.setY(i,h);
    tint.setHex(course.color(x,z,h,steep)).toArray(colors,i*3);
  }
  geo.setAttribute('color',new T.BufferAttribute(colors,3));geo.computeVertexNormals();
  const texSize=256,bytes=new Uint8Array(texSize*texSize*4);
  let rng=course.seed^5491;
  const random=()=>((rng=(Math.imul(rng,1664525)+1013904223)>>>0)/2**32);
  const band=Array.from({length:32*32},random);
  function noise(u,v,freq){
    u*=freq;v*=freq;
    const i=Math.floor(u),j=Math.floor(v);
    const at=(a,b)=>band[(a%freq)+(b%freq)*32];
    let a=u-i,b=v-j;a*=a*(3-2*a);b*=b*(3-2*b);
    return T.MathUtils.lerp(T.MathUtils.lerp(at(i,j),at(i+1,j),a),T.MathUtils.lerp(at(i,j+1),at(i+1,j+1),a),b);
  }
  for(let j=0;j<texSize;j++)for(let i=0;i<texSize;i++){
    const u=i/texSize,v=j/texSize;
    const pattern=noise(u,v,4)*.43+noise(u,v,16)*.32+noise(u,v,32)*.15+random()*.10;
    const c=Math.round(110+pattern*145);
    bytes.set([c,c,c,255],(j*texSize+i)*4);
  }
  const texture=new T.DataTexture(bytes,texSize,texSize,T.RGBAFormat);
  texture.wrapS=texture.wrapT=T.RepeatWrapping;texture.repeat.set(48,48);
  texture.magFilter=T.LinearFilter;texture.minFilter=T.LinearMipmapLinearFilter;
  texture.generateMipmaps=true;texture.needsUpdate=true;
  return new T.Mesh(geo,new T.MeshStandardMaterial({vertexColors:true,roughness:1,map:texture}));
}
function place(group,geometry,color,x,y,z){
  const m=solid(geometry,color);m.position.set(x,y,z);group.add(m);return m;
}
function beam(group,a,b,width,color){
  const delta=b.clone().sub(a);
  const m=solid(new T.CylinderGeometry(width,width,delta.length(),7),color);
  m.position.copy(a).lerp(b,.5);m.quaternion.setFromUnitVectors(vector(0,1,0),delta.normalize());group.add(m);
}
function tower(scene,course){
  const obj=new T.Group(),dark=0x38494a,copper=0xa46c43;
  obj.position.set(course.beacon.x,course.height(course.beacon.x,course.beacon.z),course.beacon.z);
  for(const x of [-1,1])for(const z of [-1,1]){
    const foot=(course.height(course.beacon.x+10*x,course.beacon.z+10*z)-obj.position.y)/1.18;
    beam(obj,vector(10*x,foot-1.6,10*z),vector(4*x,58,4*z),1.5,dark);
    place(obj,new T.CylinderGeometry(2.5,3.2,3.6,8),0x727971,x*10,foot-.3,z*10);
    beam(obj,vector(9*x,8,z*9),vector(-6*x,35,6*z),.85,copper);
  }
  place(obj,new T.CylinderGeometry(9,10,3,8),dark,0,55,0);
  place(obj,new T.CylinderGeometry(4.5,4.5,9,8),0xffcf78,0,61,0).material.emissive.setHex(0xd07823);
  place(obj,new T.ConeGeometry(10,8,8),0x6c4433,0,69,0);
  const flag=place(obj,new T.BoxGeometry(12,5,.5),0xe56335,6,74,0);
  obj.scale.y=1.18;scene.add(obj);return flag;
}
function spring(scene,course){
  const {x,z}=course.spring, group=new T.Group();
  group.position.set(x,course.height(x,z),z);
  const water=solid(new T.CylinderGeometry(11,12,1.5,24),0x55b8ae);water.position.y=.45;group.add(water);
  const rock=new T.DodecahedronGeometry(1);
  for(let i=0;i<16;i++){
    const a=i*Math.PI/8,dx=12*Math.cos(a),dz=12*Math.sin(a);
    const b=place(group,rock,0x677c71,dx,course.height(x+dx,z+dz)-group.position.y+.6,dz);
    b.scale.set(2.5,1.7,2);b.rotation.y=a;
  }
  beam(group,vector(9,-1,0),vector(9,16,0),.45,0x514634);
  place(group,new T.BoxGeometry(6,3,.3),0xee9956,12,14,0);
  scene.add(group);
}
function landscapeProps(scene,course){
  let rng=course.seed^8821;
  const random=()=>((rng=(Math.imul(rng,1664525)+1013904223)>>>0)/4294967296);
  const rockGeo=new T.DodecahedronGeometry(1),treeGeo=new T.ConeGeometry(1,1,7);
  const count=1750,rock=new T.InstancedMesh(rockGeo,new T.MeshStandardMaterial({color:courses[course.preset].stone,flatShading:true}),count);
  const trees=new T.InstancedMesh(treeGeo,new T.MeshStandardMaterial({color:0x476b59,flatShading:true}),count);
  const crowns=new T.InstancedMesh(treeGeo,new T.MeshStandardMaterial({color:0x62826a,flatShading:true}),count);
  const trunks=new T.InstancedMesh(new T.CylinderGeometry(1,1.15,1,6),new T.MeshStandardMaterial({color:0x675747}),count);
  let nr=0,nt=0;
  const temp=new T.Object3D();
  for(let i=0;i<count;i++){
    const x=(random()-.5)*1900,z=(random()-.5)*1740,h=course.height(x,z);
    if(Math.hypot(x-course.spring.x,z-course.spring.z)<24||Math.hypot(x,z-course.beacon.z)<28)continue;
    const size=1.6+random()**2*6;
    temp.rotation.set(0,random()*6,0);
    if(course.preset==='alpine'&&h<114&&random()>.34){
      temp.position.set(x,h+size*.77,z);temp.scale.set(size*.15,size*1.7,size*.15);temp.updateMatrix();trunks.setMatrixAt(nt,temp.matrix);
      temp.position.y=h+size*1.95;temp.scale.set(size*1.18,size*2.95,size*1.18);temp.updateMatrix();trees.setMatrixAt(nt,temp.matrix);
      temp.position.y=h+size*3.1;temp.scale.set(size*.91,size*2.85,size*.91);temp.updateMatrix();crowns.setMatrixAt(nt++,temp.matrix);
    }else{
      temp.position.set(x,h+size*.2,z);temp.scale.set(size*1.45,size*.8,size);temp.updateMatrix();rock.setMatrixAt(nr++,temp.matrix);
    }
  }
  rock.count=nr;trunks.count=trees.count=crowns.count=nt;scene.add(rock,trees,crowns,trunks);
  // Cairns near the shoulder suggest traversable ground before the spring is visible.
  for(const [fraction,z] of [[.38,197],[.72,134],[.96,70]]){
    const x=course.spring.x*fraction,h=course.height(x,z);
    for(let i=0;i<3;i++)place(scene,rockGeo,0xc09e76,x,h+i*1.3,z).scale.set(3.8-i,.99,2.9-i*.6);
    beam(scene,vector(x,h,z),vector(x,h+7,z),.20,0x5a4a3c);
    place(scene,new T.BoxGeometry(3,1.6,.12),0xde8552,x+1.5,h+6,z);
  }
}
function explorer(scene){
  const person=new T.Group(),coat=0xca6137;
  place(person,new T.CapsuleGeometry(.47,.75,3,8),coat,0,1.79,0);
  place(person,new T.SphereGeometry(.37,10,8),0xc69771,0,2.7,-.04);
  place(person,new T.CylinderGeometry(.55,.60,.12,10),0x4f6151,0,2.86,0);
  place(person,new T.CylinderGeometry(.37,.46,.27,10),0x63765c,0,3.02,0);
  place(person,new T.BoxGeometry(.76,.88,.43),0x3d5953,0,1.83,.45);
  place(person,new T.CylinderGeometry(.45,.47,.14,10),0xe8ba71,0,2.30,.06);
  place(person,new T.BoxGeometry(.70,.12,.47),0xc59d64,0,1.78,.48);
  place(person,new T.CapsuleGeometry(.15,.52,3,7),0xb7ac8c,0,2.22,.50).rotation.z=Math.PI/2;
  const limbs=[];
  for(const side of [-1,1]){
    const arm=new T.Group();arm.position.set(side*.46,2.15,0);person.add(arm);
    place(arm,new T.CapsuleGeometry(.16,.34,3,8),coat,side*.09,-.30,0);
    place(arm,new T.SphereGeometry(.15,8,6),0xc69771,side*.10,-.65,-.04);
    const leg=new T.Group();leg.position.set(side*.24,1.18,0);person.add(leg);
    place(leg,new T.CapsuleGeometry(.17,.48,3,7),0x3c514e,0,-.42,0);
    place(leg,new T.BoxGeometry(.34,.30,.54),0x483d33,0,-.97,-.08);
    limbs.push({leg,arm,side});
  }
  const shadow=new T.Mesh(new T.CircleGeometry(1,28),new T.MeshBasicMaterial({color:0x233a29,transparent:true,opacity:.28,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-2}));
  shadow.scale.set(1.7,1.18,1);scene.add(shadow);
  person.scale.setScalar(2.0);scene.add(person);return {person,limbs,shadow};
}
export class TrailScene{
  constructor(canvas,course){
    this.canvas=canvas;this.course=course;
    this.renderer=new T.WebGLRenderer({canvas,antialias:true,powerPreference:'high-performance'});
    this.renderer.setPixelRatio(Math.min(devicePixelRatio,1.35));
    this.scene=new T.Scene();const atmosphere=courses[course.preset].sky;
    this.scene.background=new T.Color(atmosphere);this.scene.fog=new T.FogExp2(atmosphere,.00070);
    this.scene.add(new T.HemisphereLight(0xe4eff9,0xa9bea5,1.45));
    const sun=new T.DirectionalLight(0xffefdb,2.05);sun.position.set(-520,690,-160);this.scene.add(sun);
    this.scene.add(ground(course));landscapeProps(this.scene,course);spring(this.scene,course);
    this.flag=tower(this.scene,course);Object.assign(this,explorer(this.scene));
    this.camera=new T.PerspectiveCamera(61,1,.4,5800);
    this.lookPitch=0;
  }
  draw(run){
    const {scene,renderer,canvas,camera,course}=this;
    if(canvas.clientWidth!==this.width||canvas.clientHeight!==this.height){
      this.width=canvas.clientWidth;this.height=canvas.clientHeight;renderer.setSize(this.width,this.height,false);
      camera.aspect=this.width/Math.max(1,this.height);camera.updateProjectionMatrix();
    }
    const ground=course.height(run.x,run.z),sn=Math.sin(run.heading),cs=Math.cos(run.heading);
    this.person.position.set(run.x,ground+.15,run.z);this.person.rotation.y=-run.heading;
    for(const {leg,arm,side} of this.limbs){
      leg.rotation.x=side*Math.sin(run.distance*.42)*.45;arm.rotation.x=-leg.rotation.x*.75;
    }
    const dx=(course.height(run.x+1,run.z)-ground),dz=(course.height(run.x,run.z+1)-ground);
    this.shadow.position.set(run.x,ground+.34,run.z);
    this.shadow.quaternion.setFromUnitVectors(vector(0,0,1),vector(-dx,1,-dz).normalize());
    const offset=16,ex=run.x-sn*offset,ez=run.z+cs*offset;
    const ey=Math.max(ground+10,course.height(ex,ez)+7);
    camera.position.set(ex,ey,ez);
    // Keep the horizon and the near path in sight on both sides of the crest.
    const far=45;
    const slope=(course.height(run.x+sn*far,run.z-cs*far)-ground)/far;
    const tilt=Math.max(-.38,Math.min(.48,slope*.49))+.045+this.lookPitch;
    camera.lookAt(run.x+sn*far,ground+6.5+far*tilt,run.z-cs*far);
    if(run.finished){
      const end=course.beacon,alt=course.height(end.x,end.z);
      camera.position.set(end.x+79,alt+41,end.z+94);
      camera.lookAt(end.x,alt+36,end.z);
    }
    this.flag.rotation.y=Math.sin(run.seconds*2.4)*.12;
    renderer.render(scene,camera);
  }
}
