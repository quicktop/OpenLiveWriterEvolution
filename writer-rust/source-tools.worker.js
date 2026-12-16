// Module worker for SourceTools regex find/replace; terminated by runBounded on timeout.
import {regexJob} from './source-tools.js'
self.onmessage=e=>self.postMessage(regexJob(e.data))
