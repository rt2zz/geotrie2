// Each Hilbert cell has a central patch and a bridge to each neighbor in
// traversal order. Closing the cuts expands the patches to tile the sphere.
function earthStrip(canvas) {
  const gl = canvas.getContext('webgl', {alpha:true, antialias:true})
  if (!gl) return null
  const program = gl.createProgram()
  function shader(type, source) {
    const s = gl.createShader(type)
    gl.shaderSource(s, source)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s))
    gl.attachShader(program, s)
  }
  shader(gl.VERTEX_SHADER, `
    attribute vec2 original, opened;
    attribute float along, bottom, wall;
    uniform float phase, n, grab, tug;
    uniform vec2 pull;
    varying vec2 uv;
    varying vec3 normal;
    varying float depth, side, index, cut;

    void main() {
      float bend = smoothstep(.28,1.,phase);
      float gap = smoothstep(.0,.44,phase);
      float distance = (along-grab)/max(1.4,n*.20);
      float influence = exp(-distance*distance);
      cut = max(gap, tug * smoothstep(.0,.2,influence));
      uv = mix(original, opened, cut);
      float lat = (0.5-uv.y)*3.14159265;
      float arc = max(.001,3.14159265*(1.-bend));
      float lon = (uv.x*2.-1.)*arc;
      float r = mix(cos(lat),1.,bend);
      vec3 p = vec3(r*sin(lon)/sin(min(arc,1.5707963)),
                    mix(sin(lat),1.-2.*uv.y,bend), r*cos(lon));
      normal = vec3(cos(lat)*sin(lon),sin(lat),cos(lat)*cos(lon));
      normal = normalize(mix(normal,vec3(0,0,1),bend));
      float tilt = .39*(1.-bend);
      mat2 turn = mat2(cos(tilt),sin(tilt),-sin(tilt),cos(tilt));
      p.yz = turn*p.yz;
      normal.yz = turn*normal.yz;
      float roll = .17*(1.-bend);
      mat2 spin = mat2(cos(roll),sin(roll),-sin(roll),cos(roll));
      p.xy = spin*p.xy;
      normal.xy = spin*normal.xy;
      p *= .81;
      p -= bottom*cut*min(.08,.58/n)*(normal + vec3(-.37,.48,0.));
      p.xy += influence*pull;
      p.z += influence*min(.62,length(pull)*1.6);
      gl_Position = vec4(p.xy,-p.z*.52,1.);
      depth = bottom;
      side = wall;
      index = along;
    }
  `)
  shader(gl.FRAGMENT_SHADER, `
    precision highp float;
    uniform sampler2D earth;
    uniform bool picking;
    uniform float phase;
    varying vec2 uv;
    varying vec3 normal;
    varying float depth, side, index, cut;
    void main() {
      if (picking) {
        float id = floor(index*8.+.5)+1.;
        gl_FragColor = vec4(mod(id,256.),floor(id/256.),0.,255.)/255.;
        return;
      }
      vec3 N = normalize(normal);
      float light = max(0.,dot(N,normalize(vec3(-.64,.55,.71))));
      vec3 land = texture2D(earth,uv).rgb;
      float rim = pow(1.-abs(N.z),3.);
      vec3 color = land*(.26+light*1.14+(.15-.33*light)*cut);
      color += vec3(.19,.52,1.)*rim*(.36+light)*(1.-phase);
      color += vec3(.01,.04,.09)*cut;
      if (side > .5) {
        color = mix(vec3(1.,.63,.21),vec3(.25,.084,.026),sqrt(depth));
        color += vec3(.28,.32,.22)*exp(-depth*13.);
        color *= .65+.35*light;
      }
      gl_FragColor = vec4(color,1.);
    }
  `)
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program))
  gl.useProgram(program)
  gl.enable(gl.DEPTH_TEST)
  gl.disable(gl.DITHER)
  const uniform = name => gl.getUniformLocation(program,name)
  const phaseLoc = uniform('phase'), grabLoc = uniform('grab'), pullLoc = uniform('pull')
  const tugLoc = uniform('tug'), pickLoc = uniform('picking')
  gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer())
  let offset = 0
  for (const [name,size] of Object.entries({original:2,opened:2,along:1,bottom:1,wall:1})) {
    const loc = gl.getAttribLocation(program,name)
    gl.enableVertexAttribArray(loc)
    gl.vertexAttribPointer(loc,size,gl.FLOAT,false,28,offset)
    offset += size*4
  }
  let count = 0, phase = 0, loaded = false, frame = 0

  function cell(d,n) {
    let x = 0, y = 0
    for (let s=1;s<n;s*=2,d>>=2) {
      const a = (d>>1)&1, b = (d^a)&1
      if (!b) {
        if (a) { x=s-1-x; y=s-1-y }
        ;[x,y]=[y,x]
      }
      x+=a*s
      y+=b*s
    }
    return [x,n-1-y]
  }

  function setOrder(order) {
    const n = 2 ** order
    const cells = Array.from({length:n*n},(_,i)=>cell(i,n))
    const data = []
    const steps = Math.max(2,96/n)
    const half = .31
    function quad(a,b,c,d) { data.push(...a,...b,...c,...a,...c,...d) }
    for (let i=0;i<cells.length;i++) {
      const [x,y] = cells[i]
      const dirs = [[1,0],[0,1],[-1,0],[0,-1]]
      const link = dirs.map(([dx,dy]) => {
        for (const sign of [-1,1]) {
          const next = cells[i+sign]
          if (next && next[0]===x+dx && next[1]===y+dy) return sign
        }
        return 0
      })
      // Keep a shared path coordinate along every bridge, including turns.
      function vertex(u,v,bridge=-1,layer=0,wall=0) {
        const dx = bridge===0 || bridge===2, dy = bridge===1 || bridge===3
        const along = bridge>=0 ? link[bridge]*.5 :
          .31*(Math.max(u,0)*link[0]+Math.max(v,0)*link[1]+
               Math.max(-u,0)*link[2]+Math.max(-v,0)*link[3])
        return [(x+.5+u*.5)/n,(y+.5+v*.5)/n,
          (x+.5+u*(dx ? .5 : half))/n,(y+.5+v*(dy ? .5 : half))/n,i+along,layer,wall]
      }
      const grid = Array.from({length:steps+1},(_,j)=>2*j/steps-1)
      for(let j=0;j<steps;j++) for(let k=0;k<steps;k++) {
        const a=grid[j], b=grid[j+1], c=grid[k], d=grid[k+1]
        quad(vertex(a,c),vertex(b,c),vertex(b,d),vertex(a,d))
      }
      dirs.forEach(([dx,dy],side)=>{
        const edge = (t,outer=false,layer=0,wall=0) =>
          vertex(dx-dy*t,dy+dx*t,outer?side:-1,layer,wall)
        function face(a,b,outerA,outerB) {
          quad(edge(a,outerA,0,1),edge(b,outerB,0,1),
               edge(b,outerB,1,1),edge(a,outerA,1,1))
        }
        for (let j=0;j<steps;j++) {
          const a=grid[j], b=grid[j+1]
          if (link[side]) quad(edge(a),edge(b),edge(b,true),edge(a,true))
          else face(a,b,false,false)
        }
        if (link[side]) for (const t of [-1,1]) face(t,t,false,true)
      })
    }
    gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(data),gl.STATIC_DRAW)
    gl.uniform1f(uniform('n'),n)
    count = data.length/7
    drag = null
    request()
  }

  let drag = null
  function render(picking=false) {
    gl.uniform1f(phaseLoc,phase)
    gl.uniform1i(pickLoc,picking)
    gl.uniform1f(grabLoc,drag?.index ?? -100)
    gl.uniform2f(pullLoc,drag?.x || 0,drag?.y || 0)
    gl.uniform1f(tugLoc,Math.min(1,Math.hypot(drag?.x||0,drag?.y||0)*9))
    gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT)
    gl.drawArrays(gl.TRIANGLES,0,count)
  }
  function request() {
    if (loaded && !frame) frame = requestAnimationFrame(draw)
  }
  function draw(now) {
    frame = 0
    const size = Math.round(canvas.clientWidth*Math.min(devicePixelRatio,2))
    if (canvas.width!==size || canvas.height!==size) {
      canvas.width=canvas.height=size
      gl.viewport(0,0,size,size)
    }
    if (drag && drag.id===null) {
      // Closed-form damped spring keeps the return time independent of frame rate.
      const t = Math.max(0, now-drag.released)/1000
      const k = Math.exp(-5*t)*(Math.cos(14*t)+5/14*Math.sin(14*t))
      drag.x = drag.dx*k
      drag.y = drag.dy*k
      if (t>1.6) drag=null
      else request()
    }
    render()
  }
  // Pick the visible surface, even where the strip crosses itself.
  canvas.addEventListener('pointerdown',e=>{
    if (!loaded || !e.isPrimary || e.button!==0) return
    const r=canvas.getBoundingClientRect()
    render(true)
    const pixel=new Uint8Array(4)
    gl.readPixels(Math.floor((e.clientX-r.left)*canvas.width/r.width),
      Math.floor((r.bottom-e.clientY)*canvas.height/r.height),1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel)
    render()
    const id=pixel[0]+256*pixel[1]
    if (!id) return
    canvas.setPointerCapture(e.pointerId)
    drag={id:e.pointerId,index:(id-1)/8,startX:e.clientX,startY:e.clientY,x:0,y:0}
  })
  canvas.addEventListener('pointermove',e=>{
    if (drag?.id!==e.pointerId) return
    drag.x=2*(e.clientX-drag.startX)/canvas.clientWidth
    drag.y=2*(drag.startY-e.clientY)/canvas.clientWidth
    request()
  })
  canvas.addEventListener('lostpointercapture',e=>{
    if (drag?.id!==e.pointerId) return
    drag.id=null
    drag.dx=drag.x
    drag.dy=drag.y
    drag.released=performance.now()
    request()
  })
  new ResizeObserver(request).observe(canvas)
  const img = new Image()
  img.onload=()=>{
    gl.bindTexture(gl.TEXTURE_2D,gl.createTexture())
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGB,gl.RGB,gl.UNSIGNED_BYTE,img)
    gl.generateMipmap(gl.TEXTURE_2D)
    loaded=true
    request()
    canvas.closest('.instrument').classList.add('ready')
    canvas.closest('.instrument').querySelector('.controls').hidden=false
  }
  img.src='globe.jpg'
  return {setOrder, setPhase(value){phase=value;request()}}
}
