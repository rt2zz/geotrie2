(() => {
  const root = document.querySelector('.instrument')
  const canvas = root.querySelector('canvas')
  const get = id => document.getElementById(id)
  const slider = get('unfold')
  const play = get('play')
  for (const button of root.querySelectorAll('button')) {
    button.title = button.getAttribute('aria-label')
  }
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const picker = get('riff')
  const requested = new URLSearchParams(location.search).get('riff')
  if ([...picker.options].some(o => o.value === requested)) picker.value = requested
  function makeThread() {
    const renderer = ['jelly', 'stratum'].includes(picker.value) ? window.neon : window.astra
    return renderer(canvas, picker.value)
  }
  let thread = makeThread()
  let order = 4
  let phase = 0
  let playing = !reduced.matches
  let direction = 1
  let hold = 1800
  let last = 0
  let frame = 0
  let dragging = false
  let visible = true

  function resolution(n) {
    order = n
    get('less').disabled = n === 2
    get('more').disabled = n === 6
    get('grid').value = (2 ** n) + '×' + (2 ** n)
    thread.setOrder(n)
  }

  function show(value) {
    phase = value
    slider.value = Math.round(phase * 1000)
    slider.setAttribute('aria-valuetext', Math.round(phase * 100) + '% unfolded')
    // Ease both ends, keeping scrubbing and playback on the same timeline.
    thread.setPhase(phase * phase * (3 - 2 * phase))
  }

  function schedule() {
    cancelAnimationFrame(frame)
    thread.setPlaying(playing && visible)
    last = 0
    if (playing && visible && !dragging) frame = requestAnimationFrame(tick)
  }

  function tick(now) {
    const dt = last ? Math.min(60, now - last) : 0
    last = now
    if (hold > 0) hold -= dt
    else {
      show(Math.min(1, Math.max(0, phase + direction * dt / 3800)))
      if ((phase === 0 && direction < 0) || (phase === 1 && direction > 0)) {
        direction *= -1
        hold = phase ? 4400 : 2600
      }
    }
    frame = requestAnimationFrame(tick)
  }

  function playback(on) {
    playing = on
    play.title = on ? 'Pause animation' : 'Play animation'
    play.setAttribute('aria-label', play.title)
    play.querySelector('path').setAttribute('d', on
      ? 'M5 3h3v14H5zM12 3h3v14h-3z' : 'M5 2L18 10L5 18Z')
    schedule()
  }

  function seek(value) {
    playback(false)
    hold = 0
    direction = value === 1 ? -1 : 1
    show(value)
  }

  get('globe').onclick = () => seek(0)
  get('curve').onclick = () => seek(1)
  get('less').onclick = () => resolution(order - 1)
  get('more').onclick = () => resolution(order + 1)
  slider.oninput = () => seek(slider.valueAsNumber / 1000)
  play.onclick = () => playback(!playing)
  canvas.addEventListener('pointerdown', () => {
    dragging = true
    schedule()
  })
  const release = () => {
    if (!dragging) return
    dragging = false
    hold = 1600
    schedule()
  }
  window.addEventListener('pointerup', release)
  window.addEventListener('pointercancel', release)
  reduced.addEventListener('change', () => playback(!reduced.matches))
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting
    schedule()
  }).observe(canvas)

  picker.onchange = () => {
    thread.destroy()
    thread = makeThread()
    thread.setOrder(order)
    show(phase)
    schedule()
    const url = new URL(location.href)
    url.searchParams.set('riff', picker.value)
    history.replaceState(null, '', url)
  }

  resolution(order)
  show(0)
  playback(playing)
  root.classList.add('ready')
  root.querySelector('.controls').hidden = false
})()
