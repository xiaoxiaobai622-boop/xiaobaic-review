const CACHE_NAME = 'framereview-v3'

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    Promise.all([
      self.clients.claim(),
      caches.keys().then((cacheNames) => {
        return Promise.all(
          cacheNames
            .filter((name) => name === "framereview-v1" || name === "framereview-v2")
            .map((name) => caches.delete(name))
        )
      }),
    ])
  )
})

// The only opted-in API resource is the controlled video reader. An
// unavailable module leaves push, existing pages and native delivery intact.
try { importScripts('/media-range-v1.js?rev=2') } catch { /* no capability reply */ }

self.addEventListener('push', (event) => {
  if (!event.data) return

  let payload
  try {
    payload = event.data.json()
  } catch {
    payload = {
      title: 'FrameReview',
      body: event.data.text() || 'You have a new notification',
    }
  }

  const options = {
    body: payload.body || 'You have a new notification',
    icon: payload.icon || '/brand/icon-192.svg',
    badge: payload.badge || '/brand/icon-192.svg',
    tag: payload.tag || 'default',
    data: payload.data || {},
    vibrate: [100, 50, 100],
    requireInteraction: false,
    silent: false,
    renotify: true,
    actions: payload.actions || [],
  }

  event.waitUntil(
    self.registration.showNotification(payload.title || 'FrameReview', options)
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()

  const data = event.notification.data || {}
  // 落点表曾经是迁移前的 /admin*，那批路由在本仓库根本不存在（线上实测 404），
  // 于是"点通知→404"。这里对齐现在的真路由：项目详情 /studio/projects/<id>，安全告警 /platform/security。
  let url = '/studio'

  if (data.url) {
    url = data.url
  } else {
    switch (data.type) {
      case 'CLIENT_COMMENT':
      case 'VIDEO_APPROVAL':
      case 'CLIENT_UPLOAD':
      case 'SHARE_ACCESS':
        if (data.projectId) {
          url = `/studio/projects/${data.projectId}`
        }
        break
      case 'ADMIN_ACCESS':
      case 'SECURITY_ALERT':
        url = '/platform/security'
        break
      default:
        url = '/studio'
    }
  }

  if (event.action === 'dismiss') return

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      const scope = url.startsWith('/platform') ? '/platform' : '/studio'
      for (const client of clientList) {
        if (client.url.includes(scope) && 'focus' in client) {
          client.navigate(url)
          return client.focus()
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(url)
      }
    })
  )
})

self.addEventListener('notificationclose', () => {})

self.addEventListener('message', (event) => {
  if (event.origin && event.origin !== self.location.origin) return
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting()
  }
})

self.addEventListener('fetch', (event) => {
  if (!event.request.url.startsWith(self.location.origin)) return
  if (event.request.url.includes('/api/')) return

  const requestUrl = new URL(event.request.url)
  if (event.request.mode === 'navigate' && requestUrl.pathname.startsWith('/platform')) {
    event.respondWith(
      fetch(event.request).then((response) => {
        if (response.ok) {
          const copy = response.clone()
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy)).catch(() => {})
        }
        return response
      }).catch(() => caches.match(event.request).then((cached) => cached || Response.error()))
    )
    return
  }

  event.respondWith(
    fetch(event.request).catch(() => caches.match(event.request).then((cachedResponse) => {
      // respondWith() must always receive a Response. A cache miss after a
      // transient network failure is still a valid offline error response.
      return cachedResponse || Response.error()
    }))
  )
})
