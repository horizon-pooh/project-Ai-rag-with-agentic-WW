import { Component, type ErrorInfo, type ReactNode } from 'react'

interface State {
  failed: boolean
}

/** A page that throws while drawing shows this instead of a blank screen (W1). Nothing about the
 * error goes to the screen or to storage: it may hold customer text. */
interface Props {
  children: ReactNode
  /** when this changes (e.g. the path), a crashed page is drawn again; the children are not remounted */
  resetKey?: string
}

export default class ErrorBoundary extends Component<Props, State> {
  override state: State = { failed: false }

  static getDerivedStateFromError(): State {
    return { failed: true }
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // the browser console already shows it for the developer
  }

  override componentDidUpdate(prev: Props): void {
    if (this.state.failed && prev.resetKey !== this.props.resetKey) this.setState({ failed: false })
  }

  override render() {
    if (!this.state.failed) return this.props.children
    return (
      <div className="page-center" role="alert">
        <div className="alert alert-error">เกิดข้อผิดพลาดในหน้านี้</div>
        <button type="button" className="btn primary" onClick={() => window.location.reload()}>
          โหลดหน้าใหม่
        </button>
      </div>
    )
  }
}
