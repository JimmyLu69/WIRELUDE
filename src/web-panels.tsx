import { Component, createElement, lazy, Suspense, type ReactNode, type ComponentType } from 'react'
class PanelBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? (
      <p role="alert">Panel unavailable. Save your project and reload.</p>
    ) : (
      this.props.children
    )
  }
}
function panel<P extends object>(load: () => Promise<ComponentType<P>>) {
  const View = lazy(async () => ({ default: await load() }))
  return (props: P) => (
    <PanelBoundary>
      <Suspense fallback={<progress />}>{createElement(View as ComponentType<P>, props)}</Suspense>
    </PanelBoundary>
  )
}
export const MixCheck = panel(() => import('./MixCheck.tsx').then((m) => m.MixCheck))
export const ListeningTest = panel(() => import('./ListeningTest.tsx').then((m) => m.ListeningTest))
export const SoundLibrary = panel(() => import('./SoundLibrary.tsx').then((m) => m.SoundLibrary))
export const PatchView = panel(() => import('./PatchView.tsx').then((m) => m.PatchView))
export const Director = panel(() => import('./Director.tsx').then((m) => m.Director))
export const Delivery = panel(() => import('./Delivery.tsx').then((m) => m.Delivery))
export const Coach = panel(() => import('./Coach.tsx').then((m) => m.Coach))
export const ProductionTimeline = panel(() =>
  import('./ProductionTimeline.tsx').then((m) => m.ProductionTimeline),
)
export const StudioMix = panel(() => import('./StudioAnalysis.tsx').then((m) => m.StudioMix))
export const StudioDiagnostics = panel(() => import('./StudioAnalysis.tsx').then((m) => m.StudioDiagnostics))
