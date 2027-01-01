(function (global) {
  'use strict';

  var TAU = Math.PI * 2;
  var PI = Math.PI;

  // GeoTrie2 dark amber reel palette (matching artifacts/geotrie2)
  var PAL = {
    bg: '#030609',
    bgWarm: '#17120e',
    amber: '#ffbd6b',
    amberDeep: '#c99457',
    amberDark: '#6a441b',
    amberBright: '#ffe3b3',
    paper: '#f8f4ec',
    line: '#283039',
    grid: '#32404d',
    oceanDark: '#16283a',
    oceanMid: '#2a5278',
    oceanBright: '#4e7fa8',
    boxFill: 'rgba(245, 180, 86, 0.14)',
    boxStroke: '#ffbf66'
  };

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function smoothstep(t) {
    t = clamp(t, 0, 1);
    return t * t * (3 - 2 * t);
  }

  function easeOutCubic(t) {
    t = clamp(t, 0, 1);
    var u = 1 - t;
    return 1 - u * u * u;
  }

  // Exact 2D Hilbert curve: index d in [0, n*n) -> (x, y) in [0, n)
  function hilbertD2XY(n, d, out) {
    var x = 0;
    var y = 0;
    var t = d;
    for (var s = 1; s < n; s <<= 1) {
      var rx = 1 & (t >> 1);
      var ry = 1 & (t ^ rx);
      if (ry === 0) {
        if (rx === 1) {
          x = s - 1 - x;
          y = s - 1 - y;
        }
        var tmp = x;
        x = y;
        y = tmp;
      }
      x += s * rx;
      y += s * ry;
      t >>= 2;
    }
    out[0] = x;
    out[1] = y;
  }

  // Lightweight recognizable Earth continent mask in (lon [-pi, pi], lat [-pi/2, pi/2])
  // Returns elevation-like value in [0, 1], > 0.48 is land.
  var CONTINENTS = [
    // [lonDeg, latDeg, rxDeg, ryDeg, weight]
    [-102, 46, 34, 22, 0.95],  // North America
    [-88, 22, 16, 14, 0.70],   // Central America
    [-60, -16, 19, 26, 0.95],  // South America
    [-42, 72, 16, 10, 0.88],   // Greenland
    [16, 51, 24, 15, 0.85],    // Europe
    [22, 4, 24, 28, 0.98],     // Africa
    [76, 52, 48, 22, 0.95],    // Eurasia / Siberia
    [102, 26, 26, 18, 0.88],   // East / South Asia
    [134, -25, 19, 13, 0.88],  // Australia
    [0, -82, 180, 12, 0.82]    // Antarctica
  ];

  function continentValue(lon, lat) {
    var lonDeg = (lon * 180) / PI;
    var latDeg = (lat * 180) / PI;
    var acc = 0;
    for (var i = 0; i < CONTINENTS.length; i++) {
      var c = CONTINENTS[i];
      var dl = lonDeg - c[0];
      if (dl > 180) dl -= 360;
      if (dl < -180) dl += 360;
      var dy = (latDeg - c[1]) / c[3];
      var dx = dl / c[2];
      var d2 = dx * dx + dy * dy;
      if (d2 < 3.2) {
        var g = Math.exp(-d2 * 1.45) * c[4];
        if (g > acc) acc = g;
        else acc += g * 0.25;
      }
    }
    // Coastline detail via deterministic spherical harmonics
    var n1 = Math.sin(lon * 4.2 + lat * 2.7) * Math.cos(lat * 3.8 - lon * 1.9);
    var n2 = Math.sin(lon * 9.3 - lat * 6.1) * 0.45 + Math.cos(lon * 6.5 + lat * 8.4) * 0.35;
    var val = acc + n1 * 0.14 + n2 * 0.08;
    return clamp(val, 0, 1);
  }

  function normalizeMode(mode) {
    if (mode === 1 || mode === '1' || mode === 'jelly' || mode === 'quanta' || mode === 'b') {
      return 'jelly';
    }
    return 'stratum';
  }

  function createNeon(canvas, mode) {
    if (!canvas || typeof canvas.getContext !== 'function') {
      throw new Error('window.neon(canvas, mode) requires a valid HTMLCanvasElement');
    }

    var ctx = canvas.getContext('2d');
    var riff = normalizeMode(mode);
    var destroyed = false;

    var state = {
      order: 4,
      phase: 0,
      width: 500,
      height: 500,
      dpr: 1,
      time: 0,
      spin: -0.55,
      orderPulse: 0,
      hoverIdx: -1,
      hoverDist: 1e9,
      pointerX: 0,
      pointerY: 0,
      pointerInside: false,
      dragging: false,
      pointerId: null,
      grabIdx: -1,
      grabOffsetX: 0,
      grabOffsetY: 0,
      pullMag: 0
    };

    // Curve data buffers (rebuilt when order changes)
    var N = 0;        // 2^order
    var count = 0;    // N*N
    var uArr, vArr, lonArr, latArr, landArr, polarArr;
    var baseX, baseY, baseZ, visArr;
    var px, py;       // final screen coords (base + spring offset)
    var dx, dy, vx, vy;
    var tenArr;       // normalized stretch/tension per vertex

    // Ambient sparks (stratum) / motes (jelly)
    var MAX_PARTICLES = 72;
    var particles = [];
    for (var pi = 0; pi < MAX_PARTICLES; pi++) {
      particles.push({
        x: 0, y: 0, vx: 0, vy: 0, life: 0, maxLife: 1, size: 1.5, warm: true
      });
    }
    var particleCursor = 0;

    function spawnSpark(x, y, vx0, vy0, size, warm) {
      var p = particles[particleCursor];
      particleCursor = (particleCursor + 1) % MAX_PARTICLES;
      p.x = x;
      p.y = y;
      p.vx = vx0;
      p.vy = vy0;
      p.life = 1;
      p.maxLife = 0.45 + Math.random() * 0.45;
      p.size = size;
      p.warm = warm;
    }

    // Starfield dust (fixed in normalized coords)
    var stars = [];
    for (var si = 0; si < 64; si++) {
      var a = Math.sin(si * 127.1 + 311.7) * 43758.5453;
      var b = Math.sin(si * 269.5 + 183.3) * 43758.5453;
      var c = Math.sin(si * 419.2 + 97.1) * 43758.5453;
      stars.push({
        x: a - Math.floor(a),
        y: b - Math.floor(b),
        r: 0.6 + (c - Math.floor(c)) * 1.1,
        a: 0.14 + (c - Math.floor(c)) * 0.35,
        tw: (si % 7) * 0.9
      });
    }

    function buildCurve(order, preserveEnergy) {
      var oldCount = count;
      var oldDx = dx;
      var oldDy = dy;
      var oldVx = vx;
      var oldVy = vy;

      N = 1 << order;
      count = N * N;

      uArr = new Float32Array(count);
      vArr = new Float32Array(count);
      lonArr = new Float32Array(count);
      latArr = new Float32Array(count);
      landArr = new Float32Array(count);
      polarArr = new Float32Array(count);

      baseX = new Float32Array(count);
      baseY = new Float32Array(count);
      baseZ = new Float32Array(count);
      visArr = new Float32Array(count);
      px = new Float32Array(count);
      py = new Float32Array(count);

      dx = new Float32Array(count);
      dy = new Float32Array(count);
      vx = new Float32Array(count);
      vy = new Float32Array(count);
      tenArr = new Float32Array(count);

      var xy = [0, 0];
      for (var i = 0; i < count; i++) {
        hilbertD2XY(N, i, xy);
        var u = (xy[0] + 0.5) / N;
        // Bottom-left start, matching GeoTrie2 hero Hilbert SVG
        var v = 1 - (xy[1] + 0.5) / N;
        uArr[i] = u;
        vArr[i] = v;

        var lon = (u - 0.5) * TAU;
        var lat = (0.5 - v) * PI * 0.94;
        lonArr[i] = lon;
        latArr[i] = lat;
        landArr[i] = continentValue(lon, lat);
        polarArr[i] = clamp((Math.abs(lat) - 1.12) / 0.35, 0, 1);

        if (preserveEnergy && oldCount > 0) {
          var src = Math.min(oldCount - 1, Math.floor((i / count) * oldCount));
          dx[i] = oldDx[src] * 0.85;
          dy[i] = oldDy[src] * 0.85;
          vx[i] = oldVx[src] * 0.85;
          vy[i] = oldVy[src] * 0.85;
        }
      }

      if (state.dragging && oldCount > 0) {
        state.grabIdx = clamp(Math.round((state.grabIdx / oldCount) * count), 0, count - 1);
      } else {
        state.grabIdx = -1;
      }
      state.hoverIdx = -1;
    }

    // Sizing
    var prevTouchAction = canvas.style.touchAction;
    var prevCursor = canvas.style.cursor;
    canvas.style.touchAction = 'none';
    canvas.style.cursor = 'grab';

    function resize() {
      var rect = canvas.getBoundingClientRect();
      var w = Math.max(160, Math.round(rect.width || canvas.clientWidth || canvas.width || 500));
      var h = Math.max(160, Math.round(rect.height || canvas.clientHeight || canvas.height || 500));
      var dpr = Math.min(global.devicePixelRatio || 1, 2);
      if (state.width !== w || state.height !== h || state.dpr !== dpr) {
        state.width = w;
        state.height = h;
        state.dpr = dpr;
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        wake();
      }
    }

    var ro = null;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(resize);
      ro.observe(canvas);
    }
    global.addEventListener('resize', resize);
    resize();

    buildCurve(state.order, false);

    // Geometry projection: Earth sphere (phase 0) -> Flat Hilbert square (phase 1)
    function computeBasePositions() {
      var w = state.width;
      var h = state.height;
      var cx = w * 0.5;
      var cy = h * 0.5;
      var minDim = Math.min(w, h);

      var globeR = minDim * 0.365;
      var mapSize = minDim * 0.72;
      var mapLeft = cx - mapSize * 0.5;
      var mapTop = cy - mapSize * 0.5;

      var phase = state.phase;
      // Smoothly bring spin to 0 as Earth unfurls so the flat map aligns cleanly
      var spinWeight = 1 - smoothstep(clamp(phase * 1.4, 0, 1));
      var rotY = state.spin * spinWeight;
      var tiltX = 0.24 * spinWeight;
      var cosTilt = Math.cos(tiltX);
      var sinTilt = Math.sin(tiltX);

      // Subtle playful wave stagger during unfurl (strictly 0 at phase=0, strictly 1 at phase=1)
      var stagger = riff === 'jelly' ? 0.34 : 0.24;
      var denom = 1 - stagger;

      for (var i = 0; i < count; i++) {
        var u = uArr[i];
        var v = vArr[i];
        var frac = i / (count - 1);

        // Per-vertex unfurl progress
        var offset = riff === 'jelly'
          ? (frac * 0.65 + (1 - v) * 0.35) * stagger
          : (Math.abs(u - 0.5) * 1.2 + v * 0.4) * (stagger * 0.62);
        var localP = phase <= 0 ? 0 : phase >= 1 ? 1 : smoothstep((phase - offset) / denom);

        // 3D sphere point
        var lon = lonArr[i] + rotY;
        var lat = latArr[i];
        var cosLat = Math.cos(lat);
        var sx = Math.sin(lon) * cosLat;
        var sy = -Math.sin(lat);
        var sz = Math.cos(lon) * cosLat;

        // Axial tilt around X
        var ty = sy * cosTilt - sz * sinTilt;
        var tz = sy * sinTilt + sz * cosTilt;

        // Slight perspective on globe
        var persp = 1 / (1 - tz * 0.14);
        var gx = cx + sx * globeR * persp;
        var gy = cy + ty * globeR * persp;

        // Flat Hilbert point
        var fx = mapLeft + u * mapSize;
        var fy = mapTop + v * mapSize;

        // Playful 3D peel arc in mid-transition
        var arc = Math.sin(localP * PI);
        var peelLiftX = (u - 0.5) * arc * minDim * (riff === 'jelly' ? 0.08 : 0.05);
        var peelLiftY = -arc * minDim * (riff === 'jelly' ? 0.045 : 0.025) * (0.5 + 0.5 * Math.sin(frac * PI * 3));

        baseX[i] = lerp(gx, fx, localP) + peelLiftX;
        baseY[i] = lerp(gy, fy, localP) + peelLiftY;
        baseZ[i] = lerp(tz, 1, localP);
        // Visibility weight: back of globe fades smoothly, full visibility on flat map
        visArr[i] = lerp(clamp((tz + 0.22) / 0.72, 0.08, 1), 1, smoothstep(localP * 1.35));

        px[i] = baseX[i] + dx[i];
        py[i] = baseY[i] + dy[i];
      }
    }

    function findNearestVertex(x, y, preferFront) {
      var bestIdx = -1;
      var bestScore = 1e12;
      for (var i = 0; i < count; i++) {
        if (preferFront && baseZ[i] < -0.15 && state.phase < 0.55) continue;
        var ex = px[i] - x;
        var ey = py[i] - y;
        var d2 = ex * ex + ey * ey;
        if (d2 < bestScore) {
          bestScore = d2;
          bestIdx = i;
        }
      }
      if (bestIdx === -1) {
        for (var j = 0; j < count; j++) {
          var fx = px[j] - x;
          var fy = py[j] - y;
          var fd2 = fx * fx + fy * fy;
          if (fd2 < bestScore) {
            bestScore = fd2;
            bestIdx = j;
          }
        }
      }
      return { idx: bestIdx, dist: Math.sqrt(bestScore) };
    }

    // Spring-damper jelly / rubber physics
    function stepPhysics(dt) {
      var minDim = Math.min(state.width, state.height);
      var maxPull = minDim * 0.44;

      // Mode-specific tactile personality
      var isJelly = riff === 'jelly';
      var stiffness = isJelly ? 155 : 225;       // spring return stiffness
      var damping = isJelly ? 4.4 : 5.6;         // underdamped for bouncy twang/wobble
      var strandCoupling = isJelly ? 68 : 115;   // wave propagation along Hilbert strand

      // Influence radius along Hilbert index scales with order
      var indexSpan = Math.max(3, Math.round(count * (isJelly ? 0.055 : 0.038)));
      indexSpan = Math.min(indexSpan, isJelly ? 96 : 64);

      // Pull along Hilbert strand (Gaussian falloff)
      if (state.dragging && state.grabIdx >= 0) {
        var gi = state.grabIdx;
        var targetDx = state.pointerX - baseX[gi] - state.grabOffsetX;
        var targetDy = state.pointerY - baseY[gi] - state.grabOffsetY;
        var mag = Math.hypot(targetDx, targetDy);
        if (mag > maxPull) {
          // Soft rubber resistance asymptote
          var soft = maxPull + (mag - maxPull) * 0.24;
          targetDx = (targetDx / mag) * soft;
          targetDy = (targetDy / mag) * soft;
          mag = soft;
        }
        state.pullMag = mag / minDim;

        var lo = Math.max(0, gi - indexSpan * 2);
        var hi = Math.min(count - 1, gi + indexSpan * 2);
        var inv2s2 = 1 / (2 * indexSpan * indexSpan * 0.48);
        var followK = isJelly ? 260 : 340;
        for (var i = lo; i <= hi; i++) {
          var di = i - gi;
          var w = Math.exp(-di * di * inv2s2);
          var desiredX = targetDx * w;
          var desiredY = targetDy * w;
          // Drive directly toward the rubber-stretched profile
          vx[i] += (desiredX - dx[i]) * followK * dt * (0.25 + 0.75 * w);
          vy[i] += (desiredY - dy[i]) * followK * dt * (0.25 + 0.75 * w);
          // Cancel resting spring inside the grabbed core so cursor tracks 1:1
          vx[i] += stiffness * dx[i] * w * dt;
          vy[i] += stiffness * dy[i] * w * dt;
        }

        // In jelly mode, also softly tug spatially nearby beads (even across Hilbert jumps!)
        if (isJelly) {
          var rad = minDim * 0.22;
          var rad2 = rad * rad;
          var gx0 = baseX[gi];
          var gy0 = baseY[gi];
          for (var j = 0; j < count; j++) {
            var sx = baseX[j] - gx0;
            var sy = baseY[j] - gy0;
            var d2 = sx * sx + sy * sy;
            if (d2 < rad2 && Math.abs(j - gi) > indexSpan) {
              var sw = (1 - Math.sqrt(d2) / rad);
              sw = sw * sw * 0.65;
              vx[j] += (targetDx * sw - dx[j]) * 180 * dt;
              vy[j] += (targetDy * sw - dy[j]) * 180 * dt;
            }
          }
        }
      } else {
        state.pullMag *= Math.exp(-8 * dt);
      }

      // Subtle hover magnetic nudge when not dragging
      if (!state.dragging && state.pointerInside && state.hoverIdx >= 0 && state.hoverDist < minDim * 0.12) {
        var hiIdx = state.hoverIdx;
        var hSpan = Math.max(2, Math.round(indexSpan * 0.45));
        var hLo = Math.max(0, hiIdx - hSpan);
        var hHi = Math.min(count - 1, hiIdx + hSpan);
        var hStrength = (1 - state.hoverDist / (minDim * 0.12)) * (isJelly ? 10 : 7);
        for (var k = hLo; k <= hHi; k++) {
          var fall = 1 - Math.abs(k - hiIdx) / (hSpan + 1);
          var hx = state.pointerX - px[k];
          var hy = state.pointerY - py[k];
          vx[k] += hx * fall * hStrength * dt;
          vy[k] += hy * fall * hStrength * dt;
        }
      }

      // Integrate springs + neighbor wave coupling
      var dampMul = Math.exp(-damping * dt);
      var maxVel = minDim * 3.5;

      for (var m = 0; m < count; m++) {
        var ax = -stiffness * dx[m];
        var ay = -stiffness * dy[m];

        if (m > 0 && m < count - 1) {
          ax += strandCoupling * ((dx[m - 1] + dx[m + 1]) * 0.5 - dx[m]);
          ay += strandCoupling * ((dy[m - 1] + dy[m + 1]) * 0.5 - dy[m]);
        } else if (m === 0 && count > 1) {
          ax += strandCoupling * (dx[1] - dx[0]) * 0.5;
          ay += strandCoupling * (dy[1] - dy[0]) * 0.5;
        } else if (m === count - 1 && count > 1) {
          ax += strandCoupling * (dx[m - 1] - dx[m]) * 0.5;
          ay += strandCoupling * (dy[m - 1] - dy[m]) * 0.5;
        }

        var nvx = (vx[m] + ax * dt) * dampMul;
        var nvy = (vy[m] + ay * dt) * dampMul;
        if (nvx > maxVel) nvx = maxVel;
        else if (nvx < -maxVel) nvx = -maxVel;
        if (nvy > maxVel) nvy = maxVel;
        else if (nvy < -maxVel) nvy = -maxVel;

        vx[m] = nvx;
        vy[m] = nvy;
        dx[m] += nvx * dt;
        dy[m] += nvy * dt;

        px[m] = baseX[m] + dx[m];
        py[m] = baseY[m] + dy[m];

        // Normalized tension from displacement + velocity
        var disp = Math.hypot(dx[m], dy[m]) / (minDim * 0.14);
        var vel = Math.hypot(nvx, nvy) / (minDim * 0.9);
        tenArr[m] = clamp(disp + vel * 0.55, 0, 1);

        // Emit subtle sparks on high-energy twang in stratum mode
        if (!isJelly && !state.dragging && tenArr[m] > 0.65 && Math.random() < 0.035) {
          spawnSpark(
            px[m], py[m],
            nvx * 0.18 + (Math.random() - 0.5) * 35,
            nvy * 0.18 + (Math.random() - 0.5) * 35,
            1.2 + Math.random() * 1.4,
            true
          );
        }
      }

      // Step particles
      for (var q = 0; q < MAX_PARTICLES; q++) {
        var pt = particles[q];
        if (pt.life > 0) {
          pt.x += pt.vx * dt;
          pt.y += pt.vy * dt;
          pt.vx *= Math.exp(-3.2 * dt);
          pt.vy *= Math.exp(-3.2 * dt);
          pt.life -= dt / pt.maxLife;
        }
      }
    }

    // Pointer event handlers
    function getCanvasPos(e) {
      var rect = canvas.getBoundingClientRect();
      return {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top
      };
    }

    function onPointerDown(e) {
      if (destroyed) return;
      var pos = getCanvasPos(e);
      state.pointerX = pos.x;
      state.pointerY = pos.y;
      state.pointerInside = true;

      var hit = findNearestVertex(pos.x, pos.y, true);
      if (hit.idx >= 0) {
        wake();
        state.dragging = true;
        state.pointerId = e.pointerId;
        state.grabIdx = hit.idx;
        state.grabOffsetX = pos.x - px[hit.idx];
        state.grabOffsetY = pos.y - py[hit.idx];
        canvas.style.cursor = 'grabbing';
        if (typeof canvas.setPointerCapture === 'function') {
          try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
        }
        // Subtle tactile pluck burst on grab
        for (var k = 0; k < 5; k++) {
          var ang = Math.random() * TAU;
          var spd = 24 + Math.random() * 48;
          spawnSpark(px[hit.idx], py[hit.idx], Math.cos(ang) * spd, Math.sin(ang) * spd, 1.5, true);
        }
      }
    }

    function onPointerMove(e) {
      wake(400);
      if (destroyed) return;
      var pos = getCanvasPos(e);
      state.pointerX = pos.x;
      state.pointerY = pos.y;
      state.pointerInside = true;
      if (!state.dragging) {
        var hit = findNearestVertex(pos.x, pos.y, true);
        state.hoverIdx = hit.idx;
        state.hoverDist = hit.dist;
      }
    }

    function endDrag(e) {
      if (!state.dragging) return;
      if (e && state.pointerId !== null && e.pointerId !== state.pointerId) return;
      // Add a crisp snap impulse on release for extra jelly/rubber playfulness
      if (state.grabIdx >= 0) {
        var gi = state.grabIdx;
        var releaseBoost = riff === 'jelly' ? 1.15 : 1.3;
        var span = Math.min(40, Math.max(4, Math.round(count * 0.035)));
        var lo = Math.max(0, gi - span);
        var hi = Math.min(count - 1, gi + span);
        for (var i = lo; i <= hi; i++) {
          vx[i] -= dx[i] * releaseBoost;
          vy[i] -= dy[i] * releaseBoost;
        }
        // Release burst sparks
        var burstCount = riff === 'jelly' ? 8 : 14;
        for (var b = 0; b < burstCount; b++) {
          var ang = (b / burstCount) * TAU + Math.random() * 0.3;
          var spd = 35 + Math.random() * 90 * (0.4 + state.pullMag * 2);
          spawnSpark(px[gi], py[gi], Math.cos(ang) * spd, Math.sin(ang) * spd, 1.2 + Math.random() * 1.6, true);
        }
      }
      if (e && typeof canvas.releasePointerCapture === 'function' && state.pointerId !== null) {
        try { canvas.releasePointerCapture(state.pointerId); } catch (_) {}
      }
      wake(2200);
      state.dragging = false;
      state.pointerId = null;
      state.grabIdx = -1;
      canvas.style.cursor = 'grab';
    }

    function onPointerLeave() {
      wake(700);
      state.pointerInside = false;
      state.hoverIdx = -1;
    }

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('pointerleave', onPointerLeave);

    // =========================================================================
    // RENDERER 1: "stratum" — Astrolabe Sliced-Earth + Taut Amber Filament
    // =========================================================================
    function renderStratum() {
      var w = state.width;
      var h = state.height;
      var cx = w * 0.5;
      var cy = h * 0.5;
      var minDim = Math.min(w, h);
      var globeR = minDim * 0.365;
      var mapSize = minDim * 0.72;
      var phase = state.phase;
      var globeVis = 1 - smoothstep(clamp(phase * 1.45, 0, 1));
      var flatVis = smoothstep(clamp((phase - 0.15) / 0.85, 0, 1));

      // Background
      ctx.fillStyle = PAL.bg;
      ctx.fillRect(0, 0, w, h);

      // Subtle warm atmospheric core glow
      var bgGrad = ctx.createRadialGradient(cx, cy, minDim * 0.04, cx, cy, minDim * 0.56);
      bgGrad.addColorStop(0, 'rgba(201, 148, 87, ' + (0.11 + state.pullMag * 0.12).toFixed(3) + ')');
      bgGrad.addColorStop(0.55, 'rgba(22, 40, 58, 0.14)');
      bgGrad.addColorStop(1, 'rgba(3, 6, 9, 0)');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);

      // Subtle starfield
      for (var s = 0; s < stars.length; s++) {
        var st = stars[s];
        var tw = 0.65 + 0.35 * Math.sin(state.time * 1.3 + st.tw);
        ctx.fillStyle = 'rgba(248, 244, 236, ' + (st.a * tw * (0.45 + 0.55 * globeVis)).toFixed(3) + ')';
        ctx.fillRect(st.x * w, st.y * h, st.r, st.r);
      }

      // Astrolabe reticle (inspired by artifacts/geotrie2/index.html SVG)
      var ringR = lerp(globeR * 1.15, mapSize * 0.61, flatVis);
      ctx.save();
      ctx.strokeStyle = 'rgba(201, 148, 87, 0.28)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, ringR, 0, TAU);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(201, 148, 87, 0.42)';
      ctx.setLineDash([1.5, 8.5]);
      ctx.beginPath();
      ctx.arc(cx, cy, ringR + 7, 0, TAU);
      ctx.stroke();
      ctx.setLineDash([]);

      // Cardinal ticks
      var tickIn = ringR + 12;
      var tickOut = ringR + 24;
      ctx.strokeStyle = 'rgba(201, 148, 87, 0.34)';
      ctx.beginPath();
      ctx.moveTo(cx, cy - tickOut); ctx.lineTo(cx, cy - tickIn);
      ctx.moveTo(cx, cy + tickIn); ctx.lineTo(cx, cy + tickOut);
      ctx.moveTo(cx - tickOut, cy); ctx.lineTo(cx - tickIn, cy);
      ctx.moveTo(cx + tickIn, cy); ctx.lineTo(cx + tickOut, cy);
      ctx.stroke();

      // Orbiting amber index bead on reticle
      var orbA = state.time * 0.22 + phase * PI * 0.5;
      ctx.fillStyle = PAL.amber;
      ctx.beginPath();
      ctx.arc(cx + Math.cos(orbA) * ringR, cy + Math.sin(orbA) * ringR, 2.8, 0, TAU);
      ctx.fill();
      ctx.restore();

      // Globe body + sliced amber strata rings (echoing earth.jpg!)
      if (globeVis > 0.01) {
        ctx.save();
        ctx.globalAlpha = globeVis;

        // Deep ocean sphere silhouette
        var spGrad = ctx.createRadialGradient(
          cx - globeR * 0.28, cy - globeR * 0.28, globeR * 0.08,
          cx, cy, globeR
        );
        spGrad.addColorStop(0, '#162d47');
        spGrad.addColorStop(0.68, '#091522');
        spGrad.addColorStop(1, '#040910');
        ctx.fillStyle = spGrad;
        ctx.beginPath();
        ctx.arc(cx, cy, globeR, 0, TAU);
        ctx.fill();

        // Subtle glowing amber strata cuts across the globe
        ctx.strokeStyle = 'rgba(255, 189, 107, 0.26)';
        ctx.lineWidth = 1.25;
        for (var sl = -2; sl <= 2; sl++) {
          var sy = cy + (sl / 3.1) * globeR;
          var rx = Math.sqrt(Math.max(0, globeR * globeR - (sy - cy) * (sy - cy)));
          ctx.beginPath();
          ctx.ellipse(cx, sy, rx, rx * 0.22, 0, 0, PI);
          ctx.stroke();
        }

        // Rim highlight
        ctx.strokeStyle = 'rgba(255, 189, 107, 0.32)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(cx, cy, globeR, 0, TAU);
        ctx.stroke();
        ctx.restore();
      }

      // Architectural 2^n spatial grid (fades in as phase -> 1, flashes subtly on order change)
      var gridAlpha = flatVis * 0.55 + state.orderPulse * 0.35 * flatVis;
      if (gridAlpha > 0.01) {
        var mapLeft = cx - mapSize * 0.5;
        var mapTop = cy - mapSize * 0.5;
        var step = mapSize / N;
        ctx.save();
        ctx.strokeStyle = 'rgba(50, 64, 77, ' + clamp(gridAlpha, 0, 0.85).toFixed(3) + ')';
        ctx.lineWidth = N > 16 ? 0.6 : 1;
        ctx.beginPath();
        var stride = N > 32 ? 2 : 1;
        for (var g = 0; g <= N; g += stride) {
          var gx = mapLeft + g * step;
          var gy = mapTop + g * step;
          ctx.moveTo(gx, mapTop); ctx.lineTo(gx, mapTop + mapSize);
          ctx.moveTo(mapLeft, gy); ctx.lineTo(mapLeft + mapSize, gy);
        }
        ctx.stroke();

        // Outer frame
        ctx.strokeStyle = 'rgba(255, 189, 107, ' + (0.28 * flatVis + state.orderPulse * 0.45).toFixed(3) + ')';
        ctx.lineWidth = 1.2;
        ctx.strokeRect(mapLeft, mapTop, mapSize, mapSize);
        ctx.restore();
      }

      // Draw Hilbert curve in 5 fast batched passes (keeps 4096 segments at 60fps!)
      var baseLW = state.order <= 3 ? 3.2 : state.order === 4 ? 2.3 : state.order === 5 ? 1.55 : 1.05;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // Pass 1: Back-hemisphere faint ghost filament
      if (globeVis > 0.05) {
        ctx.beginPath();
        for (var i0 = 0; i0 < count - 1; i0++) {
          if (visArr[i0] >= 0.42 && visArr[i0 + 1] >= 0.42) continue;
          ctx.moveTo(px[i0], py[i0]);
          ctx.lineTo(px[i0 + 1], py[i0 + 1]);
        }
        ctx.strokeStyle = 'rgba(78, 127, 168, ' + (0.16 * globeVis).toFixed(3) + ')';
        ctx.lineWidth = Math.max(0.7, baseLW * 0.65);
        ctx.stroke();
      }

      // Pass 2: Front ocean segments
      ctx.beginPath();
      for (var i1 = 0; i1 < count - 1; i1++) {
        if (visArr[i1] < 0.42 && visArr[i1 + 1] < 0.42) continue;
        if (tenArr[i1] > 0.25 || tenArr[i1 + 1] > 0.25) continue;
        if ((landArr[i1] + landArr[i1 + 1]) * 0.5 > 0.37) continue;
        ctx.moveTo(px[i1], py[i1]);
        ctx.lineTo(px[i1 + 1], py[i1 + 1]);
      }
      ctx.strokeStyle = 'rgba(78, 127, 168, 0.72)';
      ctx.lineWidth = baseLW * 0.85;
      ctx.stroke();

      // Pass 3: Front continent (warm amber) segments
      ctx.beginPath();
      for (var i2 = 0; i2 < count - 1; i2++) {
        if (visArr[i2] < 0.42 && visArr[i2 + 1] < 0.42) continue;
        if (tenArr[i2] > 0.25 || tenArr[i2 + 1] > 0.25) continue;
        if ((landArr[i2] + landArr[i2 + 1]) * 0.5 <= 0.37) continue;
        ctx.moveTo(px[i2], py[i2]);
        ctx.lineTo(px[i2 + 1], py[i2 + 1]);
      }
      ctx.strokeStyle = PAL.amber;
      ctx.lineWidth = baseLW * 1.15;
      ctx.stroke();

      // Pass 4: Medium-tension stretched rubber segments (glowing amber)
      ctx.beginPath();
      var hasMed = false;
      for (var i3 = 0; i3 < count - 1; i3++) {
        var t3 = Math.max(tenArr[i3], tenArr[i3 + 1]);
        if (t3 <= 0.25 || t3 > 0.62) continue;
        hasMed = true;
        ctx.moveTo(px[i3], py[i3]);
        ctx.lineTo(px[i3 + 1], py[i3 + 1]);
      }
      if (hasMed) {
        ctx.save();
        ctx.shadowColor = 'rgba(255, 189, 107, 0.65)';
        ctx.shadowBlur = 10;
        ctx.strokeStyle = PAL.amberBright;
        ctx.lineWidth = baseLW * 1.35;
        ctx.stroke();
        ctx.restore();
      }

      // Pass 5: High-tension hot-plucked filament (cream-white core)
      ctx.beginPath();
      var hasHot = false;
      for (var i4 = 0; i4 < count - 1; i4++) {
        var t4 = Math.max(tenArr[i4], tenArr[i4 + 1]);
        if (t4 <= 0.62) continue;
        hasHot = true;
        ctx.moveTo(px[i4], py[i4]);
        ctx.lineTo(px[i4 + 1], py[i4 + 1]);
      }
      if (hasHot) {
        ctx.save();
        ctx.shadowColor = PAL.amber;
        ctx.shadowBlur = 16;
        ctx.strokeStyle = PAL.paper;
        ctx.lineWidth = baseLW * 1.6;
        ctx.stroke();
        ctx.restore();
      }

      // Curve endpoints (matching GeoTrie2's Hilbert SVG start/end dots)
      var endR = clamp(baseLW * 1.45, 2.5, 4.8);
      ctx.fillStyle = PAL.paper;
      if (visArr[0] > 0.35) {
        ctx.beginPath();
        ctx.arc(px[0], py[0], endR, 0, TAU);
        ctx.fill();
      }
      if (visArr[count - 1] > 0.35) {
        ctx.beginPath();
        ctx.arc(px[count - 1], py[count - 1], endR, 0, TAU);
        ctx.fill();
      }

      // Interactive slingshot tension line + reticle badge while dragging or hovering
      var activeIdx = state.dragging ? state.grabIdx : (state.pointerInside && state.hoverDist < minDim * 0.08 ? state.hoverIdx : -1);
      if (activeIdx >= 0) {
        var ax = px[activeIdx];
        var ay = py[activeIdx];
        if (state.dragging) {
          // Rest-position anchor tether
          ctx.save();
          ctx.strokeStyle = 'rgba(255, 189, 107, 0.35)';
          ctx.setLineDash([3, 4]);
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(baseX[activeIdx], baseY[activeIdx]);
          ctx.lineTo(ax, ay);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = 'rgba(255, 189, 107, 0.45)';
          ctx.beginPath();
          ctx.arc(baseX[activeIdx], baseY[activeIdx], 2.5, 0, TAU);
          ctx.fill();
          ctx.restore();
        }

        // Precision reticle around grabbed/hovered vertex
        ctx.save();
        ctx.strokeStyle = state.dragging ? PAL.paper : PAL.amber;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.arc(ax, ay, state.dragging ? 9 : 6.5, 0, TAU);
        ctx.stroke();
        ctx.fillStyle = PAL.paper;
        ctx.beginPath();
        ctx.arc(ax, ay, 2.2, 0, TAU);
        ctx.fill();

        // Tiny monospace Hilbert index readout
        ctx.font = '11px Menlo, Consolas, monospace';
        ctx.fillStyle = 'rgba(248, 244, 236, 0.85)';
        ctx.fillText('H:' + activeIdx + ' · L' + state.order, clamp(ax > w - 104 ? ax - 94 : ax + 13, 4, w - 84), clamp(ay - 10, 14, h - 5));
        ctx.restore();
      }

      // Sparks
      renderParticles();
    }

    // =========================================================================
    // RENDERER 2: "jelly" — Playful Amber Jelly Beads + Stretchy Tethers + BBox
    // =========================================================================
    function renderJelly() {
      var w = state.width;
      var h = state.height;
      var cx = w * 0.5;
      var cy = h * 0.5;
      var minDim = Math.min(w, h);
      var globeR = minDim * 0.365;
      var mapSize = minDim * 0.72;
      var phase = state.phase;
      var globeVis = 1 - smoothstep(clamp(phase * 1.4, 0, 1));
      var flatVis = smoothstep(clamp((phase - 0.12) / 0.88, 0, 1));

      // Deep obsidian with warm ember base vignette
      ctx.fillStyle = PAL.bg;
      ctx.fillRect(0, 0, w, h);

      var vGrad = ctx.createRadialGradient(cx, cy, minDim * 0.02, cx, cy, minDim * 0.62);
      vGrad.addColorStop(0, 'rgba(106, 68, 27, ' + (0.20 + state.pullMag * 0.15).toFixed(3) + ')');
      vGrad.addColorStop(0.5, 'rgba(23, 18, 14, 0.35)');
      vGrad.addColorStop(1, 'rgba(3, 6, 9, 0)');
      ctx.fillStyle = vGrad;
      ctx.fillRect(0, 0, w, h);

      // Soft globe halo when spherical
      if (globeVis > 0.01) {
        ctx.save();
        ctx.globalAlpha = globeVis;
        var halo = ctx.createRadialGradient(cx, cy, globeR * 0.75, cx, cy, globeR * 1.16);
        halo.addColorStop(0, 'rgba(20, 38, 56, 0.52)');
        halo.addColorStop(0.7, 'rgba(255, 189, 107, 0.11)');
        halo.addColorStop(1, 'rgba(3, 6, 9, 0)');
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(cx, cy, globeR * 1.16, 0, TAU);
        ctx.fill();
        ctx.restore();
      }

      // Soft warm cell-glow pads behind land cells as Earth flattens
      if (flatVis > 0.05 && state.order <= 5) {
        var cellSize = (mapSize / N) * 0.84;
        var halfC = cellSize * 0.5;
        ctx.fillStyle = 'rgba(255, 189, 107, ' + (0.075 * flatVis + state.orderPulse * 0.08).toFixed(3) + ')';
        ctx.beginPath();
        for (var c = 0; c < count; c++) {
          if (landArr[c] > 0.48) {
            ctx.rect(px[c] - halfC, py[c] - halfC, cellSize, cellSize);
          }
        }
        ctx.fill();
      }

      // Stretchy gelatinous tethers connecting consecutive Hilbert beads
      var cellStep = mapSize / N;
      var tetherW = clamp(cellStep * 0.22, 0.9, 6.5);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      // Ocean tethers
      ctx.beginPath();
      for (var t0 = 0; t0 < count - 1; t0++) {
        if (visArr[t0] < 0.35 && visArr[t0 + 1] < 0.35) continue;
        if (tenArr[t0] > 0.28 || tenArr[t0 + 1] > 0.28) continue;
        if ((landArr[t0] + landArr[t0 + 1]) * 0.5 > 0.37) continue;
        ctx.moveTo(px[t0], py[t0]);
        ctx.lineTo(px[t0 + 1], py[t0 + 1]);
      }
      ctx.strokeStyle = 'rgba(50, 87, 121, 0.55)';
      ctx.lineWidth = tetherW * 0.72;
      ctx.stroke();

      // Amber land tethers
      ctx.beginPath();
      for (var t1 = 0; t1 < count - 1; t1++) {
        if (visArr[t1] < 0.35 && visArr[t1 + 1] < 0.35) continue;
        if (tenArr[t1] > 0.28 || tenArr[t1 + 1] > 0.28) continue;
        if ((landArr[t1] + landArr[t1 + 1]) * 0.5 <= 0.37) continue;
        ctx.moveTo(px[t1], py[t1]);
        ctx.lineTo(px[t1 + 1], py[t1 + 1]);
      }
      ctx.strokeStyle = 'rgba(255, 189, 107, 0.48)';
      ctx.lineWidth = tetherW * 0.95;
      ctx.stroke();

      // Stretched gooey tethers (glowing translucent amber)
      ctx.beginPath();
      var hasStretch = false;
      for (var t2 = 0; t2 < count - 1; t2++) {
        if (tenArr[t2] <= 0.28 && tenArr[t2 + 1] <= 0.28) continue;
        hasStretch = true;
        ctx.moveTo(px[t2], py[t2]);
        ctx.lineTo(px[t2 + 1], py[t2 + 1]);
      }
      if (hasStretch) {
        ctx.save();
        ctx.shadowColor = 'rgba(255, 189, 107, 0.7)';
        ctx.shadowBlur = 12;
        ctx.strokeStyle = 'rgba(255, 227, 179, 0.85)';
        ctx.lineWidth = Math.max(1.2, tetherW * 0.65);
        ctx.stroke();
        ctx.restore();
      }

      // Beads (plump amber orbs for land, cool slate beads for ocean, cream-hot when stretched)
      var baseR = clamp(cellStep * 0.28, 1.35, 10.5);
      var detailedBeads = state.order <= 4;

      if (detailedBeads) {
        // Individual squash-and-stretch beads with specular highlight!
        for (var b = 0; b < count; b++) {
          var vis = visArr[b];
          if (vis < 0.12) continue;
          var isLand = landArr[b] > 0.37;
          var isPolar = polarArr[b] > 0.55;
          var ten = tenArr[b];
          var r = baseR * (isLand ? 1.18 : 0.76) * (0.65 + 0.35 * vis) * (1 + ten * 0.25);

          // Squash & stretch along velocity vector
          var spd = Math.hypot(vx[b], vy[b]);
          var stretch = 1 + clamp(spd / (minDim * 1.4), 0, 0.55);
          var squash = 1 / Math.sqrt(stretch);

          ctx.save();
          ctx.translate(px[b], py[b]);
          if (spd > 6) {
            ctx.rotate(Math.atan2(vy[b], vx[b]));
            ctx.scale(stretch, squash);
          }
          ctx.globalAlpha = clamp(vis * 1.1, 0.15, 1);

          if (ten > 0.45) {
            ctx.fillStyle = PAL.paper;
          } else if (isPolar) {
            ctx.fillStyle = '#e8dfd1';
          } else if (isLand) {
            ctx.fillStyle = PAL.amber;
          } else {
            ctx.fillStyle = PAL.oceanMid;
          }

          ctx.beginPath();
          ctx.arc(0, 0, r, 0, TAU);
          ctx.fill();

          // Glossy jelly specular dot
          if (r > 2.4 && vis > 0.45) {
            ctx.fillStyle = isLand || ten > 0.45 ? 'rgba(255, 255, 255, 0.65)' : 'rgba(180, 214, 240, 0.45)';
            ctx.beginPath();
            ctx.arc(-r * 0.3, -r * 0.3, r * 0.3, 0, TAU);
            ctx.fill();
          }
          ctx.restore();
        }
      } else {
        // High-order (5-6) batched bead rendering for buttery 60fps
        // Back hemisphere dim beads
        if (globeVis > 0.05) {
          ctx.fillStyle = 'rgba(42, 82, 120, ' + (0.22 * globeVis).toFixed(3) + ')';
          ctx.beginPath();
          for (var b0 = 0; b0 < count; b0++) {
            if (visArr[b0] >= 0.45) continue;
            var r0 = baseR * 0.65;
            ctx.moveTo(px[b0] + r0, py[b0]);
            ctx.arc(px[b0], py[b0], r0, 0, TAU);
          }
          ctx.fill();
        }

        // Front ocean beads
        ctx.fillStyle = PAL.oceanMid;
        ctx.beginPath();
        for (var b1 = 0; b1 < count; b1++) {
          if (visArr[b1] < 0.45 || tenArr[b1] > 0.35 || landArr[b1] > 0.37) continue;
          var r1 = baseR * 0.78;
          ctx.moveTo(px[b1] + r1, py[b1]);
          ctx.arc(px[b1], py[b1], r1, 0, TAU);
        }
        ctx.fill();

        // Front land beads (warm amber)
        ctx.fillStyle = PAL.amber;
        ctx.beginPath();
        for (var b2 = 0; b2 < count; b2++) {
          if (visArr[b2] < 0.45 || tenArr[b2] > 0.35 || landArr[b2] <= 0.37) continue;
          var r2 = baseR * 1.15;
          ctx.moveTo(px[b2] + r2, py[b2]);
          ctx.arc(px[b2], py[b2], r2, 0, TAU);
        }
        ctx.fill();

        // Stretched / wobbling hot beads
        ctx.fillStyle = PAL.paper;
        ctx.beginPath();
        for (var b3 = 0; b3 < count; b3++) {
          if (tenArr[b3] <= 0.35) continue;
          var r3 = baseR * (1.2 + tenArr[b3] * 0.45);
          ctx.moveTo(px[b3] + r3, py[b3]);
          ctx.arc(px[b3], py[b3], r3, 0, TAU);
        }
        ctx.fill();
      }

      // Live dashed GeoTrie bounding box around displaced jelly cluster!
      var minBx = 1e9, minBy = 1e9, maxBx = -1e9, maxBy = -1e9, hotCount = 0;
      for (var k = 0; k < count; k++) {
        if (tenArr[k] > 0.22) {
          if (px[k] < minBx) minBx = px[k];
          if (py[k] < minBy) minBy = py[k];
          if (px[k] > maxBx) maxBx = px[k];
          if (py[k] > maxBy) maxBy = py[k];
          hotCount++;
        }
      }
      if (hotCount >= 2) {
        var pad = 10;
        var bx = minBx - pad;
        var by = minBy - pad;
        var bw = (maxBx - minBx) + pad * 2;
        var bh = (maxBy - minBy) + pad * 2;
        ctx.save();
        ctx.fillStyle = PAL.boxFill;
        ctx.fillRect(bx, by, bw, bh);
        ctx.strokeStyle = PAL.boxStroke;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 3]);
        ctx.strokeRect(bx, by, bw, bh);
        ctx.setLineDash([]);
        ctx.font = '10px Menlo, Consolas, monospace';
        ctx.fillStyle = PAL.amber;
        ctx.fillText('BBOX · ' + hotCount + ' CELLS', clamp(bx + 4, 4, w - 114), clamp(by - 5, 14, h - 5));
        ctx.restore();
      }

      // Sparks / jelly droplets
      renderParticles();
    }

    function renderParticles() {
      for (var i = 0; i < MAX_PARTICLES; i++) {
        var pt = particles[i];
        if (pt.life <= 0) continue;
        ctx.fillStyle = pt.warm
          ? 'rgba(255, 189, 107, ' + clamp(pt.life, 0, 1).toFixed(3) + ')'
          : 'rgba(248, 244, 236, ' + clamp(pt.life, 0, 1).toFixed(3) + ')';
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, pt.size * clamp(pt.life, 0.2, 1), 0, TAU);
        ctx.fill();
      }
    }

    // Main loop
    var playing = true, settleUntil = 0;
    var rafId;
    function wake(ms) {
      if (ms) settleUntil = performance.now() + ms;
      if (!destroyed && !rafId) rafId = global.requestAnimationFrame(frame);
    }
    var lastTs = 0;

    function frame(ts) {
      rafId = 0;
      if (destroyed) return;
      if (!lastTs) lastTs = ts;
      var dt = Math.min(0.033, Math.max(0.001, (ts - lastTs) / 1000));
      lastTs = ts;

      if (playing) state.time += dt;
      // Gentle globe rotation when not fully flat and not actively grabbing
      if (playing && state.phase < 0.99) {
        var rotSpeed = state.dragging ? 0.04 : 0.22;
        state.spin += dt * rotSpeed * (1 - state.phase * 0.85);
      }
      if (state.orderPulse > 0) {
        state.orderPulse = Math.max(0, state.orderPulse - dt * 2.2);
      }

      computeBasePositions();
      stepPhysics(dt);

      ctx.save();
      ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
      if (riff === 'jelly') {
        renderJelly();
      } else {
        renderStratum();
      }
      ctx.restore();

      if (playing || state.dragging || ts < settleUntil) wake();
    }

    wake();

    return {
      setPlaying: function (on) {
        playing = on;
        wake();
      },
      setOrder: function (n) {
        if (destroyed) return;
        var next = clamp(Math.round(Number(n) || 4), 2, 6);
        if (next !== state.order) {
          state.order = next;
          state.orderPulse = 1;
          buildCurve(next, true);
          wake(650);
        }
      },
      setPhase: function (f) {
        if (destroyed) return;
        var val = Number(f);
        if (!isNaN(val)) {
          state.phase = clamp(val, 0, 1);
          wake();
        }
      },
      destroy: function () {
        if (destroyed) return;
        destroyed = true;
        if (rafId) global.cancelAnimationFrame(rafId);
        if (ro) ro.disconnect();
        global.removeEventListener('resize', resize);
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('pointermove', onPointerMove);
        canvas.removeEventListener('pointerup', endDrag);
        canvas.removeEventListener('pointercancel', endDrag);
        canvas.removeEventListener('pointerleave', onPointerLeave);
        canvas.style.touchAction = prevTouchAction;
        canvas.style.cursor = prevCursor;
      }
    };
  }

  createNeon.modes = [
    {
      id: 'stratum',
      name: 'Stratum Filament',
      subtitle: 'Astrolabe sliced-Earth filament with taut rubber slingshot waves'
    },
    {
      id: 'jelly',
      name: 'Amber Jelly',
      subtitle: 'Squishy bead chain with gooey tethers, velocity squash & live bounding box'
    }
  ];

  global.neon = createNeon;
})(typeof window !== 'undefined' ? window : globalThis);
