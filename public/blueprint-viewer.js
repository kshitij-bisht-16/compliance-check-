import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export function createViewer(canvas, onSelect) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.localClippingEnabled = true;
  const scene = new THREE.Scene(); scene.background = new THREE.Color('#eef1f5');
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8b95a6, 2));
  const light = new THREE.DirectionalLight(0xffffff, 2); light.position.set(10, 20, 5); scene.add(light);
  const camera = new THREE.OrthographicCamera(-10, 10, 10, -10, .01, 10000);
  const controls = new OrbitControls(camera, canvas); controls.enableDamping = true;
  let group = new THREE.Group(), extent = 10, centre = new THREE.Vector3(), mode = 'iso', cut = null;
  let dimensionGroup = new THREE.Group(), showDimensions = false, pointerStart = null;
  const raycaster = new THREE.Raycaster();
  canvas.addEventListener('pointerdown', e => { pointerStart = [e.clientX, e.clientY]; });
  canvas.addEventListener('pointerup', e => {
    if (!pointerStart || Math.hypot(e.clientX - pointerStart[0], e.clientY - pointerStart[1]) > 5) return;
    const rect = canvas.getBoundingClientRect();
    raycaster.setFromCamera(new THREE.Vector2((e.clientX - rect.left) / rect.width * 2 - 1, -(e.clientY - rect.top) / rect.height * 2 + 1), camera);
    const hit = raycaster.intersectObjects(group.children).find(h => h.object.userData.wallId && (cut == null || h.point.y <= cut));
    if (hit) {
      group.children.filter(o => o.isMesh).forEach(o => o.material.color.set(o.userData.wallId === hit.object.userData.wallId ? '#eeb46a' : '#cbd7e3'));
      onSelect?.(hit.object.userData.wallId);
    }
  });
  scene.add(group);
  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight; if (!w || !h) return;
    renderer.setSize(w, h, false);
    const aspect = w / h, half = extent * .55;
    camera.left = -half * Math.max(1, aspect); camera.right = -camera.left;
    camera.top = half * Math.max(1, 1 / aspect); camera.bottom = -camera.top;
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(canvas);
  renderer.setAnimationLoop(() => { if (canvas.getClientRects().length) { controls.update(); renderer.render(scene, camera); } });
  function view(next) {
    mode = next;
    camera.up.set(0, 1, 0);
    const direction = mode === 'top' ? new THREE.Vector3(0, 1, 0) : mode === 'front' ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 1, 1);
    if (mode === 'top') camera.up.set(0, 0, -1);
    camera.position.copy(centre).addScaledVector(direction, extent * 2);
    controls.target.copy(centre); camera.zoom = 1; camera.lookAt(centre); controls.update(); resize();
  }
  function section(height) {
    cut = height;
    renderer.clippingPlanes = height == null ? [] : [new THREE.Plane(new THREE.Vector3(0, -1, 0), height)];
  }
  function build(model) {
    const G = window.BlueprintGeometry, issues = G.validate(model);
    if (issues.length) throw new Error(issues.join('\n'));
    scene.remove(group);
    group.traverse(o => { o.geometry?.dispose(); if (o.material) { o.material.map?.dispose(); o.material.dispose(); } });
    group = new THREE.Group(); scene.add(group);
    const s = model.metresPerPixel;
    for (const wall of model.walls) {
      const ax = wall.a[0] * s, az = wall.a[1] * s;
      const angle = Math.atan2(wall.b[1] - wall.a[1], wall.b[0] - wall.a[0]);
      for (const part of G.segments(wall, model.openings.filter(o => o.wallId === wall.id), s)) {
        const length = part.end - part.start, mid = (part.start + part.end) / 2;
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(length, part.top - part.bottom, wall.thickness), new THREE.MeshStandardMaterial({ color: '#cbd7e3', roughness: .95, side: THREE.DoubleSide }));
        mesh.position.set(ax + Math.cos(angle) * mid, (part.top + part.bottom) / 2, az + Math.sin(angle) * mid);
        mesh.rotation.y = -angle; mesh.userData.wallId = wall.id; group.add(mesh);
        const edge = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry), new THREE.LineBasicMaterial({ color: '#29455e' }));
        edge.position.copy(mesh.position); edge.rotation.copy(mesh.rotation); group.add(edge);
      }
    }
    const box = new THREE.Box3().setFromObject(group); box.getCenter(centre);
    const size = box.getSize(new THREE.Vector3()); extent = Math.max(size.x, size.y, size.z, 1) * 1.3;
    dimensionGroup = new THREE.Group(); dimensionGroup.visible = showDimensions; group.add(dimensionGroup);
    for (const wall of model.walls) {
      const label = document.createElement('canvas'); label.width = 256; label.height = 64;
      const ctx = label.getContext('2d'); ctx.fillStyle = '#f7fafc'; ctx.fillRect(0, 0, 256, 64);
      ctx.fillStyle = '#15324a'; ctx.font = '30px monospace'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText((G.distance(wall.a, wall.b) * s).toFixed(3) + ' m', 128, 32);
      const texture = new THREE.CanvasTexture(label); texture.colorSpace = THREE.SRGBColorSpace;
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false }));
      sprite.position.set((wall.a[0] + wall.b[0]) * s / 2, wall.height + .25, (wall.a[1] + wall.b[1]) * s / 2);
      sprite.scale.set(extent * .13, extent * .0325, 1); dimensionGroup.add(sprite);
    }
    section(cut); view(mode);
  }
  return { build, view, section, resize, dimensions: on => { showDimensions = on; dimensionGroup.visible = on; } };
}
