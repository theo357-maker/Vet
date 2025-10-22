// Version du Service Worker
const CACHE_VERSION = 'v2.0.0';
const STATIC_CACHE = `static-${CACHE_VERSION}`;
const DYNAMIC_CACHE = `dynamic-${CACHE_VERSION}`;
const RUNTIME_CACHE = 'runtime';

// Fichiers à mettre en cache lors de l'installation
const STATIC_FILES = [
  '/',
  '/index.html',
  '/manifest.json',
  // CSS et JS externes
  'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css',
  'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.5.28/jspdf.plugin.autotable.min.js',
  // Firebase SDK
  'https://www.gstatic.com/firebasejs/8.10.1/firebase-app.js',
  'https://www.gstatic.com/firebasejs/8.10.1/firebase-firestore.js',
  'https://www.gstatic.com/firebasejs/8.10.1/firebase-auth.js',
  'https://www.gstatic.com/firebasejs/8.10.1/firebase-storage.js'
];

// Stratégie de cache: Cache First avec fallback réseau
const cacheFirst = async (request) => {
  const cached = await caches.match(request);
  if (cached) {
    return cached;
  }
  
  try {
    const response = await fetch(request);
    if (response.status === 200) {
      const cache = await caches.open(DYNAMIC_CACHE);
      cache.put(request, response.clone());
    }
    return response;
  } catch (error) {
    // Si échec réseau et pas en cache, on peut retourner une page offline
    if (request.destination === 'document') {
      return caches.match('/offline.html');
    }
    throw error;
  }
};

// Stratégie: Network First avec fallback cache
const networkFirst = async (request) => {
  try {
    const response = await fetch(request);
    if (response.status === 200) {
      const cache = await caches.open(DYNAMIC_CACHE);
      cache.put(request, response.clone());
    }
    return response;
  } catch (error) {
    const cached = await caches.match(request);
    if (cached) {
      return cached;
    }
    throw error;
  }
};

// Stratégie: Cache Only (pour les ressources très statiques)
const cacheOnly = async (request) => {
  return await caches.match(request);
};

// Installation du Service Worker
self.addEventListener('install', (event) => {
  console.log('Service Worker: Installation en cours...', CACHE_VERSION);
  
  event.waitUntil(
    caches.open(STATIC_CACHE)
      .then((cache) => {
        console.log('Service Worker: Mise en cache des fichiers statiques');
        return cache.addAll(STATIC_FILES);
      })
      .then(() => {
        console.log('Service Worker: Installation terminée');
        return self.skipWaiting();
      })
      .catch((error) => {
        console.error('Service Worker: Erreur lors de l\'installation', error);
      })
  );
});

// Activation du Service Worker
self.addEventListener('activate', (event) => {
  console.log('Service Worker: Activation en cours...', CACHE_VERSION);
  
  event.waitUntil(
    caches.keys()
      .then((cacheNames) => {
        return Promise.all(
          cacheNames.map((cacheName) => {
            // Supprimer les anciens caches
            if (cacheName !== STATIC_CACHE && cacheName !== DYNAMIC_CACHE && cacheName !== RUNTIME_CACHE) {
              console.log('Service Worker: Suppression de l\'ancien cache', cacheName);
              return caches.delete(cacheName);
            }
          })
        );
      })
      .then(() => {
        console.log('Service Worker: Activation terminée');
        // Prendre le contrôle de toutes les pages
        return self.clients.claim();
      })
      .then(() => {
        // Notifier toutes les pages clientes de la nouvelle version
        self.clients.matchAll().then((clients) => {
          clients.forEach((client) => {
            client.postMessage({
              type: 'NEW_VERSION_ACTIVATED',
              version: CACHE_VERSION
            });
          });
        });
      })
  );
});

// Interception des requêtes
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Ignorer les requêtes non-GET et les requêtes Firebase (gérées par le SDK)
  if (request.method !== 'GET') {
    return;
  }

  // Ignorer les requêtes Chrome extensions
  if (url.protocol === 'chrome-extension:') {
    return;
  }

  // Stratégies de cache par type de ressource
  if (url.origin === self.location.origin) {
    // Ressources locales - Cache First
    event.respondWith(cacheFirst(request));
  } else if (url.href.includes('firebase') || url.href.includes('googleapis')) {
    // Firebase et Google APIs - Network First
    event.respondWith(networkFirst(request));
  } else if (url.href.includes('cdnjs') || url.href.includes('fonts')) {
    // CDN et polices - Cache First avec mise à jour
    event.respondWith(cacheFirst(request));
  } else {
    // Par défaut: Network First
    event.respondWith(networkFirst(request));
  }
});

