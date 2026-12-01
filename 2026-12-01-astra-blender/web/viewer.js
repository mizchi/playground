import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

function release(root) {
  const owned = new Set();
  root.traverse(o => {
    if (o.geometry) owned.add(o.geometry);
    if (o.skeleton) owned.add(o.skeleton);
    for (const m of [].concat(o.material || [])) {
      owned.add(m);
      for (const v of Object.values(m)) if (v?.isTexture) owned.add(v);
    }
  });
  for (const item of owned) item.dispose();
}

export class Viewer {
  constructor(canvas, onOrbit) {
    this.renderer = new THREE.WebGLRenderer({canvas, antialias:true, alpha:false});
    this.renderer.setPixelRatio(Math.min(devicePixelRatio,2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.02;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#e4e8dc');
    this.scene.fog = new THREE.FogExp2('#e4e8dc', .065);
    const room = new RoomEnvironment();
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(room,.035).texture;
    this.scene.environmentIntensity = .64;
    room.dispose();
    pmrem.dispose();
    this.camera = new THREE.OrthographicCamera(-1,1,1,-1,.01,60);
    this.camera.position.set(2,1.4,4);
    this.controls = new OrbitControls(this.camera,canvas);
    this.controls.enableDamping = false;
    this.controls.minZoom = .35;
    this.controls.maxZoom = 5;
    this.controls.maxPolarAngle = Math.PI * .93;
    this.controls.addEventListener('start',onOrbit);
    this.controls.addEventListener('change',()=>this.draw());
    this.scene.add(new THREE.HemisphereLight(0xfff2d9,0x9ca999,.95));
    const key = new THREE.DirectionalLight(0xffefd7,2.3);
    key.position.set(-2.5,4.5,3);
    key.castShadow = true;
    key.shadow.mapSize.set(1024,1024);
    Object.assign(key.shadow.camera,{left:-1.1,right:1.1,top:1.1,bottom:-1.1,near:.1,far:12});
    key.shadow.normalBias = .001;
    key.shadow.bias = -.00015;
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0xf2f9ff,1.3);
    rim.position.set(2.2,2,-3);
    this.scene.add(rim);
    this.floor = new THREE.Mesh(new THREE.PlaneGeometry(40,40),
      new THREE.MeshStandardMaterial({color:'#d9dfcf',roughness:1}));
    this.floor.rotation.x = -Math.PI/2;
    this.floor.receiveShadow = true;
    this.scene.add(this.floor);
    this.grid = new THREE.GridHelper(7,56,0x9ca998,0xb8c4b2);
    this.grid.material.transparent = true;
    this.grid.material.opacity = .42;
    this.grid.material.depthWrite = false;
    this.scene.add(this.grid);
    this.bounds = new THREE.Vector3(1,1,1);
    this.size = {width:1,height:1};
    this.observer = new ResizeObserver(([entry])=>{
      const {width,height} = entry.contentRect;
      if (width<=0 || height<=0) return;
      this.size = {width,height};
      this.renderer.setSize(width,height,false);
      this.projection();
      this.draw();
    });
    this.observer.observe(canvas.parentElement);
  }
  async load(path, meta, model, isCurrent) {
    const gltf = await new GLTFLoader().loadAsync(path);
    if (!isCurrent()) { release(gltf.scene); return false; }
    if (!gltf.animations.length) { release(gltf.scene); throw new Error('アニメーションがありません'); }
    if (this.root) {
      this.mixer.stopAllAction();
      this.mixer.uncacheRoot(this.asset);
      this.scene.remove(this.root);
      release(this.asset);
    }
    this.asset = gltf.scene;
    this.root = new THREE.Group();
    this.root.add(this.asset);
    const span = Math.max(...meta.size);
    this.root.scale.setScalar(1/span);
    this.root.position.fromArray(meta.center).multiplyScalar(-1/span);
    this.bounds.fromArray(meta.size).divideScalar(span);
    this.asset.traverse(o=>{
      if (o.isMesh) {
        o.castShadow = true;
        o.receiveShadow = true;
        if (o.isSkinnedMesh || o.morphTargetInfluences) o.frustumCulled = false;
      }
      // Bring the photometric glTF emitter into the viewer's unit-size studio.
      if (o.isSpotLight || o.isPointLight) o.intensity = Math.min(.38,o.intensity/(683*span*span));
    });
    this.scene.add(this.root);
    this.floor.position.y = -this.bounds.y/2-.006;
    this.grid.position.y = this.floor.position.y+.0006;
    const palette = {
      jelly: ['#283d4b','#142c39'], lamp: ['#63776f','#293f39'],
      fan: ['#b1b6a9','#6a796c'], poppy: ['#ccd4c3','#899882'],
    }[model.id] || ['#e4e8dc','#d9dfcf'];
    this.scene.background.set(palette[0]);
    this.scene.fog.color.set(palette[0]);
    this.floor.material.color.set(palette[1]);
    this.mixer = new THREE.AnimationMixer(this.asset);
    this.action = this.mixer.clipAction(gltf.animations[0]);
    this.action.setLoop(THREE.LoopOnce,1);
    this.action.clampWhenFinished = true;
    this.action.play();
    this.meta = meta;
    this.setView(model.angle);
    return true;
  }
  setFrame(frame) {
    if (!this.action) return;
    this.action.paused = false;
    this.mixer.setTime(Math.min(this.action.getClip().duration,(frame-1)/this.meta.fps));
    this.draw();
  }
  setView(direction) {
    this.camera.zoom = 1;
    this.controls.target.set(0,0,0);
    this.camera.position.fromArray(direction).normalize().multiplyScalar(3.5);
    this.camera.lookAt(this.controls.target);
    this.controls.update();
    this.projection();
    this.draw();
  }
  projection() {
    const aspect = this.size.width/this.size.height;
    const x = new THREE.Vector3(1,0,0).applyQuaternion(this.camera.quaternion);
    const y = new THREE.Vector3(0,1,0).applyQuaternion(this.camera.quaternion);
    const extent = axis=>Math.abs(axis.x)*this.bounds.x+Math.abs(axis.y)*this.bounds.y+Math.abs(axis.z)*this.bounds.z;
    const halfHeight = Math.max(extent(y)*1.22,extent(x)*1.16/aspect)/2;
    Object.assign(this.camera,{left:-halfHeight*aspect,right:halfHeight*aspect,top:halfHeight,bottom:-halfHeight});
    this.camera.updateProjectionMatrix();
  }
  draw() { this.renderer.render(this.scene,this.camera); }
}
