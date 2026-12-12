// Keep the battle and lab in separate views, like the browser's named tabs.
(() => {
  if (window.prismTablet) return false
  window.prismTablet = true
  const fullscreen = document.querySelector('#orientation-btn')
  if (fullscreen) fullscreen.style.display = 'none'

  window.addEventListener('message', ({ ports: [port] }) => {
    document.addEventListener('click', event => {
      const link = event.target.closest('a[href]')
      if (!link) return
      if (link.pathname === '/lab.html' && location.pathname === '/') {
        // app.js must still receive the click to pause and save the report.
        event.preventDefault()
        port.postMessage(link.hash === '#reports' ? 'reports' : 'lab')
      } else if (link.pathname === '/' && location.pathname === '/lab.html') {
        event.preventDefault()
        event.stopPropagation()
        port.postMessage('battle')
      }
    }, true)

    // Both export paths click a detached anchor. WebView cannot save blob URLs itself.
    const click = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = async function () {
      if (this.protocol !== 'blob:' || !this.download) return click.call(this)
      try {
        const blob = await (await fetch(this.href)).blob()
        if (blob.type !== 'application/json' || blob.size > 4 * 1024 * 1024) throw new Error()
        port.postMessage(this.download + '\n' + await blob.text())
      } catch {
        alert('无法导出，请确认 JSON 文件不超过 4 MB。')
      }
    }
  }, { once: true })
  return true
})()