// Gestion des messages depuis l'application
self.addEventListener('message', (event) => {
  const { data } = event;
  
  switch (data.type) {
    case 'SKIP_WAITING':
      console.log('Service Worker: Skip waiting demandé');
      self.skipWaiting();
      break;
      
    case 'GET_VERSION':
      event.ports[0].postMessage({
        type: 'VERSION_INFO',
        version: CACHE_VERSION
      });
      break;
      
    case 'CACHE_URLS':
      event.waitUntil(
        caches.open(DYNAMIC_CACHE)
          .then((cache) => {
            return cache.addAll(data.urls);
          })
      );
      break;
      
    case 'CLEAR_CACHE':
      event.waitUntil(
        caches.keys().then((cacheNames) => {
          return Promise.all(
            cacheNames.map((cacheName) => {
              return caches.delete(cacheName);
            })
          );
        })
      );
      break;
  }
});

// Gestion de la synchronisation en arrière-plan
self.addEventListener('sync', (event) => {
  console.log('Service Worker: Synchronisation en arrière-plan', event.tag);
  
  if (event.tag === 'background-sync') {
    event.waitUntil(doBackgroundSync());
  }
});

// Fonction de synchronisation en arrière-plan
async function doBackgroundSync() {
  try {
    // Récupérer les données en attente de synchronisation
    const pendingData = await getPendingSyncData();
    
    for (const data of pendingData) {
      await syncDataToServer(data);
      await markDataAsSynced(data.id);
    }
    
    console.log('Synchronisation en arrière-plan terminée');
  } catch (error) {
    console.error('Erreur lors de la synchronisation:', error);
    throw error; // Pour retenter plus tard
  }
}

// Fonctions utilitaires pour la synchronisation
async function getPendingSyncData() {
  // Implémentez la logique pour récupérer les données en attente
  // depuis IndexedDB ou localStorage
  return [];
}

async function syncDataToServer(data) {
  // Implémentez la logique pour envoyer les données au serveur
  // via l'API Firebase
}

async function markDataAsSynced(id) {
  // Implémentez la logique pour marquer les données comme synchronisées
}

// Gestion des notifications push
self.addEventListener('push', (event) => {
  if (!event.data) return;

  const data = event.data.json();
  const options = {
    body: data.body || 'Nouvelle notification de TheoVêt',
    icon: '/icons/icon-192x192.png',
    badge: '/icons/icon-72x72.png',
    tag: data.tag || 'theovet-notification',
    data: data.url,
    actions: [
      {
        action: 'open',
        title: 'Ouvrir'
      },
      {
        action: 'close',
        title: 'Fermer'
      }
    ]
  };

  event.waitUntil(
    self.registration.showNotification(data.title || 'TheoVêt', options)
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  if (event.action === 'open') {
    event.waitUntil(
      self.clients.matchAll({ type: 'window' }).then((clientList) => {
        for (const client of clientList) {
          if (client.url === '/' && 'focus' in client) {
            return client.focus();
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow('/');
        }
      })
    );
  }
});

// Gestion des mises à jour en arrière-plan
self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'update-check') {
    console.log('Vérification périodique des mises à jour');
    event.waitUntil(checkForUpdates());
  }
});

async function checkForUpdates() {
  try {
    // Vérifier s'il y a une nouvelle version
    const response = await fetch('/?update-check=' + Date.now());
    if (response.redirected) {
      // Nouvelle version disponible
      self.registration.showNotification('TheoVêt - Mise à jour', {
        body: 'Une nouvelle version est disponible. Cliquez pour mettre à jour.',
        icon: '/icons/icon-192x192.png',
        tag: 'update-available'
      });
    }
  } catch (error) {
    console.error('Erreur lors de la vérification des mises à jour:', error);
  }
}

// Fonction pour précharger les ressources importantes
async function preloadCriticalResources() {
  const criticalResources = [
    // Ajoutez ici les ressources critiques de votre application
  ];

  const cache = await caches.open(STATIC_CACHE);
  return cache.addAll(criticalResources);
}

// Gestion de la mémoire du cache
function trimCache(cacheName, maxItems = 100) {
  caches.open(cacheName).then((cache) => {
    cache.keys().then((items) => {
      if (items.length > maxItems) {
        cache.delete(items[0]).then(() => {
          trimCache(cacheName, maxItems);
        });
      }
    });
  });
}

// Nettoyage périodique du cache
setInterval(() => {
  trimCache(DYNAMIC_CACHE, 50);
}, 24 * 60 * 60 * 1000); // Tous les jours