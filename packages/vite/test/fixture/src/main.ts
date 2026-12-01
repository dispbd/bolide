const res = await fetch('/api/hello')
document.getElementById('app')!.textContent = await res.text()
