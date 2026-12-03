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
- Antes del cambio web, el navegador autenticado terminó de cargar las 990 conversaciones y mostró los mensajes del chat de Luis.

Los índices ya estaban activos durante esa comprobación. La corrección del panel requiere publicar el nuevo paquete web. El ejecutor de WhatsApp y la base de datos no necesitan reiniciarse.
