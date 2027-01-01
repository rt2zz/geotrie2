// Each Hilbert cell has a central patch and a bridge to each neighbor in
// traversal order. Closing the cuts expands the patches to tile the sphere.
function earthStrip(canvas, onReady) {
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
    attribute float bottom, wall, edge;
    uniform float phase;
    varying vec2 uv;
    varying vec3 normal;
    varying float depth, side, distanceToCut;
    void main() {
      uv = mix(original, opened, phase);
      float lat = (.5-uv.y)*3.14159265;
      float lon = (uv.x-.5)*6.2831853-.15;
      normal = vec3(cos(lat)*sin(lon),sin(lat),cos(lat)*cos(lon));
      normal.yz = mat2(cos(.39),sin(.39),-sin(.39),cos(.39))*normal.yz;
      normal.xy = mat2(cos(.17),sin(.17),-sin(.17),cos(.17))*normal.xy;
      vec3 p = normal * .82 * (1.-bottom*.985);
      gl_Position = vec4(p.xy,-p.z,1.);
      depth = bottom;
      side = wall;
      distanceToCut = edge;
    }
  `)
  shader(gl.FRAGMENT_SHADER, `
    precision highp float;
    uniform sampler2D earth;
    uniform float phase;
    varying vec2 uv;
    varying vec3 normal;
    varying float depth, side, distanceToCut;
    void main() {
      vec3 N = normalize(normal);
      if (N.z < 0.) discard;
      float light = max(0.,dot(N,normalize(vec3(-.64,.55,.71))));
      vec3 color;
      if (side > .5) {
        // A cool broken crust with an incandescent mantle below it.
        float strata = .86+.14*sin(depth*240.+sin(uv.x*67.)*2.);
        float heat = 1.-exp(-depth*13.);
        float ember = .83+.17*sin(uv.x*49.+sin(uv.y*43.)*3.);
        color = vec3(.21,.075,.043)*strata*(.55+light);
        color += vec3(.58,.14,.025)*exp(-depth*95.);
        color += vec3(1.25,.30,.018)*heat*ember;
        color += vec3(.4,.57,.16)*heat*heat*heat;
        color *= smoothstep(0.,.16,phase);
      } else {
        color = texture2D(earth,uv).rgb*(.27+light*1.12);
        color += vec3(.19,.52,1.)*pow(1.-N.z,3.)*(.36+light);
        color += vec3(.015,.036,.068)*phase;
        color += vec3(.35,.087,.012)*exp(-distanceToCut*17.)*phase;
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
  const phaseLoc = uniform('phase')
  gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer())
  let offset = 0
  for (const [name,size] of Object.entries({original:2,opened:2,bottom:1,wall:1,edge:1})) {
    const loc = gl.getAttribLocation(program,name)
    gl.enableVertexAttribArray(loc)
    gl.vertexAttribPointer(loc,size,gl.FLOAT,false,28,offset)
    offset += size*4
  }
  let count = 0, surfaceCount = 0, phase = 0, loaded = false, frame = 0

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

  // Consecutive children 4d..4d+3 traverse their parent's square in
  // the correct orientation, so refined and coarse runs stay connected.
  let order = 4, points = [], pointer = null, previous = []
  const dirs = [[1,0],[0,1],[-1,0],[0,-1]]
  function refine() {
    const leaves = []
    function visit(d,n,level) {
      const [x,y] = cell(d,n)
      const u = (x+.5)/n, v = (y+.5)/n
      if (points.length && n<256 && level<4) {
        const lat = (.5-v)*Math.PI, lon = (u-.5)*2*Math.PI-.15
        const a = Math.cos(lat)*Math.sin(lon), b = Math.sin(lat), c = Math.cos(lat)*Math.cos(lon)
        // Same camera as the vertex shader. Measure distance on the sphere
        // so the brush cannot reach through the limb onto the far side.
        const h = b*Math.cos(.39)-c*Math.sin(.39)
        const px = a*Math.cos(.17)-h*Math.sin(.17)
        const py = h*Math.cos(.17)+a*Math.sin(.17)
        const pz = b*Math.sin(.39)+c*Math.cos(.39)
        const radius = .32*Math.pow(.72,level)+2.9/n
        const limit = 1-radius*radius/2
        let hits = 0
        for (const p of points) {
          if (px*p.x+py*p.y+pz*p.z > limit && ++hits >= [1,6,13,22][level]) {
            for (let j=0;j<4;j++) visit(4*d+j,n*2,level+1)
            return
          }
        }
      }
      leaves.push({u,v,n,d})
    }
    const n = 2**order
    for (let d=0;d<n*n;d++) visit(d,n,0)
    if (leaves.length===previous.length &&
        leaves.every((c,i)=>c.n===previous[i].n && c.d===previous[i].d)) return
    previous = leaves
    build(leaves)
  }

  function build(cells) {
    const data = [], walls = []
    function quad(a,b,c,d) { data.push(...a,...b,...c,...a,...c,...d) }
    for (let i=0;i<cells.length;i++) {
      const {u,v,n} = cells[i]
      const steps = Math.max(2,96/n)
      const half = .365/n
      const link = dirs.map(([dx,dy]) => [cells[i-1],cells[i+1]].find(next =>
        next && (next.u-u)*dx+(next.v-v)*dy === .5/n+.5/next.n))
      function vertex(x,y) {
        const edge = Math.min(link[0]?2:1-x,link[1]?2:1-y,
                              link[2]?2:1+x,link[3]?2:1+y,
                              Math.hypot(1-Math.abs(x),1-Math.abs(y)))
        return [u+x*.5/n,v+y*.5/n,u+x*half,v+y*half,0,0,edge]
      }
      const grid = Array.from({length:steps+1},(_,j)=>2*j/steps-1)
      for(let j=0;j<steps;j++) for(let k=0;k<steps;k++) {
        const a=grid[j], b=grid[j+1], c=grid[k], d=grid[k+1]
        quad(vertex(a,c),vertex(b,c),vertex(b,d),vertex(a,d))
      }
      // Extrude each exposed edge radially, leaving the two path exits open.
      function face(a,b) {
        const A=a.slice(), B=b.slice()
        A[5]=B[5]=1
        const C=B.slice(), D=A.slice()
        C[4]=D[4]=1
        walls.push(...A,...B,...C,...A,...C,...D)
      }
      dirs.forEach(([dx,dy],side)=>{
        const next = link[side]
        const edge = t => vertex(dx-dy*t,dy+dx*t)
        // A coarse bridge tapers to the fine cell's port at a level change.
        function port(t) {
          const small = next.n>n ? next : cells[i]
          const cx = dx ? u+dx*.5/n : small.u
          const cy = dy ? v+dy*.5/n : small.v
          return [cx-dy*t*.5/small.n,cy+dx*t*.5/small.n,
                  cx-dy*t*.365/small.n,cy+dx*t*.365/small.n,0,0,1-Math.abs(t)]
        }
        for (let j=0;j<steps;j++) {
          const a=grid[j], b=grid[j+1]
          if (next) quad(edge(a),edge(b),port(b),port(a))
          else face(edge(a),edge(b))
        }
        if (next) for (const t of [-1,1]) face(edge(t),port(t))
      })
    }
    const buffer = new Float32Array(data.length+walls.length)
    buffer.set(data)
    buffer.set(walls,data.length)
    gl.bufferData(gl.ARRAY_BUFFER,buffer,gl.DYNAMIC_DRAW)
    surfaceCount = data.length/7
    count = buffer.length/7
    request()
  }

  // A short history of brush samples makes dwell local. Drain the oldest
  // samples first so the fine turns recede behind a moving pointer.
  let timer = 0
  function sample() {
    timer=0
    if (pointer) points.push(pointer)
    if (!pointer || points.length>25) points.splice(0,pointer ? 1 : 2)
    refine()
    if (points.length && !(points.length===25 && points.every(p=>p===pointer))) {
      timer=setTimeout(sample,90)
    }
  }
  function leave() {
    pointer=null
    if (points.length && !timer) sample()
  }
  function move(e) {
    if (!e.isPrimary) return
    const r=canvas.getBoundingClientRect()
    const x=((e.clientX-r.left)/r.width*2-1)/.82
    const y=(1-(e.clientY-r.top)/r.height*2)/.82
    const z=1-x*x-y*y
    if (z<0) return leave()
    pointer={x,y,z:Math.sqrt(z)}
    if (!timer) sample()
  }
  canvas.addEventListener('pointerdown',e=>{
    if (e.isPrimary) canvas.setPointerCapture(e.pointerId)
    move(e)
  })
  canvas.addEventListener('pointermove',move)
  canvas.addEventListener('pointerup',e=>{ if (e.pointerType!=='mouse') leave() })
  for (const event of ['pointerleave','pointercancel']) {
    canvas.addEventListener(event,leave)
  }
  window.addEventListener('blur',leave)

  function request() {
    if (loaded && !frame) frame=requestAnimationFrame(draw)
  }
  function draw() {
    frame=0
    const size=Math.round(canvas.clientWidth*Math.min(devicePixelRatio,2))
    if (canvas.width!==size || canvas.height!==size) {
      canvas.width=canvas.height=size
      gl.viewport(0,0,size,size)
    }
    gl.uniform1f(phaseLoc,phase)
    gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT)
    gl.drawArrays(gl.TRIANGLES,0,phase ? count : surfaceCount)
  }
  new ResizeObserver(request).observe(canvas)
  const img = new Image()
  img.onload=()=>{
    gl.bindTexture(gl.TEXTURE_2D,gl.createTexture())
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGB,gl.RGB,gl.UNSIGNED_BYTE,img)
    gl.generateMipmap(gl.TEXTURE_2D)
    loaded=true
    onReady()
    request()
    canvas.closest('.instrument').classList.add('ready')
    canvas.closest('.instrument').querySelector('.controls').hidden=false
  }
  img.src='globe.jpg'
  return {setOrder(value){order=value;refine()}, setPhase(value){if (phase!==value) {phase=value;request()}}}
}
