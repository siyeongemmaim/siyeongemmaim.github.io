import Lenis from 'lenis'

let lenis = null
export const getLenis = () => lenis

// Smooth scrolling (Lenis), originally mirroring Framer's "Smooth Scroll" component.
// Tuned: wheel distance increased 70% (1 -> 1.7) and a lower lerp for a softer glide.
export function startLenis() {
  if (lenis) return lenis
  lenis = new Lenis({
    autoRaf: true,
    smoothWheel: true,
    wheelMultiplier: 1.7, // default 1: 70% more distance per wheel/trackpad tick
    lerp: 0.06, // was 0.1: lower = smoother, longer easing toward the target
  })
  return lenis
}
