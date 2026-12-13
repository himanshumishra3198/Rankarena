import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import Logo from '../Logo'
import NotificationBell from '../NotificationBell'
import { useScrolled } from './hooks'

/**
 * The landing page's own navigation.
 *
 * Deliberately not the app's <Navbar/>: that one is for signed-in work
 * (notifications, rating chip, the user menu) and carries the app's theme,
 * while this sits transparent over the dark hero and solidifies on scroll.
 * Keeping them separate means the marketing page can't regress any screen
 * behind the login.
 */

const LINKS = [
  { label: 'Home', to: '/' },
  // Signed-in only, and the nav is shared with the landing page — but a
  // guest clicking it lands on the login screen, which is where somebody
  // interested in a personalised drill should end up anyway.
  { label: 'Daily Drill', to: '/drills' },
  // Mastery and syllabus coverage. It had no entry here at all, so the only
  // ways in were the Daily Drill page and a dashboard link that appeared
  // once the day's drill was finished — which is no way to reach a primary
  // surface.
  { label: 'Skill Tree', to: '/skill-tree' },
  { label: 'Contests', to: '/contests' },
  { label: 'Mock Tests', to: '/mocks' },
  { label: 'Leaderboard', to: '/leaderboard' },
]

/* Roadmap is not in the primary nav.
 *
 * It is a product roadmap — what the platform ships next — which is worth
 * publishing and worth nobody's daily attention. It keeps its route and its
 * footer link under Platform, where somebody looking for it will look.
 *
 * 'Rankings' is gone for a different reason: it pointed at the landing
 * page's preview of the very table 'Leaderboard' already opens, and that
 * page carries its own period tabs and a link through to contest rankings.
 * Two nav items, one destination, is the duplication this redesign exists
 * to remove. */

export default function LandingNav({ active }: { active?: string } = {}) {
  const navigate = useNavigate()
  // The nav is shared with pages behind the login now, so the right-hand
  // side has to know who is looking: a signed-in user does not need to be
  // offered a sign-up button on a page they are already using.
  const signedIn = Boolean(localStorage.getItem('token'))
  const user = (() => {
    try { return JSON.parse(localStorage.getItem('user') || '{}') } catch { return {} }
  })()
  const scrolled = useScrolled(14)
  const [open, setOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)

  function logout() {
    localStorage.removeItem('token')
    localStorage.removeItem('user')
    navigate('/login')
  }

  // The drawer must not outlive the reason it was opened.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); setMenuOpen(false) } }
    window.addEventListener('keydown', onKey)
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = ''
    }
  }, [open])

  function go(link: typeof LINKS[number]) {
    setOpen(false)
    navigate(link.to)
  }

  return (
    <header className={`lp-nav ${scrolled ? 'is-stuck' : ''}`}>
      <div className="lp-nav-inner">
        <Link to="/" className="lp-brand" aria-label="RankArenas home">
          <Logo />
        </Link>

        <nav className="lp-nav-links" aria-label="Primary">
          {LINKS.map(l => (
            <button
              key={l.label}
              className={`lp-nav-link ${active === l.label ? 'is-active' : ''}`}
              aria-current={active === l.label ? 'page' : undefined}
              onClick={() => go(l)}
            >
              {l.label}
            </button>
          ))}
        </nav>

        <div className="lp-nav-actions">
          {signedIn ? (
            <>
              <NotificationBell />
              <div className="lp-nav-menu">
                <button
                  className="lp-nav-user"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  onClick={() => setMenuOpen(o => !o)}
                >
                  <span className="lp-nav-avatar">{(user.name || '?')[0].toUpperCase()}</span>
                  <span className="lp-nav-name">{user.name}</span>
                  {typeof user.rating === 'number' && <span className="lp-nav-rating">{user.rating}</span>}
                </button>
                {menuOpen && (
                  <>
                    <div className="lp-menu-scrim" onClick={() => setMenuOpen(false)} />
                    <div className="lp-menu" role="menu">
                      <Link to="/profile" role="menuitem" onClick={() => setMenuOpen(false)}>Profile</Link>
                      <Link to="/profile" role="menuitem" onClick={() => setMenuOpen(false)}>My performance</Link>
                      <Link to="/contests?tab=mine" role="menuitem" onClick={() => setMenuOpen(false)}>Contest history</Link>
                      <Link to="/bookmarks" role="menuitem" onClick={() => setMenuOpen(false)}>Bookmarks</Link>
                      <div className="lp-menu-sep" />
                      <button role="menuitem" className="lp-menu-out" onClick={logout}>Log out</button>
                    </div>
                  </>
                )}
              </div>
            </>
          ) : (
            <>
              <Link to="/login" className="lp-nav-login">Login</Link>
              <Link to="/register" className="lp-btn lp-btn-primary lp-btn-sm">Sign Up</Link>
            </>
          )}
        </div>

        <button
          className="lp-burger"
          aria-label={open ? 'Close menu' : 'Open menu'}
          aria-expanded={open}
          onClick={() => setOpen(o => !o)}
        >
          <span className={open ? 'open' : ''} />
        </button>
      </div>

      {open && (
        <>
          <div className="lp-drawer-scrim" onClick={() => setOpen(false)} />
          <div className="lp-drawer">
            {LINKS.map(l => (
              <button
                key={l.label}
                className={`lp-drawer-link ${active === l.label ? 'is-active' : ''}`}
                onClick={() => go(l)}
              >
                {l.label}
              </button>
            ))}
            <div className="lp-drawer-sep" />
            {signedIn ? (
              <Link to="/profile" className="lp-drawer-link" onClick={() => setOpen(false)}>Profile</Link>
            ) : (
              <>
                <Link to="/login" className="lp-drawer-link" onClick={() => setOpen(false)}>Login</Link>
                <Link to="/register" className="lp-btn lp-btn-primary lp-drawer-cta" onClick={() => setOpen(false)}>
                  Sign Up
                </Link>
              </>
            )}
          </div>
        </>
      )}
    </header>
  )
}
