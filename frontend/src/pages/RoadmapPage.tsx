import { usePageMeta } from '../lib/seo'
import LandingNav from '../components/landing/LandingNav'
import Roadmap from '../components/landing/Roadmap'
import LandingFooter from '../components/landing/LandingFooter'

/**
 * The roadmap, on a page of its own.
 *
 * It already existed as a section of the landing page, reachable from the
 * nav by an `#roadmap` scroll. That worked for visitors and did nothing at
 * all for anybody signed in: `/` renders the dashboard once there is a
 * token, so the anchor had no target and the nav's optional-chained
 * `scrollIntoView` swallowed the miss without an error. The same section now
 * has an address, so the nav item means the same thing in both states.
 *
 * The landing page still renders the section inline — this is a second way
 * in, not a move.
 */
export default function RoadmapPage() {
  usePageMeta(
    'Roadmap — RankArena',
    'What RankArena has shipped, what is being built now, and what comes next.',
  )

  return (
    <div className="lp">
      <LandingNav active="Roadmap" />
      <main>
        <Roadmap />
      </main>
      <LandingFooter />
    </div>
  )
}
