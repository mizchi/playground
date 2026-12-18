import { lazy, Suspense, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Notice, PageHeading } from './shared/ui.jsx'
import { readPreferences } from './shared/preferences.js'
import './style.css'

const routes = {
  dashboard: { name: 'Dashboard', description: 'Browse and review field observations.', View: lazy(() => import('./routes/Dashboard.jsx')) },
  editor: { name: 'Editor', description: 'Draft survey notes in Markdown.', View: lazy(() => import('./routes/Editor.jsx')) },
  charts: { name: 'Charts', description: 'Compare observation trends and survey effort.', View: lazy(() => import('./routes/Charts.jsx')) },
  settings: { name: 'Settings', description: 'Configure the workspace and manage local data.', View: lazy(() => import('./routes/Settings.jsx')) },
}

function currentRoute() {
  const name = location.hash.slice(1)
  return Object.hasOwn(routes, name) ? name : ''
}

function App() {
  const [route, setRoute] = useState(currentRoute)
  useEffect(() => {
    const update = () => setRoute(currentRoute())
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])
  const View = routes[route]?.View
  return <>
    <header className="site-header">
      <a className="brand" href="#">Field Notes</a>
      <nav aria-label="Workspace sections">{Object.entries(routes).map(([id, item]) =>
        <a key={id} href={'#' + id} aria-current={route === id ? 'page' : undefined}>{item.name}</a>)}</nav>
    </header>
    <main>
      {View ? <Suspense fallback={<Notice>Loading {routes[route].name}…</Notice>}><View /></Suspense> : <>
        <PageHeading title={readPreferences().workspace} description="Review observations, document counts, and explore trends across survey sites." />
        <div className="landing">{Object.entries(routes).map(([id, item]) =>
          <a key={id} href={'#' + id}><strong>{item.name}</strong><span>{item.description}</span></a>)}</div>
      </>}
    </main>
  </>
}

createRoot(document.getElementById('root')).render(<App />)
