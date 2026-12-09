import React, { useEffect, useState } from 'react'
import { api } from './api.js'
import { initialLook, applyLook } from './theme.js'
import { Navbar, Footer } from './components/Navbar.jsx'
import { HomePage, ExplorePage } from './pages/HomePage.jsx'
import { SolvePage as MentorPage } from './pages/MentorPage.jsx'
import { SolvePage as CodeReviewPage } from './pages/CodeReviewPage.jsx'
import { VisualizePage } from './pages/VisualizePage.jsx'
import { PracticePage } from './pages/PracticePage.jsx'
import { ErrorBoundary } from './components/ErrorBoundary.jsx'
import { CoachPage } from './pages/CoachPage.jsx'
import { TeacherPage } from './pages/TeacherPage.jsx'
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
  const [health, setHealth] = useState(null)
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
    content = <VisualizePage algoId={params[0]} mode={params[1] || 'solo'} withId={params[2]} />
  } else if (page === 'practice') content = <PracticePage game={params[0]} algoId={params[1]} />
  // v10: the Coach agent and the Teacher agent (admin only; the server enforces ADMIN_TOKEN)
  else if (page === 'coach' || page === 'plan') {
    nav = 'coach'
    content = <CoachPage />
  } else if (page === 'teacher') {
    nav = 'teacher'
    content = <TeacherPage />
  } else {
    nav = 'home'
    content = <HomePage />
  }

  return (
    <>
      <Navbar page={nav} look={look} onLook={setLook} health={health} />
      <main>
        <ErrorBoundary level="page" name="page" resetKey={route.join('/')}>
          {content}
        </ErrorBoundary>
      </main>
      <Footer />
      <FirstVisitTour />
    </>
  )
}
