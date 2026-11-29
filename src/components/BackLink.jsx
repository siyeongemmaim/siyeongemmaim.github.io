import { Link, useNavigate } from 'react-router-dom'

// The red back arrow on work pages: behaves like the browser's back button (returns to the
// previous in-site page at the exact scroll position, restored in Page.jsx). If the visitor
// landed here directly, there's nothing to go back to, so it falls back to the home page.
export default function BackLink({ children, ...props }) {
  const navigate = useNavigate()
  const onClick = (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
    if ((window.history.state?.idx ?? 0) > 0) {
      e.preventDefault()
      navigate(-1)
    }
  }
  return (
    <Link to="/" onClick={onClick} data-back-link="" {...props}>
      {children}
    </Link>
  )
}
