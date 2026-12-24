/**
 * ==============================================================================
 * MyoMotion — Real-Time 3D Sculpted Anatomical Upper-Limb & Wrist Engine
 * ==============================================================================
 * Powers both:
 *   1. Active Rehab Dashboard (Bicep Curl 1-DoF + Wrist Curl 1-DoF Sagittal)
 *   2. Login Screen Seamless Full-Bleed 3D Cinema Backdrop
 *
 * Features:
 *   - Organic sculpted Shoulder, Upper Arm (Humerus), dynamic Biceps Brachii
 *     muscle belly, Elbow joint capsule, dual-bone Forearm (Radius/Ulna),
 *     dynamic Forearm Flexor muscle belly, Wrist carpal joint, and sculpted
 *     Anatomical Hand (Palm, Thenar pad, Thumb, 4 graduated curled fingers +
 *     clinical rehab grip bar + forearm bench support in Wrist mode)
 *   - Live MyoWare 2.0 sEMG neuromuscular heatmap & radial muscle contraction
 *   - Calibrated 3D ROM target limit vectors (MIN/MAX Elbow, BOTTOM/TOP Wrist)
 *   - Smooth 60 FPS lerped articulation, camera choreography & drag-to-orbit
 *   - Graceful high-precision 2D anatomical canvas fallback if WebGL unavailable
 * ==============================================================================
 */

class ArmKinematicsRenderer {
  constructor(targetId, options = {}) {
    this.host = typeof targetId === "string" ? document.getElementById(targetId) : targetId;
    if (!this.host) return;

    this.variant = options.variant || "dashboard"; // "dashboard" | "cinema"
    this.mode = options.mode || "elbow";           // "elbow" | "wrist"
    this.paused = false;
    this.demoMode = false;
    this.disposed = false;

    // Live telemetry targets
    this.targetElbowAngle = 22.0;
    this.targetWristPitch = 0.0;
    this.targetEmgPercent = 0.0;

    // Calibrated ROM boundaries
    this.elbowMinAngle = 0.0;
    this.elbowMaxAngle = 120.0;
    this.wristBottomPitch = -40.0;
    this.wristTopPitch = 40.0;

    // Smoothed states (60 FPS interpolation)
    this.currentElbowAngle = 22.0;
    this.currentWristPitch = 0.0;
    this.currentEmgPercent = 0.0;

    // Smooth mode transition blend (0 = elbow posture, 1 = wrist posture)
    this.modeBlend = this.mode === "wrist" ? 1.0 : 0.0;
    this.targetModeBlend = this.modeBlend;

    // Camera orbit / parallax
    this.orbitYaw = this.variant === "cinema" ? -0.32 : -0.20;
    this.orbitPitch = this.variant === "cinema" ? 0.12 : 0.10;
    this.targetYaw = this.orbitYaw;
    this.targetPitch = this.orbitPitch;
    this.scrollProgress = 0;
    this.dragging = false;
    this.lastPtrX = 0;
    this.lastPtrY = 0;
    this.clock = 0;

    // Detect reduced motion preference
    this.reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    // Try WebGL Three.js first; fallback cleanly to sculpted 2D anatomical renderer
    this.useWebGL = false;
    if (window.THREE && this._canCreateWebGL()) {
      try {
        this._initThree();
        this._buildUpperLimb();
        this._buildBenchAndGuides();
        this._buildParticles();
        this._bindEvents();
        this.applyTheme();
        this.useWebGL = true;
      } catch (e) {
        console.warn("[MyoMotion 3D] Falling back to 2D anatomical renderer:", e);
        this.useWebGL = false;
      }
    }

    if (!this.useWebGL) {
      this._initFallback2D();
    }

    this._startLoop();
  }

  _isDark() {
    return document.body.classList.contains("dark") || document.documentElement.classList.contains("dark");
  }

  _canCreateWebGL() {
    try {
      const c = document.createElement("canvas");
      return !!(window.WebGLRenderingContext && (c.getContext("webgl2") || c.getContext("webgl")));
    } catch (e) {
      return false;
    }
  }

  // ============================================================================
  // PUBLIC API (100% compatible with existing app.js)
  // ============================================================================
  setMode(newMode) {
    this.mode = String(newMode || "elbow").toLowerCase() === "wrist" ? "wrist" : "elbow";
    this.targetModeBlend = this.mode === "wrist" ? 1.0 : 0.0;
    if (this.variant === "dashboard") {
      this.targetYaw = this.mode === "wrist" ? -0.26 : -0.22;
      this.targetPitch = this.mode === "wrist" ? 0.14 : 0.10;
    }
    this._updateGuideVectors();
  }

  setElbowLimits(minDeg, maxDeg) {
    if (typeof minDeg === "number") this.elbowMinAngle = minDeg;
    if (typeof maxDeg === "number") this.elbowMaxAngle = maxDeg;
    this._updateGuideVectors();
  }

  setWristLimits(bottomDeg, topDeg) {
    if (typeof bottomDeg === "number") this.wristBottomPitch = bottomDeg;
    if (typeof topDeg === "number") this.wristTopPitch = topDeg;
    this._updateGuideVectors();
  }

  setDemoMode(enabled) {
    this.demoMode = !!enabled;
  }

  setPaused(paused) {
    this.paused = !!paused;
  }

  setScrollProgress(p) {
    this.scrollProgress = Math.max(0, Math.min(1, Number(p) || 0));
  }

  resetCamera() {
    this.targetYaw = this.mode === "wrist" ? -0.24 : -0.20;
    this.targetPitch = this.mode === "wrist" ? 0.12 : 0.10;
  }

  updateData(telemetry) {
    if (!telemetry) return;
    if (telemetry.mode && telemetry.mode !== "idle") {
      const m = telemetry.mode.toLowerCase() === "wrist" ? "wrist" : "elbow";
      if (m !== this.mode) this.setMode(m);
    }
    if (typeof telemetry.angle === "number") {
      this.targetElbowAngle = Math.max(0, Math.min(150, telemetry.angle));
    }
    if (typeof telemetry.elbow_min === "number") {
      this.elbowMinAngle = telemetry.elbow_min;
    }
    if (typeof telemetry.elbow_max === "number") {
      this.elbowMaxAngle = telemetry.elbow_max;
    }
    if (typeof telemetry.pitch === "number") {
      this.targetWristPitch = Math.max(-90, Math.min(90, telemetry.pitch));
    }
    if (typeof telemetry.bottom === "number") {
      this.wristBottomPitch = telemetry.bottom;
    }
    if (typeof telemetry.top === "number") {
      this.wristTopPitch = telemetry.top;
    }
    if (typeof telemetry.percent === "number") {
      this.targetEmgPercent = Math.max(0, Math.min(150, telemetry.percent));
    }
    this._updateGuideVectors();
  }

