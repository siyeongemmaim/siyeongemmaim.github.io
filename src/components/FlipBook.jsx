import { useRef } from 'react'

// Framer "FlipBook" code component (Gecko lookbook). Click flips the next page
// (rotateY -180deg, 0.7s, ease [.4,0,.2,1]); after the last page, a click closes the book
// (pages swing back in reverse, 0.5s each, staggered 80ms). The original component also
// declares a slide-right on first click, but it never takes effect on the live site, so it's omitted.
// The page markup comes from Framer's server render and is passed through as children.
const EASE_IN_OUT = 'cubic-bezier(0.42, 0, 0.58, 1)'

export default function FlipBook({ className, children }) {
  const ref = useRef(null)
  const state = useRef({ flipped: 0, busy: false })

  const parts = () => {
    const stage = ref.current?.firstElementChild
    const book = stage?.firstElementChild
    return { book, pages: book ? [...book.children] : [] }
  }

  const setZ = (pages, g) => {
    const h = pages.length
    pages.forEach((p, n) => {
      const flipped = n < g
      p.style.zIndex = String(n === g - 1 ? 100 : flipped ? n : h - n)
    })
  }

  const animate = (el, transform, duration, easing) =>
    new Promise((resolve) => {
      el.style.transition = `transform ${duration}ms ${easing}`
      el.style.transform = transform
      setTimeout(resolve, duration)
    })

  const onClick = async () => {
    const s = state.current
    if (s.busy) return
    const { book, pages } = parts()
    if (!book) return
    const h = pages.length
    s.busy = true
    try {
      if (s.flipped === 0) {
        book.dataset.shadow = book.dataset.shadow ?? book.style.boxShadow
        book.style.boxShadow = '0px 0px 0px transparent'
      }
      if (s.flipped < h) {
        const page = pages[s.flipped]
        s.flipped += 1
        setZ(pages, s.flipped)
        await animate(page, 'rotateY(-180deg)', 700, 'cubic-bezier(0.4, 0, 0.2, 1)')
      } else {
        for (let i = h - 1; i >= 0; i--) {
          animate(pages[i], 'rotateY(0deg)', 500, EASE_IN_OUT)
          await new Promise((r) => setTimeout(r, 80))
        }
        s.flipped = 0
        setZ(pages, 0)
        book.style.boxShadow = book.dataset.shadow ?? ''
      }
    } finally {
      s.busy = false
    }
  }

  return (
    <div ref={ref} className={className} onClick={onClick}>
      {children}
    </div>
  )
}
