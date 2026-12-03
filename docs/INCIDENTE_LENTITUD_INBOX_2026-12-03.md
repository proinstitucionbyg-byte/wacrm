# Lentitud y carga del Inbox — 3 de diciembre de 2026

## Causas medidas y correcciones

El conteo de contactos pendientes consultaba repetidamente el historial de cada conversación para comprobar si tenía una respuesta confirmada. Se añadió `messages_confirmed_answer_window` con el mismo predicado de remitente y estado de la consulta existente. No se cambió la función ni sus permisos.

Con el propietario autenticado, el resultado fue 162 pendientes antes y después. El tiempo medido de la función pasó de 878.559 ms a 227.000 ms. El plan expandido pasó de 620.092 ms y 49,082 buffers a 217.940 ms y 17,572 buffers, utilizando el índice parcial nuevo.

La apertura del chat de prueba ordenaba 1,983 mensajes visibles antes de devolver los últimos 151. Se añadió `messages_conversation_recent_window`, con `conversation_id, created_at DESC, id DESC`. Con la misma sesión y RLS, el plan pasó de 241.461 ms y 11,595 buffers a 15.737 ms y 901 buffers; devolvió 151 mensajes en ambos casos. Ambos índices se crearon concurrentemente y quedaron válidos y listos. Son mediciones puntuales de consultas SQL, no tiempos de carga completos del navegador.

Además, cada cambio de `resyncToken` cancelaba la descarga de todas las páginas del historial y comenzaba desde la primera. Una sucesión de reconexiones o cambios de pestaña podía impedir que terminara. `conversation-list.tsx` ahora mantiene una carga en curso y agrupa las solicitudes repetidas en una pasada posterior. Salir del Inbox cancela el trabajo y elimina las solicitudes pendientes. Se conservan las consultas por RLS, todas las páginas, la búsqueda completa y los filtros existentes; no se añadió una caché de permisos ni se omitieron conversaciones.

## Comprobaciones

- 30 pruebas pasaron: cola de actualización, mensajes, filtros, búsqueda de números y refresco del Inbox.
- ESLint: cero errores; advertencia existente sobre una imagen HTML en la lista.
- Build aislado desde `008f194`, añadiendo únicamente el cambio de lista y su módulo: compilación, TypeScript y generación de páginas correctos. Advertencias existentes de middleware y uso de Supabase en Edge.
- Antes del cambio web, el navegador autenticado terminó de cargar la lista disponible y mostró los mensajes del chat de Luis.

## Publicación y comprobación final

Publicado el código `c059624` en `main` y en la rama de recuperación. El primer paquete omitió archivos de ejecución de Next necesarios para el build Webpack: el chequeo de `/login` devolvió 500 por `app-page.runtime.prod.js` ausente. El mecanismo de recuperación restauró el paquete anterior. Se reconstruyó incluyendo las dependencias trazadas del build; una instancia aislada, sin planificador ni mensajes, respondió 200 antes de activar el nuevo web.

Paquete activo: `easypanel/personal/wacrm-crm-performance:c059624-runtime2`, también etiquetado con el alias que ya usa Compose. Imagen `sha256:d0d6255f6432f10ee8414983098c428491a7509f32cfbea940ef830e259dc5c0`. Build ID `MamLpwjmfcc_lEHqVcn8L`. SHA256 del paquete privado completo: `2ac3d4023c3be26e28d89c6411777efaf9afb8522b2546997fecd1f1c3069f9a`.

Se recreó solamente `web`, conservando la imagen anterior con la etiqueta `before-c059624`. Se regeneró la configuración del dominio manteniendo su destino existente. El ejecutor de WhatsApp conservó inicio `2026-12-03T18:03:05.065741482Z`, `RestartCount=0` y estado running. No se reinició la base ni el ejecutor, no se cambiaron sesiones ni se enviaron mensajes de prueba.

Después de activar el paquete completo se recargó el navegador autenticado: el chat de Luis mostró su historial, el aviso «Cargando conversaciones anteriores…» desapareció y quedaron 926 conversaciones adicionales detrás de las 60 visibles. El navegador no registró errores en esa comprobación. Esto verifica el caso observado; no representa una garantía de disponibilidad ni de entrega de todos los mensajes futuros.

La migración de repositorio usa `CREATE INDEX IF NOT EXISTS` para admitir ejecutores transaccionales. La aplicación en vivo de ambos índices se hizo concurrentemente fuera de transacción, como se documenta arriba.
