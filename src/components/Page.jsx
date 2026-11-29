import { useLayoutEffect, useEffect, useRef } from 'react'
import { useLocation, useNavigationType } from 'react-router-dom'
import { getLenis } from '../lib/lenis.js'
import THRESHOLDS from '../lib/revealThresholds.json'

// Framer "Appear" scroll effect used across the site:
// enter { opacity: 0, y: 150 } -> { opacity: 1, y: 0 }, tween 1s, ease [0, 0, 0, 1], once.
const REVEAL_EASE = 'cubic-bezier(0, 0, 0, 1)'
const isRevealStyle = (el) => el.style.opacity === '0' && /translateY\(150px\)/.test(el.style.transform)

// Content blocks that get the same scroll-appear effect even where Framer didn't set one.
const BLOCK_SELECTOR = [
  '[data-framer-component-type="RichTextContainer"]',
  '[data-framer-component-type="SVG"]',
  '.framer-1cfzyfg-container', // stickers
  '.framer-5xzkus-container', // flip book
  '.framer-Y8raf', // tap galleries
].join(',')

function collectBlocks(root) {
  const framerRoot = root.querySelector('[data-framer-root]')
  // the nav (fixed on the landing page, sticky on work pages) never animates
  const fixed = framerRoot ? [...framerRoot.children].filter((c) => ['fixed', 'sticky'].includes(getComputedStyle(c).position)) : []
  const skip = (el) => fixed.some((f) => f.contains(el)) || el.closest('[data-framer-appear-id]')
  const candidates = new Set()
  root.querySelectorAll(BLOCK_SELECTOR).forEach((el) => candidates.add(el))
  // images: the framed element that holds Framer's background-image wrapper
  root.querySelectorAll('[data-framer-background-image-wrapper]').forEach((w) => w.parentElement && candidates.add(w.parentElement))
  // videos: their component container
  root.querySelectorAll('video').forEach((v) => v.parentElement && candidates.add(v.parentElement))
  const list = [...candidates].filter((el) => !skip(el))
  const set = new Set(list)
  // keep only the outermost block, and nothing already inside a Framer reveal element
  return list.filter((el) => {
    if (el.dataset.reveal === 'framer') return false
    for (let p = el.parentElement; p && p !== root; p = p.parentElement) {
      if (set.has(p)) return false
      if (p.dataset.reveal === 'framer') return false
    }
    return true
  })
}

// Scroll position per history entry, so going back (arrow or browser button) lands exactly
// where the visitor left off. New navigations start at the top.
const scrollByKey = new Map()
let currentKey = null
let initialKey = null // first page of the visit: no transition on initial load
let hasNavigated = false
if (typeof window !== 'undefined') {
  if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual'
  window.addEventListener('scroll', () => { if (currentKey) scrollByKey.set(currentKey, window.scrollY) }, { passive: true })
}

function scrollToY(y) {
  const lenis = getLenis()
  if (lenis) lenis.scrollTo(y, { immediate: true, force: true })
  else window.scrollTo(0, y)
}

// In-site page transition: the new page rises in from below.
const ENTER_EASE = 'cubic-bezier(0.16, 1, 0.3, 1)'