  // Smooth biofeedback color interpolation: Calm Teal (0%) -> Warm Gold (50%) -> Terracotta Copper (100%)
  _muscleHexAndRgb(percent) {
    const norm = Math.max(0, Math.min(1.0, percent / 100.0));
    let r, g, b;
    if (norm < 0.5) {
      const t = norm * 2;
      r = Math.round(56 + t * (224 - 56));
      g = Math.round(178 + t * (161 - 178));
      b = Math.round(154 + t * (58 - 154));
    } else {
      const t = (norm - 0.5) * 2;
      r = Math.round(224 + t * (230 - 224));
      g = Math.round(161 + t * (94 - 161));
      b = Math.round(58 + t * (48 - 58));
    }
    return {
      rgb: `rgb(${r}, ${g}, ${b})`,
      hex: (r << 16) | (g << 8) | b,
    };
  }

  // ============================================================================
  // THREE.JS SCENE SETUP
  // ============================================================================
  _initThree() {
    // If host is a <canvas>, wrap/replace inside its parent cleanly, or render directly into it
    let container = this.host;
    let existingCanvas = null;
    if (this.host.tagName === "CANVAS") {
      existingCanvas = this.host;
      container = this.host.parentElement;
    }
    this.container = container;

    const rect = container.getBoundingClientRect();
    const w = Math.max(280, rect.width || 560);
    const h = Math.max(260, rect.height || 420);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(34, w / h, 0.1, 100);
    this.camera.position.set(0.15, 0.45, 7.6);
    this.camera.lookAt(0, 0, 0);

    const rendererOpts = {
      antialias: true,
      alpha: true,
      powerPreference: "high-performance",
    };
    if (existingCanvas) rendererOpts.canvas = existingCanvas;

    this.renderer = new THREE.WebGLRenderer(rendererOpts);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h, false);
    this.renderer.outputEncoding = THREE.sRGBEncoding;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;

    if (!existingCanvas) {
      container.innerHTML = "";
      container.appendChild(this.renderer.domElement);
    }
    this.renderer.domElement.style.display = "block";
    this.renderer.domElement.style.width = "100%";
    this.renderer.domElement.style.height = "100%";

