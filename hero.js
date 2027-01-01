(() => {
  const root = document.querySelector('.instrument')
  const canvas = root.querySelector('canvas')
  const get = id => document.getElementById(id)
  const globe = earthStrip(canvas, () => {
    if (reduced.matches) globe.setPhase(1)
    else replay(1200)
  })
  if (!globe) return
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let order = 4
  function resolution(n) {
    order = n
    get('less').disabled = n === 2
    get('more').disabled = n === 6
    get('grid').value = (2 ** n) + '×' + (2 ** n)
    globe.setOrder(n)
  }
  let frame
  function replay(delay) {
    cancelAnimationFrame(frame)
    const start = performance.now() + delay
    function tick(now) {
      const t = Math.max(0, Math.min(1, (now-start)/2100))
      globe.setPhase(t*t*(3-2*t))
      if (t<1) frame=requestAnimationFrame(tick)
    }
    tick(performance.now())
  }
  get('replay').onclick = () => replay(200)
  get('less').onclick = () => resolution(order - 1)
  get('more').onclick = () => resolution(order + 1)
  resolution(order)
})()