export default function Page({ children }) {
  const ref = useRef(null)
  const { key, pathname } = useLocation()
  const navType = useNavigationType()

  useLayoutEffect(() => {
    currentKey = null // ignore scroll events caused by the swap itself
    const target = navType === 'POP' ? scrollByKey.get(key) ?? 0 : 0
    scrollToY(target)
    // later layout (fonts, media) can briefly cap the page height; retry until we get there
    const timers = target ? [60, 200, 500].map((ms) => setTimeout(() => {
      if (Math.abs(window.scrollY - target) > 2) scrollToY(target)
    }, ms)) : []
    currentKey = key
    scrollByKey.set(key, target)

    const pageRoot = ref.current?.querySelector('[data-framer-root]')
    let anim
    if (initialKey === null) initialKey = key
    if (key !== initialKey) hasNavigated = true
    if (hasNavigated && pageRoot && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      anim = pageRoot.animate(
        [{ transform: 'translateY(120px)', opacity: 0 }, { transform: 'none', opacity: 1 }],
        { duration: 800, easing: ENTER_EASE },
      )
    }
    return () => { timers.forEach(clearTimeout); anim?.cancel() }
  }, [key, navType])

  useEffect(() => {
    const root = ref.current
    if (!root) return
    const cleanups = []

    // 1. Page-load appear effects (Framer data-framer-appear-id): fade in, spring ~0.4s.
    root.querySelectorAll('[data-framer-appear-id]').forEach((el) => {
      el.animate([{ opacity: 0.001 }, { opacity: 1 }], { duration: 400, easing: 'cubic-bezier(0.3, 1.2, 0.5, 1)', fill: 'forwards' })
        .finished.then(() => { el.style.opacity = '1' }).catch(() => {})
    })

    // 2. Scroll-triggered reveal — Framer's own reveal elements (with their trigger amounts)...
    const framerReveals = [...root.querySelectorAll('[style]')].filter(isRevealStyle)
    framerReveals.forEach((el) => { el.dataset.reveal = 'framer' })
    // ...plus every other content block, using the CSS `translate` property so existing transforms are kept.
    const blocks = collectBlocks(root)
    blocks.forEach((el) => el.classList.add('reveal', 'reveal-hidden'))

    const amountFor = (el) => THRESHOLDS[el.classList[0]] ?? 0
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue
        const el = e.target
        const amount = amountFor(el)
        if (amount > 0 && e.intersectionRatio < amount && e.intersectionRect.height < amount * window.innerHeight) {
          // While hidden the element sits 150px lower, and a clipping parent can cut that part off
          // for good — so also measure its real, unshifted position against the viewport.
          const r = e.boundingClientRect, vh = window.innerHeight
          const seen = Math.min(r.bottom - 150, vh) - Math.max(r.top - 150, 0)
          if (seen < amount * Math.min(r.height, vh)) continue
        }
        io.unobserve(el)
        el.style.transition = `opacity 1s ${REVEAL_EASE}, transform 1s ${REVEAL_EASE}`
        requestAnimationFrame(() => { el.style.opacity = '1'; el.style.transform = 'none' })
      }
    }, { threshold: Array.from({ length: 21 }, (_, i) => i / 20) })
    framerReveals.forEach((el) => io.observe(el))
    // Blocks are shifted down 150px while hidden (and may sit in clipping containers), so check
    // their real, unshifted position on scroll instead of using an IntersectionObserver.
    const pending = new Set(blocks)
    let raf = 0
    const check = () => {
      raf = 0
      const vh = window.innerHeight
      for (const el of pending) {
        const r = el.getBoundingClientRect()
        if (!r.width && !r.height) continue // display:none (e.g. other breakpoint)
        const top = r.top - 150, bottom = r.bottom - 150
        if (top < vh && bottom > 0) {
          pending.delete(el)
          el.classList.remove('reveal-hidden')
        }
      }
      if (!pending.size) window.removeEventListener('scroll', onScroll)
    }
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(check) }
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    // reveal what's already on screen (after first layout/paint, and again once assets settle)
    const t1 = setTimeout(check, 50)
    const t2 = setTimeout(check, 400)
    window.addEventListener('load', onScroll, { once: true })
    cleanups.push(() => {
      io.disconnect()
      cancelAnimationFrame(raf)
      clearTimeout(t1)
      clearTimeout(t2)
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
    })

    // 3. Videos: load metadata up front (no layout jump), start buffering only when within
    //    half a screen (so only the next video or two download at once), play muted while visible.
    const videos = [...root.querySelectorAll('video')]
    videos.forEach((v) => { if (v.preload === 'none') v.preload = 'metadata' })
    const near = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) { e.target.preload = 'auto'; near.unobserve(e.target) }
    }, { rootMargin: '50% 0px' })
    const vio = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const v = e.target
        if (e.isIntersecting) { v.muted = true; v.play().catch(() => {}) } else v.pause()
      }
    }, { threshold: 0 })
    videos.forEach((v) => { near.observe(v); vio.observe(v) })
    cleanups.push(() => { near.disconnect(); vio.disconnect() })

    return () => cleanups.forEach((f) => f())
  }, [pathname])

  return <div ref={ref} style={{ display: 'contents' }}>{children}</div>
}
