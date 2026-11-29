import { useEffect, useRef } from 'react'

// Framer "Counter" code component: counts start -> end when the layer enters view
// (spring, bounce 0, ~2s, no replay). The first <h1> is an invisible sizer that
// holds the final value; the second is the visible, animated one.
export default function Counter({ end, start = 0, suffix = '', duration = 2000, className, children }) {
  const ref = useRef(null)
  useEffect(() => {
    const root = ref.current
    if (!root) return
    const [sizer, display] = root.querySelectorAll('h1')
    if (sizer) sizer.textContent = `${end}${suffix}`
    if (!display) return
    display.textContent = `${start}${suffix}`
    let raf = 0
    const io = new IntersectionObserver(([e]) => {
      if (!e.isIntersecting) return
      io.disconnect()
      const t0 = performance.now()
      const tick = (now) => {
        const p = Math.min(1, (now - t0) / duration)
        const eased = 1 - Math.pow(1 - p, 4) * (1 + 4 * p) // critically-damped spring approximation
        display.textContent = `${Math.round(start + (end - start) * eased)}${suffix}`
        if (p < 1) raf = requestAnimationFrame(tick)
      }
      raf = requestAnimationFrame(tick)
    })
    io.observe(root)
    return () => { io.disconnect(); cancelAnimationFrame(raf) }
  }, [end, start, suffix, duration])
  return <div ref={ref} className={className}>{children}</div>
}
