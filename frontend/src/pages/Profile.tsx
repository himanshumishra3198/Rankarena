import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import api from '../lib/api'
import Navbar from '../components/Navbar'
import { TIERS, getTier } from '../lib/tiers'
import { RatingChart } from '../components/RatingChart'
import type { RatingPoint } from '../components/RatingChart'
import { ActivityHeatmap } from '../components/ActivityHeatmap'
import Achievements from '../components/dashboard/Achievements'
import { ALL_SECTIONS, type Exam } from '../lib/types'
import { Link } from 'react-router-dom'
import { examLabel } from '../components/ExamBadge'

// ── Types ─────────────────────────────────────────────────────────────────────

interface SubjectStat { correct: number; wrong: number; skipped: number }

interface TopicStat { topic: string; subject: string; correct: number; wrong: number; skipped: number }

interface ProfileData {
  user: {
    id: string; name: string; email: string; role: string; rating: number; createdAt: string
    followerCount: number; followingCount: number; contestEmails?: boolean }
  /** Where this candidate stands in each exam they have a rating in. */
  examRatings?: { exam: Exam; rating: number; rank: number; total: number; contests: number }[]
  ratingHistory: RatingPoint[]
  heatmap: Record<string, number>
  stats: { totalContests: number; totalMocks?: number; totalSolved?: number; activeDays?: number; bestRank: number | null; maxRating: number; maxStreak: number; currentStreak: number }
  subjectStats: Record<string, SubjectStat>
  topicStats: TopicStat[]
  verdictTotals: { correct: number; wrong: number; skipped: number; total: number }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function sinceLabel(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime()
  const years = Math.floor(ms / (365.25 * 86_400_000))
  const months = Math.floor(ms / (30.44 * 86_400_000))
  if (years >= 1) return `${years} year${years > 1 ? 's' : ''} ago`
  if (months >= 1) return `${months} month${months > 1 ? 's' : ''} ago`
  return 'recently'
}

function countInPeriod(heatmap: Record<string, number>, days: number): number {
  const cutoff = new Date()
  cutoff.setDate(cutoff.getDate() - days)
  return Object.entries(heatmap)
    .filter(([d]) => new Date(d) >= cutoff)
    .reduce((s, [, v]) => s + v, 0)
}

// Longest run of consecutive active days within the last `days`. Derived from
// the heatmap because the API only reports the all-time max and current run.
function longestStreak(heatmap: Record<string, number>, days: number): number {
  const cutoff = new Date()
  cutoff.setDate(cutoff.getDate() - days)
  const active = new Set(
    Object.entries(heatmap)
      .filter(([d, v]) => v > 0 && new Date(d) >= cutoff)
      .map(([d]) => d),
  )
  let best = 0
  for (const day of active) {
    // Count only from the start of a run, so each run is measured once.
    const prev = new Date(day); prev.setDate(prev.getDate() - 1)
    if (active.has(prev.toISOString().slice(0, 10))) continue
    let run = 0
    const cur = new Date(day)
    while (active.has(cur.toISOString().slice(0, 10))) { run++; cur.setDate(cur.getDate() + 1) }
    if (run > best) best = run
  }
  return best
}

function pct(n: number, total: number): string {
  if (total === 0) return '0%'
  return `${((n / total) * 100).toFixed(1)}%`
}

// ── Sub-components ────────────────────────────────────────────────────────────

function VerdictCard({ icon, label, count, total, color }: {
  icon: string; label: string; count: number; total: number; color: string
}) {
  return (
    <div className="verdict-card">
      <div className="verdict-icon" style={{ color }}>{icon}</div>
      <div className="verdict-count" style={{ color }}>{count.toLocaleString()}</div>
      <div className="verdict-label">{label}</div>
      <div className="verdict-pct">{pct(count, total)}</div>
    </div>
  )
}

const SUBJECT_LABELS: Record<string, string> = {
  QUANT: 'Quantitative', REASONING: 'Reasoning', ENGLISH: 'English', GK: 'General Knowledge',
}
const SUBJECT_COLORS: Record<string, string> = {
  QUANT: '#3b82f6', REASONING: '#8b5cf6', ENGLISH: '#10b981', GK: '#f59e0b',
}

function SubjectBar({ subject, stat }: { subject: string; stat: SubjectStat }) {
  const answered = stat.correct + stat.wrong
  const total = answered + stat.skipped
  const accuracy = answered > 0 ? (stat.correct / answered) * 100 : 0
  const fillPct = total > 0 ? (stat.correct / total) * 100 : 0
  const color = SUBJECT_COLORS[subject] ?? '#64748b'

  return (
    <div className="subject-bar-row">
      <div className="subject-bar-name">{SUBJECT_LABELS[subject] ?? subject}</div>
      <div className="subject-bar-track">
        <div className="subject-bar-fill" style={{ width: `${fillPct}%`, background: color }} />
      </div>
      <div className="subject-bar-pct" style={{ color }}>{accuracy.toFixed(0)}%</div>
      <div className="subject-bar-counts">
        <span style={{ color: '#16a34a' }}>{stat.correct}✓</span>
        <span style={{ color: '#dc2626' }}>{stat.wrong}✗</span>
        <span style={{ color: 'var(--text-muted)' }}>{stat.skipped}—</span>
      </div>
    </div>
  )
}

/**
 * One topic's accuracy.
 *
 * Ranked weakest first, because the only reason to read this list is to find
 * what to study next — a table sorted by name would make you do that sorting
 * yourself across 49 rows.
 */
function TopicBar({ stat }: { stat: TopicStat }) {
  const answered = stat.correct + stat.wrong
  const total = answered + stat.skipped
  const accuracy = answered > 0 ? (stat.correct / answered) * 100 : 0
  const color = SUBJECT_COLORS[stat.subject] ?? '#64748b'
  // Red below 40, amber below 70, green above — the bar should read as a
  // verdict at a glance, not just as a length.
  const tone = accuracy < 40 ? '#dc2626' : accuracy < 70 ? '#d97706' : '#16a34a'

  return (
    <div className="topic-bar-row">
      <div className="topic-bar-head">
        <span className="topic-bar-dot" style={{ background: color }} aria-hidden="true" />
        <span className="topic-bar-name" title={stat.topic}>{stat.topic}</span>
        <span className="topic-bar-pct" style={{ color: tone }}>{accuracy.toFixed(0)}%</span>
      </div>
      <div className="topic-bar-track">
        <div className="topic-bar-fill" style={{ width: `${accuracy}%`, background: tone }} />
      </div>
      <div className="topic-bar-counts">
        <span style={{ color: '#16a34a' }}>{stat.correct}✓</span>
        <span style={{ color: '#dc2626' }}>{stat.wrong}✗</span>
        <span style={{ color: 'var(--text-muted)' }}>{stat.skipped}—</span>
        <span className="topic-bar-total">{total} seen</span>
      </div>
    </div>
  )
}

interface FollowUser { id: string; name: string; rating: number }

function FollowListModal({ userId, kind, onClose }: {
  userId: string; kind: 'followers' | 'following'; onClose: () => void
}) {
  const navigate = useNavigate()
  const [users, setUsers] = useState<FollowUser[] | null>(null)

  useEffect(() => {
    api.get(`/follows/${userId}/${kind}/list`)
      .then(r => setUsers(r.data))
      .catch(() => setUsers([]))
  }, [userId, kind])

  return (
    <div className="follow-modal-overlay" onClick={onClose}>
      <div className="follow-modal" onClick={e => e.stopPropagation()}>
        <div className="follow-modal-header">
          <h3 style={{ margin: 0, textTransform: 'capitalize' }}>{kind}</h3>
          <button className="follow-modal-close" onClick={onClose}>×</button>
        </div>
        <div className="follow-modal-body">
          {users === null && <p style={{ color: 'var(--text-muted)', padding: 16 }}>Loading...</p>}
          {users && users.length === 0 && (
            <p style={{ color: 'var(--text-muted)', padding: 16 }}>
              {kind === 'followers' ? 'No followers yet.' : 'Not following anyone yet.'}
            </p>
          )}
          {users && users.map(u => {
            const t = getTier(u.rating)
            return (
              <button key={u.id} className="follow-user-row"
                onClick={() => { onClose(); navigate(`/profile/${u.id}`) }}>
                <div className="follow-user-avatar" style={{ background: t.fg }}>
                  {u.name.charAt(0).toUpperCase()}
                </div>
                <div className="follow-user-info">
                  <div className="follow-user-name" style={{ color: t.fg }}>{u.name}</div>
                  <div className="follow-user-rating">{u.rating} · {t.label}</div>
                </div>
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}

// ── Main component ────────────────────────────────────────────────────────────

export default function Profile() {
  const navigate = useNavigate()
  const [data, setData] = useState<ProfileData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [followModal, setFollowModal] = useState<'followers' | 'following' | null>(null)
  const [showAllTopics, setShowAllTopics] = useState(false)
  const [contestEmails, setContestEmails] = useState<boolean | null>(null)
  const [prefBusy, setPrefBusy] = useState(false)

  useEffect(() => {
    api.get('/profile')
      .then(r => setData(r.data))
      .catch(() => setError('Failed to load profile.'))
      .finally(() => setLoading(false))
  }, [])

  if (loading) return <><Navbar /><div className="page"><p style={{ color: 'var(--text-muted)' }}>Loading profile...</p></div></>
  if (error)   return <><Navbar /><div className="page"><div className="alert alert-error">{error}</div></div></>
  if (!data)   return null

  const { user, ratingHistory, heatmap, stats, subjectStats, topicStats, verdictTotals } = data

  // Seeded from the profile payload the first time it arrives, then owned
  // locally so the switch responds immediately rather than after a round trip.
  const emailsOn = contestEmails ?? user.contestEmails ?? true
  async function toggleContestEmails() {
    const next = !emailsOn
    setContestEmails(next); setPrefBusy(true)
    try { await api.patch('/profile/preferences', { contestEmails: next }) }
    catch { setContestEmails(!next) }
    finally { setPrefBusy(false) }
  }
  const examRatings = data.examRatings ?? []
  const tier    = getTier(user.rating)
  const maxTier = getTier(stats.maxRating)

  const solvedThisYear  = countInPeriod(heatmap, 365)
  const solvedThisMonth = countInPeriod(heatmap, 30)
  const streakYear      = longestStreak(heatmap, 365)
  const streakMonth     = longestStreak(heatmap, 30)

  // Driven by the stats themselves, so a CAT candidate sees VARC/DILR/QA and
  // an SSC one still sees only their four.
  const subjectsWithData = ALL_SECTIONS.filter(s => subjectStats[s])

  // A topic needs a few attempts before its accuracy means anything: one
  // question answered wrong is 0%, which would otherwise top a "weakest"
  // list ahead of a topic genuinely failed twenty times.
  const MIN_ATTEMPTS = 5
  const rankedTopics = (topicStats ?? [])
    .filter(t => t.correct + t.wrong >= MIN_ATTEMPTS)
    .sort((a, b) => {
      const accA = a.correct / (a.correct + a.wrong)
      const accB = b.correct / (b.correct + b.wrong)
      // Weakest first; more evidence breaks a tie.
      return accA - accB || (b.correct + b.wrong) - (a.correct + a.wrong)
    })
  const shownTopics = showAllTopics ? rankedTopics : rankedTopics.slice(0, 5)
  // Everything tagged but not yet attempted enough to rank.
  const thinTopics = (topicStats ?? []).filter(t => t.correct + t.wrong > 0).length - rankedTopics.length

  return (
    <>
      <Navbar />
      <div className="page" style={{ maxWidth: 1000 }}>

        {/* ── Profile header ────────────────────────────────────── */}
        <div className="card profile-header-card">
          <div className="profile-header-left">
            <div className="profile-avatar"
              style={{ boxShadow: `0 0 0 3px var(--surface), 0 0 0 6px ${tier.fg}, 0 4px 20px rgba(0,0,0,.18)` }}>
              {user.name.charAt(0).toUpperCase()}
            </div>
            <div>
              <div className="profile-tier-label"
                style={{ color: tier.fg, background: tier.bg }}>
                {tier.label}
              </div>
              <h1 className="profile-username" style={{ color: tier.fg }}>{user.name}</h1>
              <div className="profile-meta-row">
                <span style={{ fontSize: 15 }}>
                  Contest rating:&nbsp;<strong style={{ color: tier.fg, fontSize: 18 }}>{user.rating}</strong>
                </span>
                {stats.maxRating > user.rating && (
                  <span style={{ color: 'var(--text-muted)', fontSize: 13 }}>
                    &nbsp;·&nbsp;peak&nbsp;<span style={{ color: maxTier.fg, fontWeight: 700 }}>{stats.maxRating}</span>&nbsp;({maxTier.label})
                  </span>
                )}
              </div>

              {/* One line per exam the candidate has a rating in, shown only
                  when there are two to tell apart. With a single ladder the
                  headline rating above already says everything. */}
              {examRatings.length > 1 && (
                <div className="profile-exam-ratings">
                  {examRatings.map(er => (
                    <Link key={er.exam} to={`/leaderboard?exam=${er.exam}`} className="profile-exam-rating">
                      <span className={`exam-badge exam-${er.exam.toLowerCase()}`}>{examLabel(er.exam)}</span>
                      <strong style={{ color: getTier(er.rating).fg }}>{er.rating}</strong>
                      <span className="profile-exam-rank">
                        #{er.rank.toLocaleString('en-IN')} of {er.total.toLocaleString('en-IN')}
                        {' · '}{er.contests} contest{er.contests === 1 ? '' : 's'}
                      </span>
                    </Link>
                  ))}
                </div>
              )}
              <div className="profile-meta-row" style={{ marginTop: 6 }}>
                <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                  Registered {sinceLabel(user.createdAt)}
                  &nbsp;·&nbsp;{stats.totalContests} contest{stats.totalContests !== 1 ? 's' : ''}
                  {stats.bestRank !== null && <>&nbsp;·&nbsp;Best rank <strong style={{ color: 'var(--text)' }}>#{stats.bestRank}</strong></>}
                </span>
              </div>
              <div className="follow-stats">
                <button className="follow-stat" onClick={() => setFollowModal('followers')}>
                  <strong>{user.followerCount}</strong>
                  <span>Followers</span>
                </button>
                <button className="follow-stat" onClick={() => setFollowModal('following')}>
                  <strong>{user.followingCount}</strong>
                  <span>Following</span>
                </button>
              </div>
            </div>
          </div>
          <div className="tier-legend">
            {TIERS.map(t => {
              const isActive = user.rating >= t.min && user.rating < t.max
              return (
                <span key={t.label}
                  className={`tier-chip${isActive ? ' tier-chip-active' : ''}`}
                  style={{
                    background: t.bg,
                    color: t.fg,
                    border: isActive ? `2px solid ${t.fg}` : '2px solid transparent',
                    opacity: isActive ? 1 : 0.7,
                  }}>
                  {t.label}
                </span>
              )
            })}
          </div>
        </div>

        {/* ── Rating chart ──────────────────────────────────────── */}
        <div className="card" style={{ marginTop: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
            <h2 style={{ margin: 0 }}>Rating History</h2>
            <button className="btn btn-ghost btn-sm" onClick={() => navigate('/')}>← Contests</button>
          </div>
          <RatingChart history={ratingHistory} />
        </div>

        {/* ── Achievements ──────────────────────────────────────────
            Moved here from the dashboard. They are milestones to look back
            on, which is what this page is for; on Home they were a six-tile
            grid competing with the one action the reader came to take. */}
        <div className="card" style={{ marginTop: 16 }}>
          <Achievements p={{ stats: {
            totalContests: stats.totalContests,
            totalMocks: stats.totalMocks,
            maxStreak: stats.maxStreak,
            maxRating: stats.maxRating,
            bestRank: stats.bestRank,
          }, verdictTotals }} />
        </div>

        {/* ── Activity ──────────────────────────────────────────── */}
        <div className="card" style={{ marginTop: 16 }}>
          <h2 style={{ marginBottom: 20 }}>Activity</h2>

          {/* Verdict summary */}
          {verdictTotals.total > 0 ? (
            <div className="verdict-row">
              <VerdictCard icon="✓" label="Correct"  count={verdictTotals.correct} total={verdictTotals.total} color="#16a34a" />
              <VerdictCard icon="✗" label="Wrong"    count={verdictTotals.wrong}   total={verdictTotals.total} color="#dc2626" />
              <VerdictCard icon="—" label="Skipped"  count={verdictTotals.skipped} total={verdictTotals.total} color="var(--text-muted)" />
              <div className="verdict-total-card">
                <div className="verdict-total-num">{verdictTotals.total.toLocaleString()}</div>
                <div className="verdict-total-label">Total questions</div>
                <div className="verdict-accuracy-bar">
                  <div style={{ width: pct(verdictTotals.correct, verdictTotals.total), background: '#16a34a', height: '100%', borderRadius: '99px 0 0 99px' }} />
                  <div style={{ width: pct(verdictTotals.wrong,   verdictTotals.total), background: '#dc2626', height: '100%' }} />
                  <div style={{ flex: 1, background: 'var(--border)', height: '100%', borderRadius: '0 99px 99px 0' }} />
                </div>
              </div>
            </div>
          ) : (
            <p style={{ color: 'var(--text-muted)', fontSize: 14, marginBottom: 20 }}>No contest submissions yet.</p>
          )}

          {/* Subject performance */}
          {subjectsWithData.length > 0 && (
            <div className="subject-perf-section">
              <div className="activity-section-title">Subject Performance</div>
              <div className="subject-bars">
                {subjectsWithData.map(s => (
                  <SubjectBar key={s} subject={s} stat={subjectStats[s]} />
                ))}
              </div>
            </div>
          )}

          {/* Topic performance — weakest first */}
          {rankedTopics.length > 0 && (
            <div className="topic-perf-section">
              <div className="activity-section-title">
                Topic Performance
                <span className="activity-section-sub">· weakest first</span>
              </div>
              <div className="topic-bars">
                {shownTopics.map(t => <TopicBar key={t.topic} stat={t} />)}
              </div>
              {rankedTopics.length > 5 && (
                <button className="btn btn-ghost btn-sm topic-more-btn"
                  onClick={() => setShowAllTopics(v => !v)}>
                  {showAllTopics
                    ? 'Show fewer'
                    : `Show all ${rankedTopics.length} topics`}
                </button>
              )}
              {thinTopics > 0 && (
                <p className="topic-thin-note">
                  {thinTopics} more topic{thinTopics === 1 ? '' : 's'} attempted fewer than {MIN_ATTEMPTS} times —
                  not enough yet to be worth ranking.
                </p>
              )}
            </div>
          )}

          {/* Contest email preference */}
          <div className="pref-row">
            <div>
              <div className="pref-label">Contest emails</div>
              <div className="pref-help">
                New contests, and a reminder an hour before one you have registered for.
                Account emails are not affected.
              </div>
            </div>
            <button
              className={`pref-switch ${emailsOn ? 'on' : ''}`}
              role="switch"
              aria-checked={emailsOn}
              aria-label="Contest emails"
              disabled={prefBusy}
              onClick={toggleContestEmails}
            >
              <span className="pref-knob" />
            </button>
          </div>

          {/* Heatmap */}
          <div className="activity-section-title" style={{ marginTop: 24, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <span>
              Problem-Solving Activity
              <span className="activity-section-sub">· last 52 weeks</span>
            </span>
            <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-muted)', textTransform: 'none', letterSpacing: 0 }}>
              <strong style={{ color: 'var(--heading)' }}>{stats.totalSolved ?? 0}</strong> problems solved across{' '}
              <strong style={{ color: 'var(--heading)' }}>{stats.activeDays ?? 0}</strong> active day{stats.activeDays === 1 ? '' : 's'}
            </span>
          </div>
          <ActivityHeatmap heatmap={heatmap} />
          <div className="heatmap-legend" style={{ marginTop: 8 }}>
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Less</span>
            <span className="heatmap-legend-cell" style={{ background: 'var(--heatmap-empty)' }} />
            {['#c6e48b', '#7bc96f', '#239a3b', '#196127'].map(c => (
              <span key={c} className="heatmap-legend-cell" style={{ background: c }} />
            ))}
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>More</span>
          </div>

          {/* Activity figures: a plain number with a caption underneath, so the
              value is what you read and the caption only qualifies it. */}
          <div className="profile-figures">
            <div className="profile-figure">
              <div className="profile-figure-value">{stats.totalSolved ?? 0} problems</div>
              <div className="profile-figure-label">solved for all time</div>
            </div>
            <div className="profile-figure">
              <div className="profile-figure-value">{solvedThisYear} problems</div>
              <div className="profile-figure-label">solved for the last year</div>
            </div>
            <div className="profile-figure">
              <div className="profile-figure-value">{solvedThisMonth} problems</div>
              <div className="profile-figure-label">solved for the last month</div>
            </div>
            <div className="profile-figure">
              <div className="profile-figure-value">{stats.maxStreak} {stats.maxStreak === 1 ? 'day' : 'days'}</div>
              <div className="profile-figure-label">in a row max.</div>
            </div>
            <div className="profile-figure">
              <div className="profile-figure-value">{streakYear} {streakYear === 1 ? 'day' : 'days'}</div>
              <div className="profile-figure-label">in a row for the last year</div>
            </div>
            <div className="profile-figure">
              <div className="profile-figure-value">{streakMonth} {streakMonth === 1 ? 'day' : 'days'}</div>
              <div className="profile-figure-label">in a row for the last month</div>
            </div>
          </div>
        </div>
        {/* ── Contest history table ─────────────────────────────── */}
        {ratingHistory.length > 0 && (
          <div className="card" style={{ marginTop: 16 }}>
            <h2 style={{ marginBottom: 14 }}>Contest History</h2>
            <div className="table-scroll">
            <table className="result-section-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Contest</th>
                  <th>Date</th>
                  <th>Rank</th>
                  <th>Old Rating</th>
                  <th>New Rating</th>
                  <th>Change</th>
                </tr>
              </thead>
              <tbody>
                {[...ratingHistory].reverse().map((p, i) => {
                  const delta = p.newRating - p.oldRating
                  return (
                    <tr key={p.contestId}>
                      <td style={{ color: 'var(--text-muted)', fontSize: 13 }}>{ratingHistory.length - i}</td>
                      <td>
                        <button
                          style={{ background: 'none', border: 'none', color: 'var(--primary)', fontWeight: 600, cursor: 'pointer', padding: 0, fontSize: 13, textAlign: 'left' }}
                          onClick={() => navigate(`/contests/${p.contestId}/result`)}
                        >
                          {p.contestTitle}
                        </button>
                      </td>
                      <td style={{ color: 'var(--text-muted)', fontSize: 13, whiteSpace: 'nowrap' }}>
                        {new Date(p.date).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
                      </td>
                      <td style={{ fontSize: 13 }}>#{p.rank} / {p.totalParticipants}</td>
                      <td style={{ fontSize: 13, color: 'var(--text-muted)' }}>{p.oldRating}</td>
                      <td style={{ fontSize: 13, fontWeight: 600, color: getTier(p.newRating).fg }}>{p.newRating}</td>
                      <td style={{ fontSize: 13, fontWeight: 700, color: delta >= 0 ? '#16a34a' : '#dc2626' }}>
                        {delta >= 0 ? '+' : ''}{delta}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            </div>
          </div>
        )}

      </div>

      {followModal && (
        <FollowListModal userId={user.id} kind={followModal} onClose={() => setFollowModal(null)} />
      )}
    </>
  )
}
