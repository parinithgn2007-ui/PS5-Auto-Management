import { Component, StrictMode, type ErrorInfo, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './app/App'
import './styles/globals.css'
import './styles/admin.css'

class ApplicationErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('PS-5 application render failed', error, info.componentStack)
  }

  render() {
    if (this.state.error) return <main className="state-page"><section className="state-card"><p className="eyebrow">Application error</p><h1>The page could not be rendered</h1><p>{this.state.error.message}</p><p className="state-note">Open the browser console for the component stack and full error details.</p></section></main>
    return this.props.children
  }
}

const root = document.getElementById('root')
if (!root) throw new Error('Missing #root mount element in index.html')

createRoot(root).render(<StrictMode><ApplicationErrorBoundary><App /></ApplicationErrorBoundary></StrictMode>)
