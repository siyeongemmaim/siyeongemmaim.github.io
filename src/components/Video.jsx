import { useEffect, useRef } from 'react'

// Framer Video component: muted, inline, looping; plays while in view (see Page.jsx).
// Some videos on the Framer site have a "Start Time" set; mirror it here.
const START_TIMES = {
  'IKjJDOKOsfHeDHnBrpY6c9eDBxg.webm': 6.7,
  'ryM7EwgqXaBDHc8iwVowcmQLJ4I.mp4': 6.7,
  'NgaXf4WuxDDy6lizilxrVAUqyqM.mp4': 6.7,
  'b8GNwUaiVWrMpYHstxhV0ztEx6I.mp4': 6.7,
  '23vGxIdE48yJZLb70JExT9TLW1A.mp4': 6.7,
  'VNxtZY3iPF79ibHbAcZiwgSm9o.mp4': 4,
}

export default function Video({ muted, autoPlay, src, ...props }) {
  const ref = useRef(null)
  useEffect(() => {
    const v = ref.current
    if (!v) return
    v.muted = true
    v.defaultMuted = true
    const start = START_TIMES[String(src).split('/').pop()]
    const seek = () => { if (start && v.currentTime < start) v.currentTime = start }
    if (start) {
      if (v.readyState >= 1) seek()
      else v.addEventListener('loadedmetadata', seek, { once: true })
    }
    if (autoPlay) v.play().catch(() => {})
    return () => v.removeEventListener('loadedmetadata', seek)
  }, [autoPlay, src])
  return <video ref={ref} src={src} {...props} muted={muted} />
}
