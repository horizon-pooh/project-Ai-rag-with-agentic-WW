import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { unlockAudio } from './lib/sound'
import './styles.css'

// Browsers only allow sound after the user has interacted with the page.
document.addEventListener('pointerdown', unlockAudio)
document.addEventListener('keydown', unlockAudio)

const root = document.getElementById('root')
if (!root) throw new Error('#root missing in index.html')
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
