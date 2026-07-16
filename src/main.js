// Lab 5 starter — Tracking, anchors, and hands (WebXR AR).
//
// DEVICE ONLY. This needs an immersive-AR WebXR device: the Quest 3 browser or Android
// Chrome (ARCore). It will NOT run on a desktop, iPhone, or iPad — there the "AR" button
// reads "AR NOT SUPPORTED" and nothing starts.
//
// What already works (so something is live the moment you enter AR):
//   - an AR session (ARButton) requesting hit-test + optional plane/anchor/hand features
//   - a reticle that follows real surfaces via hit-test
//   - controllers and hands wired up, the anchor pose-update loop, and IndexedDB helpers
//
// The graded pieces I filled in (mirroring the README):
//   - task 1: visualize detected planes
//   - task 2: pinch (or trigger) to place an object and create a WebXR anchor
//   - task 3: persist anchors across reloads (IndexedDB), with a fallback
//   - task 4: hand-joint fingertip spheres

import * as THREE from 'three';
import { ARButton } from 'three/addons/webxr/ARButton.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { XRHandModelFactory } from 'three/addons/webxr/XRHandModelFactory.js';

const statusEl = document.getElementById('status');
const setStatus = (l) => (statusEl.textContent = Array.isArray(l) ? l.join('\n') : l);

// --- scene ------------------------------------------------------------------
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.01, 50);
camera.position.set(0, 1.6, 3);

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(devicePixelRatio);
renderer.setSize(innerWidth, innerHeight);
renderer.setClearAlpha(0); // transparent framebuffer so camera passthrough shows through in AR
renderer.xr.enabled = true;
document.body.appendChild(renderer.domElement);

document.body.appendChild(
  ARButton.createButton(renderer, {
    requiredFeatures: ['hit-test'],
    optionalFeatures: ['plane-detection', 'anchors', 'hand-tracking', 'local-floor'],
  }),
);

scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 1));
const controls = new OrbitControls(camera, renderer.domElement); // desktop preview only
controls.target.set(0, 1, -1);
controls.update();

// reticle driven by hit-test (works out of the box)
const reticle = new THREE.Mesh(
  new THREE.RingGeometry(0.06, 0.08, 32).rotateX(-Math.PI / 2),
  new THREE.MeshBasicMaterial({ color: 0x00ffaa }),
);
reticle.matrixAutoUpdate = false;
reticle.visible = false;
scene.add(reticle);

// --- input: controllers + hands --------------------------------------------
const controller0 = renderer.xr.getController(0);
const controller1 = renderer.xr.getController(1);
controller0.addEventListener('select', onTrigger);
controller1.addEventListener('select', onTrigger);
scene.add(controller0, controller1);

// getHand() gives you the tracked hand: its .joints update every frame when hand
// tracking is on, which is what pinch detection (task 2) reads. The VISUAL joint
// spheres are task 4 below.
const handFactory = new XRHandModelFactory();
const hands = [];
for (let i = 0; i < 2; i++) {
  const hand = renderer.xr.getHand(i);
  // task 4: draw the tracked joints as spheres at the headset's frame rate.
  hand.add(handFactory.createHandModel(hand, 'spheres'));
  scene.add(hand);
  hands.push(hand);
}

// --- anchors + persistence --------------------------------------------------
const trackedAnchors = []; // { anchor, mesh }
let persistedUuids = [];

const objGeo = new THREE.IcosahedronGeometry(0.06, 1);
const objMat = new THREE.MeshStandardMaterial({ color: 0xffaa33, flatShading: true });

// Give an anchor a visual. The render loop pose-updates every entry in trackedAnchors,
// so once you create an anchor (task 2) and call this, the object tracks the world.
function addAnchorVisual(anchor) {
  const mesh = new THREE.Mesh(objGeo, objMat);
  mesh.matrixAutoUpdate = false;
  scene.add(mesh);
  trackedAnchors.push({ anchor, mesh });
}

// IndexedDB key-value store, provided for task 3 (persist anchor UUIDs across reloads).
const DB = 'lab5';
const STORE = 'kv';
function openDb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function saveUuids(list) {
  const db = await openDb();
  const tx = db.transaction(STORE, 'readwrite');
  tx.objectStore(STORE).put(list, 'anchorUuids');
  return new Promise((r) => (tx.oncomplete = r));
}
async function loadUuids() {
  const db = await openDb();
  return new Promise((res) => {
    const tx = db.transaction(STORE, 'readonly');
    const rq = tx.objectStore(STORE).get('anchorUuids');
    rq.onsuccess = () => res(rq.result || []);
    rq.onerror = () => res([]);
  });
}

// --- placement --------------------------------------------------------------
let latestHit = null; // the current XRHitTestResult under the reticle
let localSpace = null;
let hitTestSource = null;
let placeCooldown = 0;