    // Warm Swiss Studio Lighting Rig (Terracotta Copper rim + Botanical Teal fill + Warm soft key)
    this.hemiLight = new THREE.HemisphereLight(0xfff9f2, 0x7d7468, 1.05);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xfff7ee, 1.2);
    this.keyLight.position.set(4.5, 6.5, 5.5);
    this.scene.add(this.keyLight);

    this.rimLight = new THREE.DirectionalLight(0xe66a35, 1.05);
    this.rimLight.position.set(-5.0, 2.5, -4.0);
    this.scene.add(this.rimLight);

    this.bioFillLight = new THREE.DirectionalLight(0x38b29a, 0.55);
    this.bioFillLight.position.set(2.5, -2.5, 4.0);
    this.scene.add(this.bioFillLight);

    // Master rig
    this.rig = new THREE.Group();
    this.scene.add(this.rig);
  }

  _makeOrganicLathe(points2D, radialSegs = 36) {
    const vecs = points2D.map(([r, y]) => new THREE.Vector2(r, y));
    const curve = new THREE.SplineCurve(vecs);
    const sampled = curve.getPoints(30);
    return new THREE.LatheGeometry(sampled, radialSegs);
  }

  // ============================================================================
  // SCULPTED ANATOMICAL UPPER LIMB (Shoulder -> Humerus/Biceps -> Elbow ->
  // Forearm/Flexor -> Wrist -> Sculpted Hand with 5 Digits + Rehab Grip)
  // ============================================================================
  _buildUpperLimb() {
    this.skinMat = new THREE.MeshPhysicalMaterial({
      color: 0xd8d0c4,
      roughness: 0.34,
      metalness: 0.05,
      clearcoat: 0.38,
      clearcoatRoughness: 0.28,
      transparent: true,
      opacity: 0.80,
      depthWrite: true,
    });

    this.boneMat = new THREE.MeshStandardMaterial({
      color: 0xf5f0e8,
      roughness: 0.48,
      metalness: 0.06,
    });

    this.bicepsMat = new THREE.MeshPhysicalMaterial({
      color: 0xe66a35,
      emissive: 0xc84b16,
      emissiveIntensity: 0.45,
      roughness: 0.30,
      metalness: 0.05,
      clearcoat: 0.35,
      transparent: true,
      opacity: 0.92,
    });

    this.forearmMuscleMat = new THREE.MeshPhysicalMaterial({
      color: 0x38b29a,
      emissive: 0x1e7d6b,
      emissiveIntensity: 0.35,
      roughness: 0.30,
      metalness: 0.05,
      clearcoat: 0.35,
      transparent: true,
      opacity: 0.90,
    });

    this.jointAccentMat = new THREE.MeshStandardMaterial({
      color: 0xe66a35,
      emissive: 0xc84b16,
      emissiveIntensity: 0.55,
      roughness: 0.25,
    });

    this.haloMat = new THREE.MeshBasicMaterial({
      color: 0xe66a35,
      transparent: true,
      opacity: 0.44,
      side: THREE.DoubleSide,
    });

    this.wristHaloMat = new THREE.MeshBasicMaterial({
      color: 0x38b29a,
      transparent: true,
      opacity: 0.48,
      side: THREE.DoubleSide,
    });

    // Master Arm Anchor (origin at Elbow Joint 0,0,0 so both modes frame naturally!)
    this.armGroup = new THREE.Group();
    this.rig.add(this.armGroup);

    // ------------------------------------------------------------------
    // 1. UPPER ARM (Humerus extends along -X from Elbow (0,0,0) to Shoulder (-2.35, 0, 0))
    // ------------------------------------------------------------------
    this.upperArmGroup = new THREE.Group();
    this.armGroup.add(this.upperArmGroup);

    // Sculpted Upper Arm Outer Shell along Y then rotated to -X
    const upperProfile = [
      [0.02, 0.0],
      [0.34, 0.12],  // elbow condyle taper
      [0.39, 0.42],  // distal humerus / brachialis
      [0.48, 1.05],  // mid biceps / triceps fullness
      [0.52, 1.62],  // proximal deltoid insertion
      [0.56, 2.08],  // shoulder deltoid cap
      [0.46, 2.34],  // acromion round
      [0.02, 2.45],
    ];
    const upperGeo = this._makeOrganicLathe(upperProfile, 38);
    upperGeo.rotateZ(Math.PI / 2); // Now runs from x = 0 (elbow) to x = -2.45 (shoulder)
    upperGeo.scale(1.0, 1.08, 0.94);
    const upperShell = new THREE.Mesh(upperGeo, this.skinMat);
    this.upperArmGroup.add(upperShell);

    // Sculpted Deltoid Shoulder Joint Cap
    const shoulderGeo = new THREE.SphereGeometry(0.46, 26, 20);
    shoulderGeo.scale(1.05, 1.08, 0.96);
    const shoulderCap = new THREE.Mesh(shoulderGeo, this.skinMat);
    shoulderCap.position.set(-2.22, 0.04, 0);
    this.upperArmGroup.add(shoulderCap);

    // Inner Humerus Bone Shaft + Humeral Head + Elbow Trochlea
    const humerusGeo = new THREE.CylinderGeometry(0.095, 0.11, 2.05, 18);
    humerusGeo.rotateZ(Math.PI / 2);
    const humerusBone = new THREE.Mesh(humerusGeo, this.boneMat);
    humerusBone.position.set(-1.12, -0.02, 0);
    this.upperArmGroup.add(humerusBone);

    const shoulderHead = new THREE.Mesh(new THREE.SphereGeometry(0.22, 20, 16), this.boneMat);
    shoulderHead.position.set(-2.15, 0.02, 0);
    this.upperArmGroup.add(shoulderHead);

    const elbowTrochlea = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.34, 22), this.boneMat);
    elbowTrochlea.rotateX(Math.PI / 2);
    elbowTrochlea.position.set(0, 0, 0);
    this.upperArmGroup.add(elbowTrochlea);

    // Dynamic Sculpted Biceps Brachii Muscle Belly (sits on superior +Y aspect of humerus)
    const bicepProfile = [
      [0.01, 0.0],
      [0.09, 0.16],  // distal tendon
      [0.24, 0.52],  // belly swell
      [0.29, 0.85],  // peak belly
      [0.22, 1.24],  // upper head
      [0.08, 1.56],  // proximal tendon
      [0.01, 1.68],
    ];
    const bicepGeo = this._makeOrganicLathe(bicepProfile, 30);
    bicepGeo.rotateZ(Math.PI / 2);
    this.bicepsMesh = new THREE.Mesh(bicepGeo, this.bicepsMat);
    this.bicepsMesh.position.set(-0.28, 0.22, 0);
    this.upperArmGroup.add(this.bicepsMesh);

    // Subtle EMG Sensor Patch on Biceps Belly (MyoWare 2.0 visual cue!)
    const sensorMat = new THREE.MeshStandardMaterial({
      color: 0x1e2433,
      roughness: 0.35,
      metalness: 0.65,
    });
    this.bicepSensorPod = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.06, 0.20), sensorMat);
    this.bicepSensorPod.position.set(-1.10, 0.51, 0);
    this.upperArmGroup.add(this.bicepSensorPod);

    const ledMat = new THREE.MeshBasicMaterial({ color: 0x34d399 });
    this.bicepLed = new THREE.Mesh(new THREE.SphereGeometry(0.032, 12, 12), ledMat);
    this.bicepLed.position.set(-1.10, 0.55, 0.05);
    this.upperArmGroup.add(this.bicepLed);

    // Elbow Telemetry Halo Ring
    const elbowHaloGeo = new THREE.RingGeometry(0.42, 0.455, 48);
    this.elbowHalo = new THREE.Mesh(elbowHaloGeo, this.haloMat);
    this.elbowHalo.position.set(0, 0, 0.40);
    this.upperArmGroup.add(this.elbowHalo);

    // ------------------------------------------------------------------
    // 2. FOREARM PIVOT (Rotates around Elbow at 0,0,0; extends along +X to Wrist at +2.15)
    // ------------------------------------------------------------------
    this.forearmPivot = new THREE.Group();
    this.forearmPivot.position.set(0, 0, 0);
    this.armGroup.add(this.forearmPivot);

    const forearmProfile = [
      [0.02, 0.0],
      [0.34, 0.14],  // elbow crease
      [0.41, 0.52],  // proximal brachioradialis / flexor fullness
      [0.37, 0.96],  // mid forearm taper
      [0.27, 1.52],  // distal forearm slimming
      [0.23, 1.98],  // wrist styloid
      [0.21, 2.12],  // wrist crease
      [0.02, 2.18],
    ];
    const forearmGeo = this._makeOrganicLathe(forearmProfile, 38);
    forearmGeo.rotateZ(-Math.PI / 2); // Runs from x = 0 (elbow) to x = +2.18 (wrist)
    forearmGeo.scale(1.0, 0.96, 1.08);
    const forearmShell = new THREE.Mesh(forearmGeo, this.skinMat);
    this.forearmPivot.add(forearmShell);

    // Dual Inner Forearm Bones: Radius (+Z/superior) & Ulna (-Z/inferior)
    const radiusGeo = new THREE.CylinderGeometry(0.058, 0.072, 1.92, 14);
    radiusGeo.rotateZ(-Math.PI / 2);
    const radiusBone = new THREE.Mesh(radiusGeo, this.boneMat);
    radiusBone.position.set(1.04, 0.05, 0.07);
    this.forearmPivot.add(radiusBone);

    const ulnaGeo = new THREE.CylinderGeometry(0.072, 0.052, 1.92, 14);
    ulnaGeo.rotateZ(-Math.PI / 2);
    const ulnaBone = new THREE.Mesh(ulnaGeo, this.boneMat);
    ulnaBone.position.set(1.04, -0.05, -0.07);
    this.forearmPivot.add(ulnaBone);

    // Dynamic Forearm Flexor Muscle Belly (illuminates & contracts during Wrist Curl!)
    const flexorProfile = [
      [0.01, 0.0],
      [0.10, 0.18],
      [0.22, 0.50],
      [0.21, 0.85],
      [0.12, 1.25],
      [0.05, 1.58],
      [0.01, 1.70],
    ];
    const flexorGeo = this._makeOrganicLathe(flexorProfile, 26);
    flexorGeo.rotateZ(-Math.PI / 2);
    this.forearmMuscleMesh = new THREE.Mesh(flexorGeo, this.forearmMuscleMat);
    this.forearmMuscleMesh.position.set(0.24, 0.16, 0.02);
    this.forearmPivot.add(this.forearmMuscleMesh);

    // Forearm MyoWare Pod Cue
    this.forearmSensorPod = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.055, 0.18), sensorMat);
    this.forearmSensorPod.position.set(0.84, 0.39, 0);
    this.forearmPivot.add(this.forearmSensorPod);

    // Wrist Joint Carpal Pivot Marker & Halo
    const carpalGeo = new THREE.SphereGeometry(0.16, 20, 16);
    carpalGeo.scale(0.85, 0.85, 1.2);
    const carpalBone = new THREE.Mesh(carpalGeo, this.boneMat);
    carpalBone.position.set(2.14, 0, 0);
    this.forearmPivot.add(carpalBone);

    const wristHaloGeo = new THREE.RingGeometry(0.32, 0.35, 44);
    this.wristHalo = new THREE.Mesh(wristHaloGeo, this.wristHaloMat);
    this.wristHalo.position.set(2.14, 0, 0.34);
    this.forearmPivot.add(this.wristHalo);

    // ------------------------------------------------------------------
    // 3. WRIST PIVOT + SCULPTED ANATOMICAL HAND (Rotates around Wrist at +2.14, 0, 0)
    // ------------------------------------------------------------------
    this.wristPivot = new THREE.Group();
    this.wristPivot.position.set(2.14, 0, 0);
    this.forearmPivot.add(this.wristPivot);

    // Sculpted Palm / Metacarpal Body
    const palmProfile = [
      [0.02, 0.0],
      [0.21, 0.10],
      [0.26, 0.34],
      [0.27, 0.66],
      [0.23, 0.82],
      [0.02, 0.88],
    ];
    const palmGeo = this._makeOrganicLathe(palmProfile, 28);
    palmGeo.rotateZ(-Math.PI / 2);
    palmGeo.scale(1.0, 0.52, 1.38); // Wide anatomically across knuckles (Z), flat dorsum-to-palm (Y)
    const palmMesh = new THREE.Mesh(palmGeo, this.skinMat);
    palmMesh.position.set(0.02, 0, 0);
    this.wristPivot.add(palmMesh);

    // Thenar pad (thumb base muscle fullness)
    const thenarGeo = new THREE.SphereGeometry(0.14, 18, 14);
    thenarGeo.scale(1.35, 0.72, 0.92);
    const thenar = new THREE.Mesh(thenarGeo, this.skinMat);
    thenar.position.set(0.32, 0.08, 0.24);
    this.wristPivot.add(thenar);

    // Sculpted 4 Graduated Fingers (Index, Middle, Ring, Pinky) curled naturally around grip!
    this.fingerGroups = [];
    const fingerSpecs = [
      { z: 0.24, len1: 0.34, len2: 0.24, r: 0.056 },  // Index
      { z: 0.08, len1: 0.38, len2: 0.26, r: 0.058 },  // Middle
      { z: -0.08, len1: 0.35, len2: 0.24, r: 0.055 }, // Ring
      { z: -0.23, len1: 0.28, len2: 0.19, r: 0.048 }, // Pinky
    ];

    fingerSpecs.forEach((f) => {
      const knuckle = new THREE.Group();
      knuckle.position.set(0.76, 0.0, f.z);

      // Proximal phalanx
      const p1Geo = new THREE.CylinderGeometry(f.r * 0.88, f.r, f.len1, 14);
      p1Geo.rotateZ(-Math.PI / 2);
      const p1 = new THREE.Mesh(p1Geo, this.skinMat);
      p1.position.set(f.len1 * 0.5, 0, 0);
      knuckle.add(p1);

      // Middle + Distal curled phalanx
      const pip = new THREE.Group();
      pip.position.set(f.len1, 0, 0);
      pip.rotation.z = 0.72; // Natural ergonomic curl upward (supinated grip)
      const p2Geo = new THREE.CylinderGeometry(f.r * 0.72, f.r * 0.86, f.len2, 14);
      p2Geo.rotateZ(-Math.PI / 2);
      const p2 = new THREE.Mesh(p2Geo, this.skinMat);
      p2.position.set(f.len2 * 0.5, 0, 0);
      pip.add(p2);

      // Fingertip cap
      const tip = new THREE.Mesh(new THREE.SphereGeometry(f.r * 0.72, 12, 10), this.skinMat);
      tip.position.set(f.len2, 0, 0);
      pip.add(tip);

      knuckle.add(pip);
      knuckle.rotation.z = 0.42;
      this.wristPivot.add(knuckle);
      this.fingerGroups.push({ knuckle, pip });
    });

    // Articulated Thumb
    const thumbGroup = new THREE.Group();
    thumbGroup.position.set(0.42, 0.08, 0.32);
    thumbGroup.rotation.set(0.25, -0.35, 0.55);
    const thumbGeo = new THREE.CylinderGeometry(0.055, 0.068, 0.36, 14);
    thumbGeo.rotateZ(-Math.PI / 2);
    const thumbMesh = new THREE.Mesh(thumbGeo, this.skinMat);
    thumbMesh.position.set(0.18, 0, 0);
    const thumbTip = new THREE.Mesh(new THREE.SphereGeometry(0.055, 12, 10), this.skinMat);
    thumbTip.position.set(0.36, 0, 0);
    thumbGroup.add(thumbMesh, thumbTip);
    this.wristPivot.add(thumbGroup);

    // Sleek Anodized Clinical Rehab Grip Bar held in palm
    this.gripMat = new THREE.MeshPhysicalMaterial({
      color: 0x262c3a,
      roughness: 0.32,
      metalness: 0.65,
      clearcoat: 0.4,
    });
    const gripBar = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 0.92, 24), this.gripMat);
    gripBar.rotateX(Math.PI / 2);
    gripBar.position.set(0.84, 0.20, 0);
    this.wristPivot.add(gripBar);

    // Glowing end-caps on grip bar
    const capGeo = new THREE.CylinderGeometry(0.11, 0.11, 0.06, 24);
    capGeo.rotateX(Math.PI / 2);
    const cap1 = new THREE.Mesh(capGeo, this.jointAccentMat);
    cap1.position.set(0.84, 0.20, 0.46);
    const cap2 = new THREE.Mesh(capGeo, this.jointAccentMat);
    cap2.position.set(0.84, 0.20, -0.46);
    this.wristPivot.add(cap1, cap2);
  }

  // ============================================================================
  // FOREARM SUPPORT BENCH + 3D GONIOMETER ARCS & CALIBRATED LIMIT VECTORS
  // ============================================================================
  _buildBenchAndGuides() {
    // 1. Sleek Clinical Forearm Support Pad (fades in smoothly in Wrist Curl mode)
    this.benchMat = new THREE.MeshPhysicalMaterial({
      color: 0x1d212b,
      roughness: 0.42,
      metalness: 0.35,
      transparent: true,
      opacity: 0.0,
    });
    const benchGeo = new THREE.BoxGeometry(2.15, 0.22, 0.95);
    this.benchMesh = new THREE.Mesh(benchGeo, this.benchMat);
    this.benchMesh.position.set(0.96, -0.52, 0);
    this.forearmPivot.add(this.benchMesh);

    // Subtle bench top rim accent
    this.benchRimMat = new THREE.MeshBasicMaterial({
      color: 0xe66a35,
      transparent: true,
      opacity: 0.0,
    });
    const benchRim = new THREE.Mesh(new THREE.BoxGeometry(2.17, 0.025, 0.97), this.benchRimMat);
    benchRim.position.set(0.96, -0.405, 0);
    this.forearmPivot.add(benchRim);

    // 2. Elbow 3D Kinematic Angle Arc
    this.elbowArcMat = new THREE.MeshBasicMaterial({
      color: 0xe66a35,
      transparent: true,
      opacity: 0.36,
      side: THREE.DoubleSide,
    });
    this.elbowArcMesh = new THREE.Mesh(new THREE.RingGeometry(0.54, 0.92, 32, 1, 0, 0.1), this.elbowArcMat);
    this.elbowArcMesh.position.set(0, 0, 0.38);
    this.upperArmGroup.add(this.elbowArcMesh);

    // Elbow MIN (Ochre Gold) & MAX (Clinical Teal) 3D Reference Rays
    const makeRay = (colorHex, length) => {
      const mat = new THREE.LineDashedMaterial({
        color: colorHex,
        dashSize: 0.14,
        gapSize: 0.09,
        transparent: true,
        opacity: 0.85,
      });
      const pts = [new THREE.Vector3(0, 0, 0.39), new THREE.Vector3(length, 0, 0.39)];
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const line = new THREE.Line(geo, mat);
      line.computeLineDistances();
      return line;
    };

    this.elbowMinRay = makeRay(0xe0a13a, 2.55);
    this.elbowMaxRay = makeRay(0x38b29a, 2.55);
    this.upperArmGroup.add(this.elbowMinRay, this.elbowMaxRay);

    // 3. Wrist 3D Sagittal Angle Arc & Neutral / TOP / BOTTOM Rays
    this.wristArcMat = new THREE.MeshBasicMaterial({
      color: 0x38b29a,
      transparent: true,
      opacity: 0.38,
      side: THREE.DoubleSide,
    });
    this.wristArcMesh = new THREE.Mesh(new THREE.RingGeometry(0.38, 0.68, 28, 1, 0, 0.1), this.wristArcMat);
    this.wristArcMesh.position.set(2.14, 0, 0.33);
    this.forearmPivot.add(this.wristArcMesh);

    const makeWristRay = (colorHex, length, opacity = 0.85) => {
      const mat = new THREE.LineDashedMaterial({
        color: colorHex,
        dashSize: 0.10,
        gapSize: 0.07,
        transparent: true,
        opacity,
      });
      const pts = [new THREE.Vector3(0, 0, 0.34), new THREE.Vector3(length, 0, 0.34)];
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const line = new THREE.Line(geo, mat);
      line.position.set(2.14, 0, 0);
      line.computeLineDistances();
      return line;
    };

    this.wristNeutralRay = makeWristRay(0xa8a095, 1.35, 0.38);
    this.wristTopRay = makeWristRay(0x38b29a, 1.45, 0.85);
    this.wristBottomRay = makeWristRay(0xe0a13a, 1.45, 0.85);
    this.forearmPivot.add(this.wristNeutralRay, this.wristTopRay, this.wristBottomRay);

    this._updateGuideVectors();
  }

  _updateGuideVectors() {
    if (!this.useWebGL) return;
    if (this.elbowMinRay) this.elbowMinRay.rotation.z = (this.elbowMinAngle * Math.PI) / 180;
    if (this.elbowMaxRay) this.elbowMaxRay.rotation.z = (this.elbowMaxAngle * Math.PI) / 180;
    if (this.wristTopRay) this.wristTopRay.rotation.z = (this.wristTopPitch * Math.PI) / 180;
    if (this.wristBottomRay) this.wristBottomRay.rotation.z = (this.wristBottomPitch * Math.PI) / 180;
  }

  _buildParticles() {
    const count = this.variant === "cinema" ? 85 : 36;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = (Math.random() - 0.5) * (this.variant === "cinema" ? 11 : 7.5);
      positions[i * 3 + 1] = (Math.random() - 0.5) * 6.5;
      positions[i * 3 + 2] = (Math.random() - 0.5) * 4.5 - 1.2;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    this.particleMat = new THREE.PointsMaterial({
      color: 0x4f8cff,
      size: this.variant === "cinema" ? 0.048 : 0.038,
      transparent: true,
      opacity: 0.42,
      sizeAttenuation: true,
    });
    this.particles = new THREE.Points(geo, this.particleMat);
    this.scene.add(this.particles);
  }

  applyTheme() {
    if (!this.useWebGL || !this.skinMat) return;
    const dark = this._isDark();
    if (dark) {
      this.skinMat.color.setHex(0xd2c7b8);
      this.skinMat.opacity = 0.74;
      this.boneMat.color.setHex(0xf3ece2);
      this.benchMat.color.setHex(0x28231e);
      this.gripMat.color.setHex(0x332d26);
      this.hemiLight.intensity = 0.98;
      this.keyLight.intensity = 1.22;
      this.rimLight.color.setHex(0xe66a35);
      this.rimLight.intensity = 1.15;
      this.particleMat.color.setHex(0xe66a35);
      this.particleMat.opacity = 0.38;
    } else {
      this.skinMat.color.setHex(0xc9bfb0);
      this.skinMat.opacity = 0.84;
      this.boneMat.color.setHex(0xf9f6f0);
      this.benchMat.color.setHex(0x3a342c);
      this.gripMat.color.setHex(0x2b2620);
      this.hemiLight.intensity = 1.25;
      this.keyLight.intensity = 1.12;
      this.rimLight.color.setHex(0xc84b16);
      this.rimLight.intensity = 0.85;
      this.particleMat.color.setHex(0xc84b16);
      this.particleMat.opacity = 0.24;
    }
  }

  _bindEvents() {
    this._resizeObserver = new ResizeObserver(() => {
      if (this.disposed || !this.renderer || !this.container) return;
      const rect = this.container.getBoundingClientRect();
      const w = Math.max(220, rect.width);
      const h = Math.max(220, rect.height);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h, false);
    });
    this._resizeObserver.observe(this.container);

    window.addEventListener("myomotion:themechange", () => this.applyTheme());

    if (this.variant === "cinema") {
      window.addEventListener("mousemove", (e) => {
        if (this.reducedMotion) return;
        const nx = e.clientX / window.innerWidth - 0.5;
        const ny = e.clientY / window.innerHeight - 0.5;
        this.targetYaw = -0.32 + nx * 0.42;
        this.targetPitch = 0.12 + ny * 0.22;
      });
    } else {
      const dom = this.renderer.domElement;
      dom.style.cursor = "grab";
      dom.addEventListener("pointerdown", (e) => {
        this.dragging = true;
        this.lastPtrX = e.clientX;
        this.lastPtrY = e.clientY;
        dom.style.cursor = "grabbing";
      });
      window.addEventListener("pointermove", (e) => {
        if (!this.dragging) return;
        const dx = e.clientX - this.lastPtrX;
        const dy = e.clientY - this.lastPtrY;
        this.lastPtrX = e.clientX;
        this.lastPtrY = e.clientY;
        this.targetYaw += dx * 0.008;
        this.targetPitch = Math.max(-0.55, Math.min(0.55, this.targetPitch + dy * 0.006));
      });
      window.addEventListener("pointerup", () => {
        this.dragging = false;
        dom.style.cursor = "grab";
      });
      dom.addEventListener("dblclick", () => {
        this.targetYaw = this.mode === "wrist" ? -0.26 : -0.22;
        this.targetPitch = this.mode === "wrist" ? 0.14 : 0.10;
      });
    }
  }

  _updateElbowArc(angleRad) {
    const sweep = Math.max(0.02, Math.min(Math.PI * 0.88, angleRad));
    if (this._lastElbowSweep && Math.abs(this._lastElbowSweep - sweep) < 0.015) return;
    this._lastElbowSweep = sweep;
    this.elbowArcMesh.geometry.dispose();
    this.elbowArcMesh.geometry = new THREE.RingGeometry(0.54, 0.90, 32, 1, 0, sweep);
  }

  _updateWristArc(pitchRad) {
    const absSweep = Math.max(0.02, Math.min(Math.PI * 0.55, Math.abs(pitchRad)));
    const startAngle = pitchRad >= 0 ? 0 : pitchRad;
    const key = `${startAngle.toFixed(2)}_${absSweep.toFixed(2)}`;
    if (this._lastWristKey === key) return;
    this._lastWristKey = key;
    this.wristArcMesh.geometry.dispose();
    this.wristArcMesh.geometry = new THREE.RingGeometry(0.38, 0.66, 26, 1, startAngle, absSweep);
  }

  // ============================================================================
  // HUD SYNC (Updates optional floating viewport readouts cleanly)
  // ============================================================================
  _syncViewportHud(progress) {
    if (this.variant === "cinema") return;
    const phaseEl = document.getElementById("stage-phase-label");
    const bigValEl = document.getElementById("stage-big-angle");
    const bigSubEl = document.getElementById("stage-big-sub");
    const railFill = document.getElementById("stage-rom-fill");
    const railTop = document.getElementById("stage-rom-top-lbl");
    const railBtm = document.getElementById("stage-rom-btm-lbl");
    const railPct = document.getElementById("stage-rom-pct");

    const pct = Math.round(progress * 100);
    const activeColor = progress >= 0.75 ? "var(--bio)" : (progress <= 0.25 ? "var(--warn)" : "var(--accent)");

    if (this.mode === "elbow") {
      if (bigValEl) bigValEl.textContent = `${this.currentElbowAngle.toFixed(1)}°`;
      if (bigSubEl) bigSubEl.textContent = `Biceps ${Math.round(this.currentEmgPercent)}% MVC`;
      if (phaseEl) {
        phaseEl.textContent = progress >= 0.75 ? "Max Flexion Peak" : (progress <= 0.25 ? "Extended Position" : "Mid-Range Curl");
      }
      if (railTop) railTop.textContent = "MAX";
      if (railBtm) railBtm.textContent = "MIN";
    } else {
      const sign = this.currentWristPitch >= 0 ? "+" : "";
      if (bigValEl) bigValEl.textContent = `${sign}${this.currentWristPitch.toFixed(1)}°`;
      if (bigSubEl) bigSubEl.textContent = `Forearm ${Math.round(this.currentEmgPercent)}% MVC`;
      if (phaseEl) {
        phaseEl.textContent = progress >= 0.75 ? "Top Curl Peak" : (progress <= 0.25 ? "Bottom Extended" : "Mid-Range Wrist");
      }
      if (railTop) railTop.textContent = "TOP";
      if (railBtm) railBtm.textContent = "BTM";
    }

    if (railFill) {
      railFill.style.height = `${Math.max(4, pct)}%`;
      railFill.style.backgroundColor = activeColor;
    }
    if (railPct) railPct.textContent = `${pct}%`;
  }

  // ============================================================================
  // MAIN 60 FPS RENDER LOOP
  // ============================================================================
  _startLoop() {
    const tick = () => {
      if (this.disposed) return;
      requestAnimationFrame(tick);

      if (!this.paused && !this.reducedMotion) {
        this.clock += 0.016;
      }

      // 1. CINEMA MODE (Login screen seamless product showcase alternating Bicep + Wrist curl!)
      if (this.variant === "cinema") {
        // 14-second choreography: 7s Bicep Curl -> 7s Wrist Curl
        const cycle = (this.clock % 14.0) / 14.0;
        const isWristPhase = cycle >= 0.52;
        this.targetModeBlend = isWristPhase ? 1.0 : 0.0;

        if (!isWristPhase) {
          const wave = (Math.sin(this.clock * 1.45 - Math.PI / 2) + 1) * 0.5;
          this.targetElbowAngle = 14 + wave * 102;
          this.targetWristPitch = 6 + wave * 10;
          this.targetEmgPercent = 12 + Math.pow(wave, 1.3) * 76;
        } else {
          const wave = Math.sin(this.clock * 1.85);
          this.targetElbowAngle = 8;
          this.targetWristPitch = wave * 42;
          this.targetEmgPercent = 14 + Math.max(0, wave) * 72;
        }

        // Update live showcase telemetry pills on login screen
        const modePill = document.getElementById("showcase-mode");
        const anglePill = document.getElementById("showcase-angle");
        const emgPill = document.getElementById("showcase-emg");
        if (modePill) modePill.textContent = isWristPhase ? "Wrist Curl" : "Bicep Curl";
        if (anglePill) {
          anglePill.textContent = isWristPhase
            ? `${this.currentWristPitch >= 0 ? "+" : ""}${this.currentWristPitch.toFixed(0)}°`
            : `${this.currentElbowAngle.toFixed(0)}°`;
        }
        if (emgPill) emgPill.textContent = `${Math.round(this.currentEmgPercent)}% MVC`;
      } else if (this.demoMode) {
        // Interactive Demo Mode inside Active Rehab Dashboard (so evaluators can preview both exercises!)
        if (this.mode === "elbow") {
          const wave = (Math.sin(this.clock * 1.6 - Math.PI / 2) + 1) * 0.5;
          const simAngle = this.elbowMinAngle + wave * (this.elbowMaxAngle - this.elbowMinAngle);
          const simEmg = 10 + Math.pow(wave, 1.35) * 78;
          if (typeof window.handleIncomingTelemetry === "function") {
            window.handleIncomingTelemetry("DEMO", {
              is_online: true,
              mode: "elbow",
              angle: simAngle,
              pitch: 0,
              raw: Math.round(450 + simEmg * 18),
              percent: simEmg,
              mvc: 2200,
            });
          } else {
            this.targetElbowAngle = simAngle;
            this.targetEmgPercent = simEmg;
          }
        } else {
          const wave = (Math.sin(this.clock * 1.9 - Math.PI / 2) + 1) * 0.5;
          const simPitch = this.wristBottomPitch + wave * (this.wristTopPitch - this.wristBottomPitch);
          const simEmg = 12 + Math.pow(wave, 1.25) * 74;
          if (typeof window.handleIncomingTelemetry === "function") {
            window.handleIncomingTelemetry("DEMO", {
              is_online: true,
              mode: "wrist",
              angle: 0,
              pitch: simPitch,
              raw: Math.round(420 + simEmg * 16),
              percent: simEmg,
              mvc: 2100,
            });
          } else {
            this.targetWristPitch = simPitch;
            this.targetEmgPercent = simEmg;
          }
        }
      }

      // 2. Smooth 60fps interpolation
      this.currentElbowAngle += (this.targetElbowAngle - this.currentElbowAngle) * 0.15;
      this.currentWristPitch += (this.targetWristPitch - this.currentWristPitch) * 0.15;
      this.currentEmgPercent += (this.targetEmgPercent - this.currentEmgPercent) * 0.18;
      this.modeBlend += (this.targetModeBlend - this.modeBlend) * 0.08;

      // Compute normalized ROM progress (0..1)
      let progress = 0;
      if (this.mode === "elbow" && this.modeBlend < 0.5) {
        const span = this.elbowMaxAngle - this.elbowMinAngle;
        progress = Math.abs(span) >= 5 ? Math.max(0, Math.min(1, (this.currentElbowAngle - this.elbowMinAngle) / span)) : 0;
      } else {
        const span = this.wristTopPitch - this.wristBottomPitch;
        progress = Math.abs(span) >= 5 ? Math.max(0, Math.min(1, (this.currentWristPitch - this.wristBottomPitch) / span)) : 0.5;
      }

      this._syncViewportHud(progress);

      if (this.useWebGL) {
        this._renderThreeFrame(progress);
      } else {
        this._renderFallback2D(progress);
      }
    };
    requestAnimationFrame(tick);
  }

  _renderThreeFrame(progress) {
    const b = this.modeBlend; // 0 = Elbow Bicep Curl, 1 = Wrist Curl

    // Ambient particle drift
    if (this.particles) {
      this.particles.rotation.y = this.clock * 0.03;
      this.particles.position.y = Math.sin(this.clock * 0.45) * 0.12;
    }

    // Orbit damping
    this.orbitYaw += (this.targetYaw - this.orbitYaw) * 0.08;
    this.orbitPitch += (this.targetPitch - this.orbitPitch) * 0.08;
    this.rig.rotation.y = this.orbitYaw + (this.variant === "cinema" ? Math.sin(this.clock * 0.35) * 0.07 : 0);
    this.rig.rotation.x = this.orbitPitch;

    // Smooth camera & rig framing between Elbow (full upper-limb view) and Wrist (focused forearm + hand curl view)
    const isCinema = this.variant === "cinema";
    const isFullscreen = this.variant === "fullscreen";
    const sp = this.scrollProgress || 0;

    const rigXElbow = isCinema ? -1.45 : (isFullscreen ? 0.15 : -0.10);
    const rigYElbow = isCinema ? -0.18 : (isFullscreen ? -0.58 : -0.62);
    const rigXWrist = isCinema ? -2.85 : (isFullscreen ? -1.45 : -1.55);
    const rigYWrist = isCinema ? 0.30 : (isFullscreen ? -0.05 : -0.10);

    this.rig.position.x = rigXElbow + (rigXWrist - rigXElbow) * b;
    this.rig.position.y = rigYElbow + (rigYWrist - rigYElbow) * b + sp * 0.45;

    const camZElbow = isCinema ? 11.4 : (isFullscreen ? 9.2 : 9.4);
    const camZWrist = isCinema ? 8.2 : (isFullscreen ? 6.5 : 6.6);
    this.camera.position.z = camZElbow + (camZWrist - camZElbow) * b + sp * 2.6;
    this.camera.position.y = (isCinema ? 0.10 : 0.24) + sp * 0.25;
    this.camera.lookAt(isCinema ? -0.40 : 0, isCinema ? 0.05 : -0.08, 0);

    // Joint Kinematics
    const elbowRad = ((this.currentElbowAngle * (1 - b) + 4 * b) * Math.PI) / 180;
    const wristRad = ((this.currentWristPitch * b + 8 * (1 - b)) * Math.PI) / 180;

    this.forearmPivot.rotation.z = elbowRad;
    this.wristPivot.rotation.z = wristRad;

    // Subtle finger grip tightening as EMG rises
    const emgNorm = Math.max(0, Math.min(1.2, this.currentEmgPercent / 100));
    this.fingerGroups.forEach(({ knuckle, pip }) => {
      knuckle.rotation.z = 0.38 + emgNorm * 0.18;
      pip.rotation.z = 0.68 + emgNorm * 0.24;
    });

    // Dynamic Muscle Bulge & Neuromuscular Biofeedback Heatmap
    const bioColor = this._muscleHexAndRgb(this.currentEmgPercent);

    // Biceps contraction (active in Elbow mode)
    const bicepAct = (1 - b) * (0.25 + emgNorm * 0.75 + Math.sin(elbowRad) * 0.28);
    this.bicepsMesh.scale.set(
      1.0 - bicepAct * 0.08,
      1.0 + bicepAct * 0.42,
      1.0 + bicepAct * 0.22
    );
    this.bicepsMat.color.setHex(bioColor.hex);
    this.bicepsMat.emissive.setHex(bioColor.hex);
    this.bicepsMat.emissiveIntensity = (1 - b) * (0.30 + emgNorm * 1.15) + b * 0.15;
    this.bicepLed.scale.setScalar(0.85 + emgNorm * 0.45);

    // Forearm Flexor contraction (active in Wrist mode)
    const forearmAct = b * (0.25 + emgNorm * 0.75 + Math.max(0, Math.sin(wristRad)) * 0.25);
    this.forearmMuscleMesh.scale.set(
      1.0 - forearmAct * 0.06,
      1.0 + forearmAct * 0.40,
      1.0 + forearmAct * 0.20
    );
    this.forearmMuscleMat.color.setHex(bioColor.hex);
    this.forearmMuscleMat.emissive.setHex(bioColor.hex);
    this.forearmMuscleMat.emissiveIntensity = b * (0.35 + emgNorm * 1.2) + (1 - b) * 0.14;

    // Toggle Elbow vs Wrist guides & clinical bench smoothly
    this.benchMat.opacity = b * 0.88;
    this.benchRimMat.opacity = b * 0.55;
    this.benchMesh.visible = b > 0.05;

    const showElbowGuides = b < 0.65;
    const showWristGuides = b > 0.35;
    this.elbowArcMesh.visible = showElbowGuides;
    this.elbowMinRay.visible = showElbowGuides;
    this.elbowMaxRay.visible = showElbowGuides;
    this.elbowHalo.visible = showElbowGuides;

    this.wristArcMesh.visible = showWristGuides;
    this.wristNeutralRay.visible = showWristGuides;
    this.wristTopRay.visible = showWristGuides;
    this.wristBottomRay.visible = showWristGuides;
    this.wristHalo.visible = showWristGuides;

    if (showElbowGuides) {
      this._updateElbowArc(elbowRad);
      this.elbowArcMat.color.setHex(progress >= 0.75 ? 0x38b29a : (progress <= 0.25 ? 0xe0a13a : 0xe66a35));
    }
    if (showWristGuides) {
      this._updateWristArc(wristRad);
      this.wristArcMat.color.setHex(progress >= 0.75 ? 0x38b29a : (progress <= 0.25 ? 0xe0a13a : 0xe66a35));
    }

    this.renderer.render(this.scene, this.camera);
  }

  // ============================================================================
  // HIGH-CRAFT 2D ANATOMICAL FALLBACK (Never empty even without WebGL)
  // ============================================================================
  _initFallback2D() {
    let canvas = this.host;
    if (this.host.tagName !== "CANVAS") {
      canvas = document.createElement("canvas");
      canvas.style.width = "100%";
      canvas.style.height = "100%";
      canvas.style.display = "block";
      this.host.innerHTML = "";
      this.host.appendChild(canvas);
    }
    this.canvas2d = canvas;
    this.ctx = canvas.getContext("2d");

    const resize2D = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(300, rect.width) * dpr;
      canvas.height = Math.max(240, rect.height) * dpr;
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.w2d = rect.width;
      this.h2d = rect.height;
    };
    resize2D();
    window.addEventListener("resize", resize2D);
  }

  _renderFallback2D(progress) {
    if (!this.ctx || !this.w2d) return;
    const ctx = this.ctx;
    const w = this.w2d;
    const h = this.h2d;
    const dark = this._isDark();
    ctx.clearRect(0, 0, w, h);

    // Subtle clinical grid
    ctx.strokeStyle = dark ? "rgba(255,255,255,0.035)" : "rgba(17,18,20,0.04)";
    ctx.lineWidth = 1;
    for (let x = 0; x < w; x += 32) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    }
    for (let y = 0; y < h; y += 32) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }

    const bioColor = this._muscleHexAndRgb(this.currentEmgPercent).rgb;
    const skinFill = dark ? "rgba(183,194,214,0.22)" : "rgba(148,163,184,0.28)";
    const skinStroke = dark ? "rgba(226,232,240,0.72)" : "rgba(51,65,85,0.72)";

    if (this.mode === "elbow" && this.modeBlend < 0.5) {
      const sx = w * 0.24;
      const sy = h * 0.64;
      const len = Math.min(w * 0.28, 165);
      const ex = sx + len;
      const ey = sy;
      const rad = (this.currentElbowAngle * Math.PI) / 180;

      // Sculpted upper arm silhouette
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(sx, sy - 26);
      ctx.quadraticCurveTo(sx + len * 0.5, sy - 34 - this.currentEmgPercent * 0.14, ex, sy - 18);
      ctx.arc(ex, ey, 18, -Math.PI / 2, Math.PI / 2);
      ctx.quadraticCurveTo(sx + len * 0.5, sy + 24, sx, sy + 26);
      ctx.arc(sx, sy, 26, Math.PI / 2, -Math.PI / 2);
      ctx.fillStyle = skinFill;
      ctx.fill();
      ctx.strokeStyle = skinStroke;
      ctx.lineWidth = 2;
      ctx.stroke();

      // Glowing Biceps Muscle Belly
      ctx.shadowColor = bioColor;
      ctx.shadowBlur = 16;
      ctx.beginPath();
      ctx.ellipse(sx + len * 0.48, sy - 14, len * 0.34, 12 + (this.currentEmgPercent / 100) * 10, 0, 0, Math.PI * 2);
      ctx.fillStyle = bioColor;
      ctx.globalAlpha = 0.72;
      ctx.fill();
      ctx.restore();

      // Angle arc
      ctx.beginPath();
      ctx.arc(ex, ey, 48, 0, -rad, true);
      ctx.strokeStyle = progress >= 0.75 ? "#34d399" : "#4f8cff";
      ctx.lineWidth = 3;
      ctx.stroke();

      // Sculpted Forearm + Hand
      ctx.save();
      ctx.translate(ex, ey);
      ctx.rotate(-rad);
      ctx.beginPath();
      ctx.moveTo(0, -17);
      ctx.quadraticCurveTo(len * 0.32, -22, len, -11);
      ctx.lineTo(len + 42, -13);
      ctx.quadraticCurveTo(len + 58, -10, len + 52, 8);
      ctx.lineTo(len, 11);
      ctx.quadraticCurveTo(len * 0.32, 18, 0, 17);
      ctx.closePath();
      ctx.fillStyle = skinFill;
      ctx.fill();
      ctx.strokeStyle = "#4f8cff";
      ctx.lineWidth = 2.2;
      ctx.stroke();
      ctx.restore();

      // Joint Pivot
      ctx.beginPath(); ctx.arc(ex, ey, 11, 0, Math.PI * 2);
      ctx.fillStyle = "#4f8cff"; ctx.fill();
      ctx.beginPath(); ctx.arc(ex, ey, 5, 0, Math.PI * 2);
      ctx.fillStyle = "#ffffff"; ctx.fill();
    } else {
      const wx = w * 0.52;
      const wy = h * 0.54;
      const flen = Math.min(w * 0.32, 190);
      const hlen = Math.min(w * 0.18, 108);
      const rad = (-this.currentWristPitch * Math.PI) / 180;

      // Support bench
      ctx.fillStyle = dark ? "rgba(255,255,255,0.08)" : "rgba(17,18,20,0.08)";
      ctx.beginPath();
      ctx.roundRect(wx - flen - 12, wy + 20, flen + 8, 18, 8);
      ctx.fill();

      // Forearm silhouette
      ctx.beginPath();
      ctx.moveTo(wx - flen, wy - 26);
      ctx.quadraticCurveTo(wx - flen * 0.5, wy - 28, wx, wy - 14);
      ctx.lineTo(wx, wy + 14);
      ctx.quadraticCurveTo(wx - flen * 0.5, wy + 22, wx - flen, wy + 24);
      ctx.closePath();
      ctx.fillStyle = skinFill;
      ctx.fill();
      ctx.strokeStyle = skinStroke;
      ctx.lineWidth = 2;
      ctx.stroke();

      // Forearm Flexor Muscle Glow
      ctx.save();
      ctx.shadowColor = bioColor;
      ctx.shadowBlur = 16;
      ctx.beginPath();
      ctx.ellipse(wx - flen * 0.52, wy - 8, flen * 0.32, 10 + (this.currentEmgPercent / 100) * 9, 0, 0, Math.PI * 2);
      ctx.fillStyle = bioColor;
      ctx.globalAlpha = 0.72;
      ctx.fill();
      ctx.restore();

      // Hand silhouette rotating at wrist
      ctx.save();
      ctx.translate(wx, wy);
      ctx.rotate(rad);
      ctx.beginPath();
      ctx.moveTo(0, -13);
      ctx.lineTo(hlen * 0.72, -16);
      ctx.quadraticCurveTo(hlen + 24, -14, hlen + 20, 4);
      ctx.quadraticCurveTo(hlen + 12, 16, hlen * 0.65, 14);
      ctx.lineTo(0, 13);
      ctx.closePath();
      ctx.fillStyle = skinFill;
      ctx.fill();
      ctx.strokeStyle = "#34d399";
      ctx.lineWidth = 2.2;
      ctx.stroke();
      ctx.restore();

      ctx.beginPath(); ctx.arc(wx, wy, 10, 0, Math.PI * 2);
      ctx.fillStyle = "#34d399"; ctx.fill();
      ctx.beginPath(); ctx.arc(wx, wy, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = "#ffffff"; ctx.fill();
    }
  }
}

window.ArmKinematicsRenderer = ArmKinematicsRenderer;
