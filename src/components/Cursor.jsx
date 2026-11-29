import { useEffect, useRef, useState } from 'react'

const RED = 'var(--token-d57a53af-401a-4d06-a5a6-530054ebcbe7, rgb(255, 0, 21))'

// Cursor ids used by the Framer site:
//  1ctwlc3 -> "Variant 1" (dot), c716c1 -> "Variant 2 - Clickable" (arrow), 10g1uae -> "Variant 3 - Not Clickable"
const VARIANT_BY_ID = { '1ctwlc3': 'dot', c716c1: 'click', '10g1uae': 'blocked' }

export default function Cursor() {
  const ref = useRef(null)
  const [variant, setVariant] = useState('dot')
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const fine = window.matchMedia('(pointer: fine)').matches
    if (!fine) return
    document.documentElement.classList.add('custom-cursor')
    const move = (e) => {
      const cursorEl = ref.current
      if (cursorEl) cursorEl.style.transform = `translate(${e.clientX}px, ${e.clientY}px) translate(-50%, -50%)`
      const el = e.target instanceof Element ? e.target : null
      // Any real link (in-site page or off-site) gets the top-right arrow — except the back arrow,
      // which keeps the regular dot.
      if (el?.closest('a[href]') && !el.closest('[data-back-link]')) { setVariant('click'); setVisible(true); return }
      const target = el?.closest('[data-framer-cursor]')
      const v = VARIANT_BY_ID[target?.getAttribute('data-framer-cursor')] ?? 'dot'
      setVariant(v === 'click' ? 'dot' : v) // "clickable" only when it actually links somewhere
      setVisible(true)
    }
    const leave = () => setVisible(false)
    window.addEventListener('pointermove', move, { passive: true })
    document.documentElement.addEventListener('pointerleave', leave)
    return () => {
      window.removeEventListener('pointermove', move)
      document.documentElement.removeEventListener('pointerleave', leave)
      document.documentElement.classList.remove('custom-cursor')
    }
  }, [])

  return (
    <div ref={ref} className="site-cursor" aria-hidden="true" style={{ opacity: visible ? 1 : 0 }}>
      <svg viewBox="0 0 20 20" width="20" height="20" overflow="visible">
        {variant === 'dot' && (
          <path d="M 10 0 C 15.523 0 20 4.477 20 10 C 20 15.523 15.523 20 10 20 C 4.477 20 0 15.523 0 10 C 0 4.477 4.477 0 10 0 Z" fill={RED} />
        )}
        {variant === 'click' && (
          <path d="M 4.025 0 L 20 0 L 20 18.498 L 14.955 18.498 L 14.955 5.045 L 4.025 5.045 Z M 0 16.435 L 15.695 0.74 L 19.26 4.305 L 3.565 20 Z" fill={RED} />
        )}
        {variant === 'blocked' && (
          <>
            <path d="M 10 0 C 15.523 0 20 4.477 20 10 C 20 15.523 15.523 20 10 20 C 4.477 20 0 15.523 0 10 C 0 4.477 4.477 0 10 0 Z" fill="transparent" strokeWidth="5" stroke={RED} />
            <path d="M 4 2 L 16 17.6" strokeWidth="5" stroke={RED} />
          </>
        )}
      </svg>
    </div>
  )
}
