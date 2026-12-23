// The real StorageStatus banner inside the main window's layout and CSS, for storage-layout-smoke.mjs.
import React from 'react'
import {createRoot} from 'react-dom/client'
import '../../style.css'
import '../../dialog.css'
import '../../workspace-layout.css'
import '../../Workspace.css'
import {StorageStatus} from '../../StorageStatus.jsx'

const t=(z,e)=>localStorage.lang==='en'?e:z
document.documentElement.dataset.theme=localStorage['olw.theme']
document.documentElement.style.colorScheme=localStorage['olw.theme']
createRoot(document.getElementById('root')).render(<main className="workspace"><div className="writing-area"><article><StorageStatus t={t}/></article></div></main>)
