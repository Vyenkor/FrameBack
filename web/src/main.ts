import { createApp } from 'vue'
import App from './App.vue'
import { paths } from './icons'
import { installHints } from './ui'
import './prototype.css'
import './desktop.css'
import './message-tools.css'
import './session-actions.css'
import './library.css'
import './connection.css'
import './slave.css'
import mark from '../../assets/FrameBack.svg'

const icon = document.createElement('link')
icon.rel = 'icon'
icon.href = mark
document.head.append(icon)
const arrow = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" fill="none" stroke="#5e5e68" stroke-width="2" aria-hidden="true" viewBox="0 0 24 24" class="glyph"><path d="' + paths.down + '"/></svg>'
document.body.style.setProperty('--arrow', 'url("data:image/svg+xml,' + encodeURIComponent(arrow) + '")')
createApp(App).mount('#app')
installHints()