async function place() {
  if (!reticle.visible || !latestHit) return;
  const session = renderer.xr.getSession();

  // task 2: an anchor from the hit result tracks better than a raw pose.
  let anchor = null;
  try {
    anchor = await latestHit.createAnchor();
  } catch {
    anchor = null; // createAnchor unavailable — fall back below
  }

  if (!anchor) {
    // static fallback so placement still works without anchor support
    const mesh = new THREE.Mesh(objGeo, objMat);
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(reticle.matrix);
    scene.add(mesh);
    setStatus('placed (static — no anchor support)');
    return;
  }

  addAnchorVisual(anchor); // the render loop keeps its visual pinned each frame

  // task 3: persist the anchor's UUID so it survives a reload (device-dependent).
  if (session.persistAnchor) {
    try {
      const uuid = await session.persistAnchor(anchor);
      persistedUuids.push(uuid);
      await saveUuids(persistedUuids);
    } catch {
      /* persistence unavailable at runtime — the anchor still tracks this session */
    }
  }
  setStatus(`placed (${trackedAnchors.length} anchored)`);
}

function onTrigger() {
  place();
}

// task 2: a pinch is thumb-tip and index-finger-tip within ~2.5 cm. False when
// either joint is missing (hand not tracked).
function pinching(hand) {
  const thumb = hand.joints?.['thumb-tip'];
  const index = hand.joints?.['index-finger-tip'];
  if (!thumb || !index) return false;
  return thumb.position.distanceTo(index.position) < 0.025;
}

// --- plane detection viz ----------------------------------------------------
const planeMeshes = new Map(); // XRPlane -> Mesh
const planeMat = new THREE.MeshBasicMaterial({
  color: 0x3388ff,
  transparent: true,
  opacity: 0.25,
  side: THREE.DoubleSide,
});

// task 1: one translucent polygon per detected plane, posed by plane.planeSpace.
function updatePlanes(frame, refSpace) {
  const detected = frame.detectedPlanes;
  if (!detected) return;

  // drop meshes for planes that are no longer tracked
  for (const [plane, mesh] of planeMeshes) {
    if (!detected.has(plane)) {
      scene.remove(mesh);
      mesh.geometry.dispose();
      planeMeshes.delete(plane);
    }
  }

  for (const plane of detected) {
    const pose = frame.getPose(plane.planeSpace, refSpace);
    if (!pose) continue;

    let mesh = planeMeshes.get(plane);
    if (!mesh) {
      mesh = new THREE.Mesh(new THREE.BufferGeometry(), planeMat);
      mesh.matrixAutoUpdate = false;
      scene.add(mesh);
      planeMeshes.set(plane, mesh);
    }

    // rebuild the polygon only when the plane actually changes shape
    if (!mesh.geometry.getAttribute('position') || mesh.userData.changed !== plane.lastChangedTime) {
      const pts = [];
      for (const p of plane.polygon) pts.push(p.x, p.y, p.z);
      mesh.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      mesh.geometry.setIndex(fanIndices(plane.polygon.length));
      mesh.userData.changed = plane.lastChangedTime;
    }

    mesh.matrix.fromArray(pose.transform.matrix);
  }
}

// Triangulate an n-point convex ring as a fan (0,1,2), (0,2,3), ... — for task 1.
function fanIndices(n) {
  const idx = [];
  for (let i = 1; i < n - 1; i++) idx.push(0, i, i + 1);
  return idx;
}

// --- session lifecycle ------------------------------------------------------
renderer.xr.addEventListener('sessionstart', async () => {
  const session = renderer.xr.getSession();
  const viewerSpace = await session.requestReferenceSpace('viewer');
  localSpace = await session.requestReferenceSpace('local');
  hitTestSource = await session.requestHitTestSource({ space: viewerSpace });

  persistedUuids = await loadUuids();
  // task 3: bring back anchors saved in a previous session.
  if (session.restorePersistedAnchor) {
    for (const uuid of persistedUuids) {
      try {
        const anchor = await session.restorePersistedAnchor(uuid);
        addAnchorVisual(anchor);
      } catch {
        /* this uuid is no longer restorable on this device — skip it */
      }
    }
  }

  setStatus('Session started. Aim at a surface; trigger or pinch to place.');
});

renderer.xr.addEventListener('sessionend', () => {
  hitTestSource = null;
  localSpace = null;
  reticle.visible = false;
});

// --- render loop ------------------------------------------------------------
renderer.setAnimationLoop((time, frame) => {
  if (frame && hitTestSource && localSpace) {
    // hit-test -> reticle (works)
    const results = frame.getHitTestResults(hitTestSource);
    if (results.length) {
      latestHit = results[0];
      const pose = latestHit.getPose(localSpace);
      reticle.visible = true;
      reticle.matrix.fromArray(pose.transform.matrix);
    } else {
      latestHit = null;
      reticle.visible = false;
    }

    // keep every placed anchor's visual glued to its world pose (works once task 2 places one)
    for (const t of trackedAnchors) {
      const pose = frame.getPose(t.anchor.anchorSpace, localSpace);
      if (pose) {
        t.mesh.visible = true;
        t.mesh.matrix.fromArray(pose.transform.matrix);
      } else {
        t.mesh.visible = false;
      }
    }

    // pinch -> place (debounced), active once task 2's pinching() is implemented
    placeCooldown = Math.max(0, placeCooldown - 1);
    if (placeCooldown === 0) {
      for (const hand of hands) {
        if (pinching(hand)) {
          place();
          placeCooldown = 45; // ~0.75 s at 60fps
          break;
        }
      }
    }

    updatePlanes(frame, localSpace);
  }

  renderer.render(scene, camera);
});

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});
