(() => {
  const textureURL = new URL('globe.jpg', document.currentScript.src);
  const clamp = t => Math.min(1, Math.max(0, t));
  const mix = (a,b,t) => a + (b-a)*t;
  const pi = Math.PI;

  // Walk adjacent cell centers, adding samples along the arcs at coarse orders.
  function hilbert(order) {
    const n = 1 << order, steps = Math.max(1, 128 / n), points = [];
    let a,b;
    for (let d = 0; d < n*n; d++) {
      let x = 0, y = 0;
      for (let s = 1, t = d; s < n; s *= 2, t >>= 2) {
        const rx = (t >> 1) & 1, ry = (t ^ rx) & 1;
        if (!ry) {
          if (rx) { x = s-1-x; y = s-1-y; }
          [x,y] = [y,x];
        }
        x += s*rx; y += s*ry;
      }
      const u = (x+.5)/n, v = 1-(y+.5)/n;
      if (d) for (let j = 0; j < steps; j++)
        points.push({u: mix(a,u,j/steps), v: mix(b,v,j/steps)});
      a = u; b = v;
    }
    points.push({u:a,v:b});
    return points;
  }

  // Project a geographic mesh and its winding thread with the same camera.
  // Longitude opens from a closed circle into a straight line.
  function project(p,f,twist) {
    const lat = (0.5-p.v)*pi;
    const arc = pi * Math.max(.0001, 1-f);
    const angle = arc*(2*p.u-1);
    const r = mix(Math.cos(lat),1,f);
    const x = Math.sin(angle)*r / Math.sin(Math.min(pi/2,arc));
    const y = mix(Math.sin(lat), 1-2*p.v, f);
    const z = r*Math.cos(angle);
    const tilt = .41*(1-f);
    const h = y*Math.cos(tilt)-z*Math.sin(tilt);
    const roll = -.18*(1-f)+twist*(p.v-.5);
    const scale = mix(.392,.344,f);
    p.x = .5+scale*(x*Math.cos(roll)-h*Math.sin(roll));
    p.y = .5-scale*(h*Math.cos(roll)+x*Math.sin(roll));
    p.z = y*Math.sin(tilt)+z*Math.cos(tilt);
  }

  function surface(redraw) {
    const plate = document.createElement('canvas');
    const gl = plate.getContext('webgl', {alpha:true,antialias:true,preserveDrawingBuffer:true});
    if (!gl) return null;
    const program = gl.createProgram();
    function shader(type,source) {
      const s = gl.createShader(type);
      gl.shaderSource(s,source);
      gl.compileShader(s);
      gl.attachShader(program,s);
      gl.deleteShader(s);
    }
    shader(gl.VERTEX_SHADER,`
      attribute vec3 point;
      attribute vec2 uv;
      varying vec2 coord;
      varying vec3 normal;
      void main(){
        normal = vec3((point.xy-.5)*vec2(2.55,-2.55),point.z);
        coord = uv;
        gl_Position = vec4(point.xy*vec2(2.,-2.)+vec2(-1.,1.),-.5*point.z,1.);
      }`);
    shader(gl.FRAGMENT_SHADER,`
      precision mediump float;
      varying vec2 coord;
      varying vec3 normal;
      uniform sampler2D earth;
      uniform float phase;
      void main(){
        vec3 color = texture2D(earth,coord).rgb;
        float light = .17+1.23*max(0.,dot(normal,vec3(-.72,.49,.59)));
        float rim = pow(1.-clamp(normal.z,0.,1.),3.)*(.5+light);
        vec3 globe = color*light + vec3(.25,.65,1.)*rim;
        gl_FragColor = vec4(mix(globe,color*.72,phase),1.);
      }`);
    gl.linkProgram(program);
    gl.useProgram(program);
    gl.enable(gl.DEPTH_TEST);
    const phase = gl.getUniformLocation(program,'phase');
    const mesh = [], indices = [];
    const cols = 96, rows = 48;
    for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
      const k = mesh.length;
      mesh.push({u:i/cols,v:j/rows});
      if (i<cols && j<rows) indices.push(k,k+1,k+cols+1,k+1,k+cols+2,k+cols+1);
    }
    const vertices = new Float32Array(mesh.length*5);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,new Uint16Array(indices),gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
    for (const [name,count,offset] of [['point',3,0],['uv',2,12]]) {
      const loc = gl.getAttribLocation(program,name);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc,count,gl.FLOAT,false,20,offset);
    }
    const img = new Image();
    let loaded = false, previousPhase = -1;
    img.onload = () => {
      gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());
      try {
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGB,gl.RGB,gl.UNSIGNED_BYTE,img);
      } catch (err) {
        // Local file previews may disallow texture uploads. Keep the thread usable.
        if (err.name === 'SecurityError') return;
        throw err;
      }
      gl.generateMipmap(gl.TEXTURE_2D);
      loaded = true;
      redraw();
    };
    img.src = textureURL;
    return {
      draw(ctx,f,twist,size) {
        if (!loaded) return;
        if (plate.width !== size || plate.height !== size) {
          plate.width = plate.height = size;
          gl.viewport(0,0,size,size);
        } else if (previousPhase===f) {
          ctx.drawImage(plate,0,0,1,1);
          return;
        }
        previousPhase=f;
        let i = 0;
        for (const p of mesh) {
          project(p,f,twist);
          vertices[i++] = p.x; vertices[i++] = p.y; vertices[i++] = p.z;
          vertices[i++] = p.u; vertices[i++] = p.v;
        }
        gl.bufferData(gl.ARRAY_BUFFER,vertices,gl.DYNAMIC_DRAW);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.uniform1f(phase,f);
        gl.drawElements(gl.TRIANGLES,indices.length,gl.UNSIGNED_SHORT,0);
        ctx.drawImage(plate,0,0,1,1);
      },
      destroy() {
        img.onload = null;
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      }
    };
  }

  window.astra = (canvas,mode='atlas') => {
    const ctx = canvas.getContext('2d');
    const spring = mode === 'spring' || mode === 1;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    let visible = true, playing = !reduced.matches, clock = .17;
    let order = 4, points = hilbert(order), phase = 0, frame, last = 0, drag, touch;
    const original = [canvas.style.cursor,canvas.style.touchAction];
    canvas.style.cursor = 'grab';
    canvas.style.touchAction = 'none';
    let dirty = true;
    function redraw() {
      dirty = true;
      if (visible && !frame) frame = requestAnimationFrame(draw);
    }
    const globe = surface(redraw);
    const sizeObserver = new ResizeObserver(redraw);
    sizeObserver.observe(canvas);
    const visibility = new IntersectionObserver(([entry])=>{
      visible = entry.isIntersecting;
      if (visible) redraw();
    });
    visibility.observe(canvas);

    function draw(time) {
      frame = 0;
      if (!visible) return;
      if (playing || drag) frame = requestAnimationFrame(draw);
      if (time-last<1000/65 && !dirty) return;
      const dt = Math.min(.033,(time-last)/1000);
      last = time;
      dirty = false;
      const size = Math.round(canvas.clientWidth*Math.min(devicePixelRatio,2));
      if (!size) return;
      if (canvas.width !== size || canvas.height !== size) canvas.width = canvas.height = size;
      ctx.setTransform(size,0,0,size,0,0);
      ctx.clearRect(0,0,1,1);
      const f = phase, twist = spring ? Math.sin(f*pi)*2.3 : 0;
      if (playing) clock += dt;
      const halo = ctx.createRadialGradient(.5,.5,.32,.5,.5,.455);
      halo.addColorStop(0,'#11233c');
      halo.addColorStop(.51,'#19518c');
      halo.addColorStop(.54,'#4184b0');
      halo.addColorStop(.58,'#103053');
      halo.addColorStop(1,'#03060900');
      ctx.fillStyle = halo;
      ctx.globalAlpha = (1-f)**4;
      ctx.fillRect(0,0,1,1);
      ctx.globalAlpha = 1-f*(spring ? 1 : .53);
      globe?.draw(ctx,f,twist,size);
      ctx.globalAlpha = 1;

      if (drag) {
        // Damped oscillation about the pointer while held, then about rest.
        const anchor = points[drag.index];
        project(anchor,f,twist);
        for (const axis of ['x','y']) {
          const target = touch ? touch[axis]-anchor[axis] : 0;
          const vel = 'v'+axis;
          drag[vel] += ((target-drag[axis])*280-drag[vel]*(touch ? 24 : 6))*dt;
          drag[axis] += drag[vel]*dt;
        }
        if (!touch && Math.hypot(drag.x,drag.y,drag.vx,drag.vy)<.001) drag = null;
      }
      const paths = Array.from({length:12},()=>new Path2D());
      const head = Math.floor((clock/9%1)*points.length);
      let prev, lastBin;
      for (let i = 0; i < points.length; i++) {
        const p = points[i];
        project(p,f,twist);
        if (drag) {
          const q = points[drag.index];
          const distance = spring ? Math.abs(i-drag.index)/38 :
            Math.hypot(q.u-p.u,q.v-p.v)*10;
          const weight = Math.exp(-distance*distance);
          p.x += drag.x*weight; p.y += drag.y*weight;
        }
        const front = clamp(p.z*12 + .35 + f*2);
        p.alpha = mix(front*(.14+.08*p.z),1,f);
        const tail = (head-i+points.length)%points.length/points.length;
        const light = Math.max(0,1-tail*15);
        const bin = Math.round(clamp(p.alpha*.73+light*light*front*.66)*11);
        if (prev && bin) {
          if (bin!==lastBin) paths[bin].moveTo(prev.x,prev.y);
          paths[bin].lineTo(p.x,p.y);
        }
        lastBin = bin;
        prev = p;
      }
      const ink = ctx.createLinearGradient(.22,.18,.78,.82);
      ink.addColorStop(0,spring?'#ffa44d':'#6cbeff');
      ink.addColorStop(.47,'#ffdb91');
      ink.addColorStop(1,'#ff932e');
      ctx.lineCap = ctx.lineJoin = 'round';
      ctx.lineWidth = (.0056-(order-2)*.0008)*(.72+.28*f);
      for (let i = 1; i < paths.length; i++) {
        ctx.strokeStyle = i>=9 ? '#fff9de' : ink;
        ctx.globalAlpha = i/11;
        ctx.stroke(paths[i]);
      }
      const bead = points[drag ? drag.index : head];
      ctx.globalAlpha = drag ? 1 : clamp(bead.alpha*5);
      const glow = ctx.createRadialGradient(bead.x,bead.y,0,bead.x,bead.y,.045);
      glow.addColorStop(0,'#ffffff');
      glow.addColorStop(.14,'#fff0ac');
      glow.addColorStop(.22,'#ffac42ad');
      glow.addColorStop(1,'#ff850000');
      ctx.fillStyle = glow;
      ctx.fillRect(bead.x-.05,bead.y-.05,.1,.1);
      ctx.globalAlpha = 1;
    }

    function cursor(e) {
      const r = canvas.getBoundingClientRect();
      return {x:(e.clientX-r.left)/r.width,y:(e.clientY-r.top)/r.height,id:e.pointerId};
    }
    function down(e) {
      if (touch || e.button!==0) return;
      const pos = cursor(e);
      let best = Infinity, index = 0;
      points.forEach((p,i)=>{
        const d = (p.x-pos.x)**2+(p.y-pos.y)**2;
        if (p.alpha>0 && d<best) { best=d; index=i; }
      });
      if (best>.05) return;
      touch = pos;
      drag = {x:0,y:0,vx:0,vy:0,index};
      canvas.setPointerCapture(e.pointerId);
      canvas.style.cursor = 'grabbing';
      redraw();
    }
    function move(e) {
      if (touch?.id===e.pointerId) touch=cursor(e);
    }
    function up(e) {
      if (touch?.id!==e.pointerId) return;
      touch = null;
      canvas.style.cursor = 'grab';
    }
    const events = {pointerdown:down,pointermove:move,pointerup:up,pointercancel:up,lostpointercapture:up};
    for (const [name,fn] of Object.entries(events)) canvas.addEventListener(name,fn);
    frame = requestAnimationFrame(draw);
    return {
      setOrder(n) {
        n = Math.min(6,Math.max(2,Math.round(n)));
        if (n===order) return;
        points = hilbert(order=n);
        if (touch) canvas.releasePointerCapture(touch.id);
        touch = drag = null;
        canvas.style.cursor = 'grab';
        redraw();
      },
      setPlaying(on) {
        if (playing===!!on) return;
        playing = !!on;
        redraw();
      },
      setPhase(f) {
        if (clamp(f)!==phase) redraw();
        phase = clamp(f);
      },
      destroy() {
        cancelAnimationFrame(frame);
        visibility.disconnect();
        sizeObserver.disconnect();
        globe?.destroy();
        for (const [name,fn] of Object.entries(events)) canvas.removeEventListener(name,fn);
        [canvas.style.cursor,canvas.style.touchAction] = original;
      }
    };
  };
})();
