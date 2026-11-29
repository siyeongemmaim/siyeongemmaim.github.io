import { useEffect, useRef } from 'react'

// Framer component "framer-Y8raf" (Webtoon "Gallery" cards): tap to advance
// Image 1 -> 2 -> 3 -> 4 -> "Trigger Repeat", which snaps back to Image 1 after 850ms.
// Variant layout lives in the extracted Framer CSS (framer-v-* classes switch flex
// justify-content), so positions are animated FLIP-style like Framer's layout animations.
// Transition: spring 0.85s, bounce 0 into every variant except Image 1 (instant).

const VARIANTS = [
  { cls: 'framer-v-ezgxev', name: 'Image 1' },
  { cls: 'framer-v-had2o8', name: 'Image 2' },
  { cls: 'framer-v-1y7f6x0', name: 'Image 3' },
  { cls: 'framer-v-6wqq99', name: 'Image 4' },
  { cls: 'framer-v-1hul5ln', name: 'Trigger Repeat' },
]
const SHARP = { blur: 0, scale: 1 }
const SOFT = { blur: 6, scale: 0.8 }
// Image layer -> variant indexes in which it is sharp (copied from the component source).
const IMAGES = {
  'framer-r6jvll': [0], // 1st
  'framer-1blsxjv': [1], // 2nd
  'framer-188ua02': [2], // 3rd
  'framer-1huko7l': [1, 3], // 4th
  'framer-ek429u': [1, 4], // Loop 1st image
}
// Progress dot -> variant indexes in which it is fully opaque (otherwise 0.18).
const DOTS = {
  'framer-164jm6h': [0, 4],
  'framer-1wtqa2': [1],
  'framer-hjvmil': [2],
  'framer-108qb3j': [3],
}
const DURATION = 850
const EASE = 'cubic-bezier(0.25, 0.8, 0.25, 1)' // ~ critically damped spring (bounce 0)

export default function TapGallery({ className, children, ...rest }) {
  const ref = useRef(null)
  const idx = useRef(0)
  const timer = useRef(0)

  useEffect(() => () => clearTimeout(timer.current), [])

  const go = (next) => {
    const root = ref.current
    if (!root) return
    const animateIt = next !== 0
    const imgs = Object.keys(IMAGES).map((c) => root.querySelector(`:scope .${c}`)).filter(Boolean)
    const first = new Map(imgs.map((el) => [el, { x: el.offsetLeft + el.parentElement.offsetLeft, y: el.offsetTop + el.parentElement.offsetTop }]))
    const prevLook = new Map(imgs.map((el) => [el, lookFor(el, idx.current)]))

    root.classList.remove(VARIANTS[idx.current].cls)
    root.classList.add(VARIANTS[next].cls)
    root.setAttribute('data-framer-name', VARIANTS[next].name)
    idx.current = next

    for (const el of imgs) {
      const to = lookFor(el, next)
      const from = prevLook.get(el)
      el.style.filter = el.style.webkitFilter = `blur(${to.blur}px)`
      el.style.transform = to.scale === 1 ? 'none' : `scale(${to.scale})`
      if (!animateIt) continue
      const f = first.get(el)
      const dx = f.x - (el.offsetLeft + el.parentElement.offsetLeft)
      const dy = f.y - (el.offsetTop + el.parentElement.offsetTop)
      el.animate(
        [
          { transform: `translate(${dx}px, ${dy}px) scale(${from.scale})`, filter: `blur(${from.blur}px)` },
          { transform: `translate(0px, 0px) scale(${to.scale})`, filter: `blur(${to.blur}px)` },
        ],
        { duration: DURATION, easing: EASE },
      )
    }
    for (const [c, on] of Object.entries(DOTS)) {
      const el = root.querySelector(`:scope .${c}`)
      if (!el) continue
      const target = on.includes(next) ? '1' : '0.18'
      if (animateIt) el.animate([{ opacity: el.style.opacity }, { opacity: target }], { duration: DURATION, easing: EASE })
      el.style.opacity = target
    }
    if (next === 4) timer.current = setTimeout(() => go(0), DURATION)
  }

  const onClick = () => {
    if (idx.current === 4) return // "Trigger Repeat" has no tap handler
    go(idx.current + 1)
  }

  return (
    <div ref={ref} className={className} {...rest} onClick={onClick}>
      {children}
    </div>
  )
}

function lookFor(el, variant) {
  const cls = Object.keys(IMAGES).find((c) => el.classList.contains(c))
  return IMAGES[cls].includes(variant) ? SHARP : SOFT
}
