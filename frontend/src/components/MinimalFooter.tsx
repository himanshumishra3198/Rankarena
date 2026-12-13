import { Link } from 'react-router-dom'

/**
 * Legal, support and nothing else.
 *
 * The signed-in pages used to end in the marketing footer, which repeats
 * the whole navigation a second time — on pages whose problem was
 * repetition. Shared rather than copied per page so the two cannot drift.
 */
export default function MinimalFooter() {
  return (
    <footer className="dh-footer">
      <div className="lp-shell dh-footer-inner">
        <span className="dh-footer-brand">RankArenas · Train. Prepare. Compete.</span>
        <nav className="dh-footer-links" aria-label="Legal and support">
          <Link to="/privacy">Privacy</Link>
          <Link to="/terms">Terms</Link>
          <Link to="/community">Community</Link>
        </nav>
      </div>
    </footer>
  )
}
