import * as THREE from 'three';
import { buildTile, GRID, selectTiles, WORLD_SIZE } from './mesh.js';

const skyColors = { alpine: [0xacc9da, 0x548ab3], canyon: [0xdfcdb7,0x83a5bc], volcanic: [0xb9d5dc,0x5a97ba] };
const lodColors = [0x518e70,0x8eae70,0xcbc078,0xdeaa6d,0xce875b,0xb0796d,0x9b7791,0x897f9c,0x7181a1,0x657d9d,0x5e728b];

function diagnosticMaterial(color,level){
  return new THREE.ShaderMaterial({
    uniforms:{base:{value:new THREE.Color(color)},stepSize:{value:1000 * 2**level / GRID}},
    vertexShader:`varying vec2 uvGrid;varying vec3 terrainNormal;uniform float stepSize;
      void main(){uvGrid=position.xz/stepSize;terrainNormal=normal;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader:`varying vec2 uvGrid;varying vec3 terrainNormal;uniform vec3 base;
      void main(){vec2 w=max(fwidth(uvGrid),.0001);
        vec2 a=abs(fract(uvGrid+.5)-.5)/w;
        float line=(1.-smoothstep(0.,1.,min(a.x,a.y)))*(1.-smoothstep(.4,1.5,max(w.x,w.y)));
        vec3 n=normalize(terrainNormal);
        vec3 c=base*(.65+.35*max(0.,dot(n,normalize(vec3(-.6,.8,.3)))));
        gl_FragColor=vec4(c*(1.-line*.44),1.);
        #include <colorspace_fragment>
      }`
  });
}
const fragmentNoise = `
float hash2(vec2 p) {
  vec3 v = fract(p.xyx * .1031);
  v += dot(v, v.yzx + 33.33);
  return fract((v.x + v.y) * v.z);
}
float noise2(vec2 p) {
  vec2 a=floor(p), b=fract(p);
  b=b*b*(3.-2.*b);
  return mix(mix(hash2(a),hash2(a+vec2(1,0)),b.x),mix(hash2(a+vec2(0,1)),hash2(a+1.),b.x),b.y);
}`;

function groundMaterial(atmosphere) {
  return new THREE.ShaderMaterial({
    vertexColors:true,
    uniforms:{ ...atmosphere, canyon:{value:0}, island:{value:0}, origin:{value:new THREE.Vector2()} },
    vertexShader:`attribute float horizon;
      varying vec3 tint,normalLand,point;
      varying float shade,depth;
      uniform vec2 origin;
      void main(){
        vec4 p=modelMatrix*vec4(position,1.);
        point=vec3(p.x+origin.x,p.y,p.z+origin.y);
        normalLand=normal; tint=color; shade=horizon;
        vec4 mv=viewMatrix*p; depth=-mv.z; gl_Position=projectionMatrix*mv;
      }`,
    fragmentShader:`varying vec3 tint,normalLand,point;
      varying float shade,depth;
      uniform float canyon,island;
      uniform vec3 haze;
      `+fragmentNoise+`
      void main(){
        vec3 n=normalize(normalLand);
        vec3 sun=normalize(vec3(-.71,.72,-.43));
        vec2 xy=point.xz;
        float broad=noise2(xy*.0017), fleck=noise2(xy*.015);
        vec2 strata=vec2(xy.x*.006+xy.y*.003,xy.y*.004-xy.x*.002+point.y*.009);
        float rock=noise2(strata+1.8*broad);
        float resolved=1.-smoothstep(18.,70.,length(fwidth(xy)));
        float textureDetail=(broad-.5)*.24+(fleck-.5)*.24*resolved+(rock-.5)*.32;
        // Perturb the lighting normal with image-space derivatives of a metre-scale relief.
        // The geometry and silhouette stay on the sampled height field.
        float displacement=32.*broad+12.*rock+8.*fleck*resolved;
        vec3 dx=dFdx(point),dy=dFdy(point);
        vec3 ax=cross(dy,n),ay=cross(n,dx);
        float det=dot(dx,ax);
        vec3 gradient=(ax*dFdx(displacement)+ay*dFdy(displacement))*sign(det)/max(abs(det),.001);
        vec3 detailNormal=normalize(n-clamp(gradient,vec3(-.7),vec3(.7)));
        float light=max(0.,dot(detailNormal,sun))*shade;
        float steep=1.-n.y;
        float alpine=1.-max(island,canyon);
        float snow=smoothstep(1750.,2300.,point.y);
        float outcrop=smoothstep(.34,.61,steep+.30*broad+.14*rock)*snow*alpine;
        vec3 surface=mix(tint,vec3(.16,.17,.17)*(.69+.58*rock),outcrop*.9);
        float bed=point.y+28.*noise2(xy*.00043)+14.*broad;
        float layer=(smoothstep(.1,.9,sin(bed*.076))-.5)*.22+(rock-.5)*.22+sin(bed*.027)*.11;
        vec3 land=surface*(vec3(.29,.36,.43)+vec3(1.12,1.03,.86)*light)
          * (1.+textureDetail+layer*canyon);
        if(island>.5 && point.y<0.){
          vec3 lagoon=mix(vec3(.26,.49,.39),vec3(.015,.12,.16),smoothstep(1.,145.,-point.y));
          land=lagoon*(.85+fleck*.17);
        }
        float fog=1.-exp(-pow(max(0.,depth)*mix(.000020,.000013,island),2.10));
        gl_FragColor=vec4(mix(land,haze,fog*.98),1.);
        #include <colorspace_fragment>
      }`
  });
}

const horizonSamples=[400,1400,4000];
function bufferFor(tile,field) {
  const data=buildTile(tile,field);
  const geo=new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.BufferAttribute(data.positions,3));
  geo.setAttribute('normal',new THREE.BufferAttribute(data.normals,3));
  geo.setAttribute('color',new THREE.BufferAttribute(data.colors,3));
  const shade=new Float32Array(data.positions.length/3);
  for(let i=0;i<shade.length;i++){
    const p=i*3, x=tile.x+data.positions[p], z=tile.z+data.positions[p+2], h=data.positions[p+1];
    let slope=0;
    for(const d of horizonSamples){
      slope=Math.max(slope,(field.height(x-d*.855,z-d*.519)-h)/d);
    }
    shade[i]=1-THREE.MathUtils.smoothstep(slope,.66,.97)*.74;
  }
  geo.setAttribute('horizon',new THREE.BufferAttribute(shade,1));
  geo.setIndex(new THREE.BufferAttribute(data.indices,1));
  geo.computeBoundingSphere();
  return geo;
}

export class Landscape {
  constructor(canvas) {
    this.renderer=new THREE.WebGLRenderer({canvas, antialias:true, powerPreference:'high-performance'});
    this.renderer.setPixelRatio(Math.min(devicePixelRatio,1.6));
    this.camera=new THREE.PerspectiveCamera(43,1,35,125000);
    this.scene=new THREE.Scene();
    this.atmosphere={haze:{value:new THREE.Color()}, zenith:{value:new THREE.Color()}};
    this.ground=groundMaterial(this.atmosphere);
    this.lodMaterials=lodColors.map(diagnosticMaterial);
    this.sky=new THREE.Mesh(new THREE.SphereGeometry(100000,48,24),new THREE.ShaderMaterial({
      uniforms:this.atmosphere,side:THREE.BackSide,depthWrite:false,
      vertexShader:`varying vec3 dir;void main(){dir=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
      fragmentShader:`uniform vec3 haze,zenith; varying vec3 dir;void main(){
        float y=normalize(dir).y;
        gl_FragColor=vec4(mix(haze,zenith,smoothstep(-.035,.74,y)),1.);
        #include <colorspace_fragment>
      }`
    }));
    this.sky.renderOrder=-2;
    this.water=new THREE.Mesh(new THREE.PlaneGeometry(WORLD_SIZE,WORLD_SIZE),new THREE.ShaderMaterial({
      transparent:true,depthWrite:false,uniforms:{...this.atmosphere,origin:this.ground.uniforms.origin},
      vertexShader:`varying vec2 site; varying float depth;uniform vec2 origin;
        void main(){vec4 p=modelMatrix*vec4(position,1.); site=p.xz+origin;
          vec4 mv=viewMatrix*p; depth=-mv.z; gl_Position=projectionMatrix*mv;}`,
      fragmentShader:`varying vec2 site; varying float depth; uniform vec3 haze;
        `+fragmentNoise+`
        void main(){float w=noise2(site*vec2(.004,.019));
          vec3 ocean=mix(vec3(.014,.15,.19),vec3(.12,.31,.33),w*.8);
          float fog=1.-exp(-pow(max(0.,depth)*.000013,2.10));
          gl_FragColor=vec4(mix(ocean,haze,fog),.33+fog*.65);
          #include <colorspace_fragment>
        }`
    }));
    this.water.rotation.x=-Math.PI/2;
    this.scene.add(this.sky,this.water);
    this.tiles=new Map();this.diagnostic=false;
    this.stats={};
  }
  select(field,preset) {
    this.field=field;
    this.preset=preset;
    for(const {mesh} of this.tiles.values()){this.scene.remove(mesh);mesh.geometry.dispose();}
    this.tiles.clear();
    this.cell='';
    const [horizon,top]=skyColors[preset];
    this.atmosphere.haze.value.setHex(horizon);
    this.atmosphere.zenith.value.setHex(top);
    this.ground.uniforms.canyon.value=Number(preset==='canyon');
    this.ground.uniforms.island.value=Number(preset==='volcanic');
  }
  setLOD(enabled){
    this.diagnostic=enabled;
    for(const {tile,mesh} of this.tiles.values()) mesh.material=this.materialFor(tile);
  }
  materialFor(tile){
    return this.diagnostic ? this.lodMaterials[Math.round(Math.log2(tile.size/1000))%lodColors.length] : this.ground;
  }
  sync(x,z){
    const ax=Math.round(x/250)*250, az=Math.round(z/250)*250;
    const cell=ax+'/'+az;
    if(this.cell===cell)return;
    const start=performance.now();
    const wanted=selectTiles(ax,az);
    const keys=new Set(wanted.map(t=>t.key));
    for(const [key,{mesh}] of this.tiles){
      if(keys.has(key))continue;
      this.scene.remove(mesh);mesh.geometry.dispose();this.tiles.delete(key);
    }
    let built=0;
    for(const tile of wanted){
      if(this.tiles.has(tile.key))continue;
      const mesh=new THREE.Mesh(bufferFor(tile,this.field),this.materialFor(tile));
      this.tiles.set(tile.key,{tile,mesh});this.scene.add(mesh);built++;
    }
    this.cell=cell;
    this.stats={...this.stats,tiles:wanted.length, residentTriangles:[...this.tiles.values()].reduce((sum,t)=>sum+t.mesh.geometry.index.count/3,0),
      spacing:Math.min(...wanted.map(t=>t.size/GRID)),built,buildMs:performance.now()-start};
  }
  render(state) {
    const {x,z,yaw,pitch,range}=state;
    const {renderer,camera,field}=this;
    this.sync(x,z);
    this.ground.uniforms.origin.value.set(x,z);
    for(const {tile,mesh} of this.tiles.values())mesh.position.set(tile.x-x,0,tile.z-z);
    const ground=field.height(x,z);
    const centerHeight=Math.max(this.preset==='volcanic'?0:-Infinity,ground);
    const radius=range*Math.cos(pitch);
    const ex=Math.sin(yaw)*radius,ez=Math.cos(yaw)*radius;
    // Keep terrain between the eye and the focal point below the sight line.
    let eyeHeight=centerHeight+Math.sin(pitch)*range;
    for(const t of [.30,.50,.70,.86,1]){
      const surface=field.height(x+ex*t,z+ez*t);
      const clearance=140+range*.014;
      eyeHeight=Math.max(eyeHeight,centerHeight+(surface-centerHeight)/t+clearance);
    }
    camera.position.set(ex,eyeHeight,ez);
    // The island coast is below the crater. Include the near shore in the overview.
    const framing=this.preset==='volcanic'?range*.060:0;
    camera.lookAt(0,centerHeight-framing,0);
    this.sky.position.copy(camera.position);
    this.water.position.set(-x,0,-z);
    this.water.visible=this.preset==='volcanic'&&!this.diagnostic;
    const {clientWidth:w,clientHeight:h}=renderer.domElement;
    if(w!==this.width||h!==this.height){
      this.width=w;this.height=h;renderer.setSize(w,h,false);
      camera.aspect=w/Math.max(h,1);camera.updateProjectionMatrix();
    }
    renderer.render(this.scene,camera);
    // Count submitted ground triangles with the actual camera frustum. Sky and water are separate draws.
    const frustum=new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse));
    let triangles=0;
    for(const {mesh} of this.tiles.values()) if(frustum.intersectsObject(mesh))triangles+=mesh.geometry.index.count/3;
    Object.assign(this.stats,{height:ground,triangles,totalDrawn:renderer.info.render.triangles});
    return this.stats;
  }
}
