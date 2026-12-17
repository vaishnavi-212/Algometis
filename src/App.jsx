import React, { useEffect, useState } from 'react'
import { api, API_BASE, testingProfile, switchTestProfile } from './api.js'
import { initialLook, applyLook } from './theme.js'
import { Navbar, Footer } from './components/Navbar.jsx'
import { HomePage, ExplorePage } from './pages/HomePage.jsx'
import { GeneratedVisualizePage, AdminAlgorithmsPage } from './generated/Generated.jsx'
import { ALGORITHMS } from '../shared/registry.js'
import { SolvePage as MentorPage } from './pages/MentorPage.jsx'
import { SolvePage as CodeReviewPage } from './pages/CodeReviewPage.jsx'
import { VisualizePage } from './pages/VisualizePage.jsx'
import { PracticePage } from './pages/PracticePage.jsx'
import { ErrorBoundary } from './components/ErrorBoundary.jsx'
import { CoachPage } from './pages/CoachPage.jsx'
import { FirstVisitTour } from './components/Tour.jsx'

function useHashRoute() {
  const parse = () => window.location.hash.replace(/^#\/?/, '').split('/').filter(Boolean)
  const [route, setRoute] = useState(parse)
  useEffect(() => {
    const on = () => {
      setRoute(parse())
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return route
}

export function App() {
  const route = useHashRoute()
  const [look, setLook] = useState(initialLook)
  const [invalidStudent, setInvalidStudent] = useState(false)
  useEffect(() => {
    const showRecovery = () => setInvalidStudent(true)
    window.addEventListener('algometis:invalid-student', showRecovery)
    return () => window.removeEventListener('algometis:invalid-student', showRecovery)
  }, [])
  const [health, setHealth] = useState(null)
  // Free hosting puts the API to sleep when idle; say so while the first request wakes it up.
  const [waking, setWaking] = useState(false)
  useEffect(() => {
    if (!API_BASE || health) return setWaking(false)
    const t = setTimeout(() => setWaking(true), 2500)
    return () => clearTimeout(t)
  }, [health])
  const [solveStore, setSolveStore] = useState({ threadId: null, messages: [], result: null, awaiting: false })

  useEffect(() => {
    applyLook(look)
  }, [look])
  useEffect(() => {
    const load = () => api.health().then(setHealth).catch(() => setHealth(null))
    load()
    const id = setInterval(load, 20000)
    return () => clearInterval(id)
  }, [])

  const [page = 'home', ...params] = route
  let content
  let nav = page
  if (page === 'mentor' || page === 'solve') {
    nav = 'mentor'
    content = <MentorPage store={solveStore} setStore={setSolveStore} health={health} />
  } else if (page === 'code-review' || page === 'review') {
    nav = 'code-review'
    content = <CodeReviewPage />
  } else if (page === 'explore' || page === 'learn') {
    nav = 'explore'
    content = <ExplorePage />
  } else if (page === 'visualize') {
    nav = 'explore'
    // v13: an id outside the 22 built-ins is an AI-generated algorithm (steps come from the server)
    content = params[0] && !Object.hasOwn(ALGORITHMS, params[0]) ? <GeneratedVisualizePage algoId={params[0]} /> : <VisualizePage algoId={params[0]} mode={params[1] || 'solo'} withId={params[2]} />
  } else if (page === 'practice') content = <PracticePage game={params[0]} algoId={params[1]} />
  // v10: the Coach agent (v11: calendar, important dates, reviews, profile and Ask your Coach)
  // v13: admin review of AI-generated algorithms (no navigation link; the API checks ADMIN_TOKEN)
  else if (page === 'admin' && params[0] === 'algorithms') content = <AdminAlgorithmsPage />
  else if (page === 'calendar') content = <CoachPage calendarFirst />
  else if (page === 'coach' || page === 'plan') {
    nav = 'coach'
    content = <CoachPage />
  } else {
    nav = 'home'
    content = <HomePage />
  }

  return (
    <>
      <Navbar page={nav} look={look} onLook={setLook} health={health} />
      <main>
        {invalidStudent && <div className="banner warn" role="alert">
          This server cannot verify your saved student ID. To access your previous progress, use the original server and signing key.
          You can test with a separate profile in this tab. Switching reloads the page and clears unsaved edits.
          <button className="btn sm" onClick={() => switchTestProfile(true)}>Start test profile</button>
        </div>}
        {testingProfile() && <div className="banner info" role="status">
          Test profile active. Progress is separate and access ends when you close this tab.
          <button className="btn sm" onClick={() => switchTestProfile(false)}>Return to saved profile</button>
        </div>}
        {waking && (
          <div className="banner info" role="status" style={{ margin: 'var(--s3) auto', maxWidth: 1100 }}>
            Starting the server… free hosting sleeps when idle, so the first load can take up to a minute.
          </div>
        )}
        <ErrorBoundary level="page" name="page" resetKey={route.join('/')}>
          {content}
        </ErrorBoundary>
      </main>
      <Footer />
      <FirstVisitTour />
    </>
  )
}
