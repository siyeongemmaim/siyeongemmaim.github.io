import { useEffect } from 'react'
import { Routes, Route, Navigate } from 'react-router-dom'
import Cursor from './components/Cursor.jsx'
import { startLenis } from './lib/lenis.js'
import { startHoverPrefetch } from './lib/prefetch.js'
import Page from './components/Page.jsx'
import Home from './pages/Home.jsx'
import WorkAide from './pages/WorkAide.jsx'
import WorkDump from './pages/WorkDump.jsx'
import WorkGecko from './pages/WorkGecko.jsx'
import WorkSunna from './pages/WorkSunna.jsx'
import WorkWebtoon from './pages/WorkWebtoon.jsx'

const routes = [
  ['/', <Home />],
  ['/work/work-aide', <WorkAide />],
  ['/work/work-dump', <WorkDump />],
  ['/work/work-gecko', <WorkGecko />],
  ['/work/work-sunna', <WorkSunna />],
  ['/work/work-webtoon', <WorkWebtoon />],
]

export default function App() {
  useEffect(() => { startLenis() }, [])
  useEffect(() => startHoverPrefetch(), [])
  return (
    <>
    <Cursor />
    <Routes>
      {routes.map(([path, page]) => (
        <Route key={path} path={path} element={<Page>{page}</Page>} />
      ))}
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </>
  )
}
